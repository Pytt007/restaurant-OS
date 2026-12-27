import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgPool, withTenantTransaction } from "../../src/index";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

describe("L07 PostgreSQL 16 — FORCE RLS abonnements/cycles/événements, catalogue lecture seule, 1 cycle prépayé max & append-only", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const appPool = createPgPool(APP_URL, 10);

  const runId = randomUUID().slice(0, 8);
  const userA = `u-l07-db-a-${runId}`;
  const userB = `u-l07-db-b-${runId}`;
  let orgA = "";
  let orgB = "";
  let restA = "";
  let restB = "";
  let subA = "";
  let cycleA1 = "";
  let eventA1 = "";

  const PRO_V1 = "11000000-0000-4000-8000-000000000002";

  beforeAll(async () => {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO auth_user (id, name, email) VALUES ($1, 'L07 A', $2), ($3, 'L07 B', $4)`,
        [userA, `l07db.a.${runId}@example.test`, userB, `l07db.b.${runId}@example.test`],
      );

      await c.query("SELECT set_config('app.user_id', $1, true)", [userA]);
      orgA = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L07 A ${runId}`, userA],
        )
      ).rows[0]!.id;
      restA = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code)
           VALUES ($1, $2, 'Resto L07 A', $3, 'pro') RETURNING id`,
          [orgA, `resto-l07db-a-${runId}`, userA],
        )
      ).rows[0]!.id;

      await c.query("SELECT set_config('app.user_id', $1, true)", [userB]);
      orgB = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L07 B ${runId}`, userB],
        )
      ).rows[0]!.id;
      restB = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code)
           VALUES ($1, $2, 'Resto L07 B', $3, 'starter') RETURNING id`,
          [orgB, `resto-l07db-b-${runId}`, userB],
        )
      ).rows[0]!.id;

      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restA]);
      subA = (
        await c.query<{ id: string }>(
          `INSERT INTO subscriptions (
             restaurant_id, current_plan_version_id, current_plan_code,
             billing_anchor_day, state, payment_status
           )
           VALUES ($1, $2, 'pro', 31, 'active', 'paid')
           RETURNING id`,
          [restA, PRO_V1],
        )
      ).rows[0]!.id;

      cycleA1 = (
        await c.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, is_prepaid_future
           )
           VALUES ($1, $2, $3, 'pro', '2026-01-31', '2026-01-31T00:00:00Z', '2026-02-28T00:00:00Z', 'paid', false)
           RETURNING id`,
          [restA, subA, PRO_V1],
        )
      ).rows[0]!.id;

      eventA1 = (
        await c.query<{ id: string }>(
          `INSERT INTO subscription_events (
             restaurant_id, subscription_id, actor_kind, from_state, to_state, event_type
           )
           VALUES ($1, $2, 'system', NULL, 'active', 'seed_active')
           RETURNING id`,
          [restA, subA],
        )
      ).rows[0]!.id;

      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restA]);
      await c.query(`DELETE FROM restaurants WHERE id = $1`, [restA]);
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restB]);
      await c.query(`DELETE FROM restaurants WHERE id = $1`, [restB]);
      await c.query("SELECT set_config('app.tenant_id', '', true)");
      await c.query("SELECT set_config('app.user_id', $1, true)", [userA]);
      await c.query(`DELETE FROM organizations WHERE id = $1`, [orgA]);
      await c.query("SELECT set_config('app.user_id', $1, true)", [userB]);
      await c.query(`DELETE FROM organizations WHERE id = $1`, [orgB]);
      await c.query(`DELETE FROM auth_user WHERE id IN ($1, $2)`, [userA, userB]);
      await c.query("COMMIT");
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  it("catalogue plans & plan_versions : v1 historique NULL + v2 officielle approuvée (15 000 / 39 000 / 79 000 XOF) et lecture seule pour ros_app", async () => {
    const rows = await withTenantTransaction(appPool, restA, async (client) => {
      const res = await client.query<{
        version: number;
        code: string;
        price_amount: number | null;
        price_approved: boolean;
        currency: string;
      }>(
        `SELECT version, plan_code AS code, price_amount, price_approved, currency
         FROM plan_versions
         ORDER BY version ASC, plan_code ASC`,
      );
      return res.rows;
    });
    expect(rows).toEqual([
      { version: 1, code: "premium", price_amount: null, price_approved: false, currency: "XOF" },
      { version: 1, code: "pro", price_amount: null, price_approved: false, currency: "XOF" },
      { version: 1, code: "starter", price_amount: null, price_approved: false, currency: "XOF" },
      { version: 2, code: "premium", price_amount: 79000, price_approved: true, currency: "XOF" },
      { version: 2, code: "pro", price_amount: 39000, price_approved: true, currency: "XOF" },
      { version: 2, code: "starter", price_amount: 15000, price_approved: true, currency: "XOF" },
    ]);

    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`UPDATE plan_versions SET price_amount = 15000, price_approved = true`);
      }),
    ).rejects.toThrow(/permission denied/i);
  });

  it("FORCE RLS : tenant B voit 0 ligne dans subscriptions, subscription_cycles et subscription_events de tenant A", async () => {
    const counts = await withTenantTransaction(appPool, restB, async (client) => {
      const s = await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM subscriptions`);
      const cy = await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM subscription_cycles`);
      const ev = await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM subscription_events`);
      return {
        subs: s.rows[0]?.cnt ?? -1,
        cycles: cy.rows[0]?.cnt ?? -1,
        events: ev.rows[0]?.cnt ?? -1,
      };
    });
    expect(counts).toEqual({ subs: 0, cycles: 0, events: 0 });
  });

  it("subscription_events est strictement append-only pour ros_app (UPDATE/DELETE refusés)", async () => {
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`UPDATE subscription_events SET event_type = 'tampered' WHERE id = $1`, [eventA1]);
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`DELETE FROM subscription_events WHERE id = $1`, [eventA1]);
      }),
    ).rejects.toThrow(/permission denied/i);
  });

  it("DEC-048 / PLAN-010 : l'index unique partiel interdit un 2e cycle futur prépayé simultané", async () => {
    await withTenantTransaction(appPool, restA, async (client) => {
      await client.query(
        `INSERT INTO subscription_cycles (
           restaurant_id, subscription_id, plan_version_id, plan_code,
           cycle_key, starts_at, ends_at, paid_state, is_prepaid_future
         )
         VALUES ($1, $2, $3, 'pro', '2026-02-28', '2026-02-28T00:00:00Z', '2026-03-31T00:00:00Z', 'prepaid_future', true)`,
        [restA, subA, PRO_V1],
      );
    });

    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, is_prepaid_future
           )
           VALUES ($1, $2, $3, 'pro', '2026-03-31', '2026-03-31T00:00:00Z', '2026-04-30T00:00:00Z', 'prepaid_future', true)`,
          [restA, subA, PRO_V1],
        );
      }),
    ).rejects.toThrow(/subscription_cycles_one_prepaid_future_unique|duplicate key/i);

    expect(cycleA1).toBeTruthy();
  });
});
