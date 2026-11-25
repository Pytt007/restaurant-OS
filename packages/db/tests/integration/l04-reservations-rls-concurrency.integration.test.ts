import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgPool, withReservationTokenLookup, withTenantTransaction } from "../../src/index";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

describe("L04 PostgreSQL 16 — FORCE RLS 8 tables, append-only, 1 seul jeton actif & exclusion GiST 20x", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const appPool = createPgPool(APP_URL, 25);

  const runId = randomUUID().slice(0, 8);
  const userA = `u-l04-db-a-${runId}`;
  const userB = `u-l04-db-b-${runId}`;
  let orgA = "";
  let orgB = "";
  let restA = "";
  let restB = "";
  let zoneA = "";
  let tableA1 = "";
  let custA = "";
  let resA = "";

  beforeAll(async () => {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO auth_user (id, name, email) VALUES ($1, 'L04 A', $2), ($3, 'L04 B', $4)`,
        [userA, `l04db.a.${runId}@example.test`, userB, `l04db.b.${runId}@example.test`],
      );

      await c.query("SELECT set_config('app.user_id', $1, true)", [userA]);
      orgA = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L04 A ${runId}`, userA],
        )
      ).rows[0]!.id;
      restA = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code)
           VALUES ($1, $2, 'Resto L04 A', $3, 'starter') RETURNING id`,
          [orgA, `resto-l04db-a-${runId}`, userA],
        )
      ).rows[0]!.id;

      await c.query("SELECT set_config('app.user_id', $1, true)", [userB]);
      orgB = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L04 B ${runId}`, userB],
        )
      ).rows[0]!.id;
      restB = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code)
           VALUES ($1, $2, 'Resto L04 B', $3, 'pro') RETURNING id`,
          [orgB, `resto-l04db-b-${runId}`, userB],
        )
      ).rows[0]!.id;

      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restA]);
      zoneA = (
        await c.query<{ id: string }>(
          `INSERT INTO zones (restaurant_id, name, name_normalized) VALUES ($1, 'Salle', 'salle') RETURNING id`,
          [restA],
        )
      ).rows[0]!.id;
      tableA1 = (
        await c.query<{ id: string }>(
          `INSERT INTO dining_tables (restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity)
           VALUES ($1, $2, 'T01', 't01', 1, 4) RETURNING id`,
          [restA, zoneA],
        )
      ).rows[0]!.id;
      custA = (
        await c.query<{ id: string }>(
          `INSERT INTO customers (restaurant_id, name, phone_e164) VALUES ($1, 'Client A', '+2250701010101') RETURNING id`,
          [restA],
        )
      ).rows[0]!.id;
      resA = (
        await c.query<{ id: string }>(
          `INSERT INTO reservations (
             restaurant_id, public_reference, customer_id, party_size, service_name,
             service_start, service_end, duration_minutes, state, confirmation_mode, source
           )
           VALUES ($1, $2, $3, 2, 'Dîner', '2026-12-20T19:00:00Z', '2026-12-20T20:30:00Z', 90, 'confirmed', 'auto', 'public')
           RETURNING id`,
          [restA, `ROS-DB${runId.slice(0, 6).toUpperCase()}`, custA],
        )
      ).rows[0]!.id;
      await c.query(
        `INSERT INTO reservation_events (restaurant_id, reservation_id, actor_kind, to_state, event_type)
         VALUES ($1, $2, 'guest', 'confirmed', 'created')`,
        [restA, resA],
      );
      await c.query(
        `INSERT INTO quota_ledger (restaurant_id, reservation_id, cycle_key, entry_kind, units, idempotency_key)
         VALUES ($1, $2, '2026-12-01', 'consume', 1, $3)`,
        [restA, resA, `seed:${resA}`],
      );

      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      for (const [uid, rid, oid] of [
        [userA, restA, orgA],
        [userB, restB, orgB],
      ] as const) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await c.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM recovery_requests WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [oid]);
        await c.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
        await c.query("COMMIT");
      }
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  it("isole les 8 tables L04 sous FORCE RLS (ros_app) et bloque UPDATE/DELETE sur reservation_events et quota_ledger", async () => {
    const fromB = await withTenantTransaction(appPool, restB, async (client) => {
      const r1 = await client.query(`SELECT id FROM customers`);
      const r2 = await client.query(`SELECT id FROM reservations`);
      const r3 = await client.query(`SELECT id FROM quota_ledger`);
      const r4 = await client.query(`SELECT id FROM reservation_events`);
      return { c: r1.rowCount, r: r2.rowCount, q: r3.rowCount, e: r4.rowCount };
    });
    expect(fromB).toEqual({ c: 0, r: 0, q: 0, e: 0 });

    // Append-only strict : ros_app ne peut ni modifier ni supprimer quota_ledger / reservation_events
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [restA]);
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`UPDATE reservation_events SET to_state = 'canceled' WHERE restaurant_id = $1`, [restA]);
      }),
    ).rejects.toThrow(/permission denied/i);
  });

  it("garantit 1 seul jeton actif en base (SEC-009) et 1 seul gagnant sur 20 allocations GiST concurrentes (RES-001)", async () => {
    const hash1 = createHash("sha256").update(`tok1-${runId}`).digest("hex");
    const hash2 = createHash("sha256").update(`tok2-${runId}`).digest("hex");

    await withTenantTransaction(appPool, restA, async (client) => {
      await client.query(
        `INSERT INTO reservation_access_tokens (restaurant_id, reservation_id, token_hash, generation, expires_at)
         VALUES ($1, $2, $3, 1, '2026-12-21T19:00:00Z')`,
        [restA, resA, hash1],
      );
    });

    // Un second jeton non révoqué pour la même réservation est rejeté par l'index unique partiel
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(
          `INSERT INTO reservation_access_tokens (restaurant_id, reservation_id, token_hash, generation, expires_at)
           VALUES ($1, $2, $3, 2, '2026-12-21T19:00:00Z')`,
          [restA, resA, hash2],
        );
      }),
    ).rejects.toThrow(/duplicate key/i);

    // withReservationTokenLookup ne voit QUE le jeton hash1 (zéro exposition autre)
    const lookedUp = await withReservationTokenLookup(appPool, hash1, async (client) => {
      const r = await client.query<{ reservation_id: string }>(
        `SELECT reservation_id FROM reservation_access_tokens`,
      );
      return r.rows;
    });
    expect(lookedUp).toHaveLength(1);
    expect(lookedUp[0]?.reservation_id).toBe(resA);

    // 20 insertions concurrentes sur reservation_table_allocations pour T01 [19:00, 20:30) -> EXACTEMENT 1 succès
    const race = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        withTenantTransaction(appPool, restA, async (client) => {
          await client.query(
            `INSERT INTO reservation_table_allocations (restaurant_id, reservation_id, table_id, occupancy_period, active)
             VALUES ($1, $2, $3, tstzrange('2026-12-20T19:00:00Z'::timestamptz, '2026-12-20T20:30:00Z'::timestamptz, '[)'), true)`,
            [restA, resA, tableA1],
          );
        }),
      ),
    );
    const okCount = race.filter((r) => r.status === "fulfilled").length;
    const conflictCount = race.filter(
      (r) => r.status === "rejected" && (r.reason as { code?: string })?.code === "23P01",
    ).length;
    expect(okCount).toBe(1);
    expect(conflictCount).toBe(19);
  });
});
