import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applySqlMigrations } from "../../scripts/migrate";
import {
  createPgPool,
  SYSTEM_ROLE_IDS,
  withTenantTransaction,
  withUserContextTransaction,
} from "../../src/index";

/**
 * Tests d'intégration L01 — Politiques PostgreSQL FORCE ROW LEVEL SECURITY sous `ros_app`
 * Vérifie :
 *   1. `ros_app` est strictement NOSUPERUSER NOBYPASSRLS.
 *   2. Sans SET LOCAL, 0 ligne lisible sur toutes les tables L01 protégées par RLS.
 *   3. `security_events` est strictement append-only pour `ros_app` (UPDATE/DELETE refusés).
 *   4. Isolation stricte cross-tenant (SEC-001) en lecture et écriture entre Tenant A et Tenant B.
 */

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";

const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

describe("L01 PostgreSQL FORCE RLS — isolation multi-tenant sous ros_app", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 2);
  const appPool = createPgPool(APP_URL, 10);

  const userA = `u_rls_a_${randomUUID()}`;
  const userB = `u_rls_b_${randomUUID()}`;
  let orgA = "";
  let orgB = "";
  let restA = "";
  let restB = "";

  beforeAll(async () => {
    await applySqlMigrations(MIGRATOR_URL);

    // Crée deux utilisateurs synthétiques
    await migratorPool.query(
      `INSERT INTO auth_user (id, name, email) VALUES ($1, 'Owner A', $2), ($3, 'Owner B', $4)`,
      [userA, `${userA}@synthetic.test`, userB, `${userB}@synthetic.test`],
    );

    // Crée Org A + Resto A sous ros_app (contexte userA)
    await withUserContextTransaction(appPool, userA, async (client) => {
      const o = await client.query<{ id: string }>(
        `INSERT INTO organizations (name, created_by_user_id) VALUES ('Org RLS A', $1) RETURNING id`,
        [userA],
      );
      orgA = o.rows[0]!.id;
      const r = await client.query<{ id: string }>(
        `INSERT INTO restaurants (organization_id, slug, name, timezone, primary_owner_user_id)
         VALUES ($1, $2, 'Resto RLS A', 'Africa/Abidjan', $3) RETURNING id`,
        [orgA, `resto-a-${randomUUID().slice(0, 8)}`, userA],
      );
      restA = r.rows[0]!.id;
      await client.query(
        `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status) VALUES ($1, $2, 'owner', $3, 'active')`,
        [userA, restA, SYSTEM_ROLE_IDS.owner],
      );
      await client.query(
        `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome)
         VALUES ($1, $2, 'rls_seed_a', 'low', 'success')`,
        [restA, userA],
      );
    });

    // Crée Org B + Resto B sous ros_app (contexte userB)
    await withUserContextTransaction(appPool, userB, async (client) => {
      const o = await client.query<{ id: string }>(
        `INSERT INTO organizations (name, created_by_user_id) VALUES ('Org RLS B', $1) RETURNING id`,
        [userB],
      );
      orgB = o.rows[0]!.id;
      const r = await client.query<{ id: string }>(
        `INSERT INTO restaurants (organization_id, slug, name, timezone, primary_owner_user_id)
         VALUES ($1, $2, 'Resto RLS B', 'Africa/Abidjan', $3) RETURNING id`,
        [orgB, `resto-b-${randomUUID().slice(0, 8)}`, userB],
      );
      restB = r.rows[0]!.id;
      await client.query(
        `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status) VALUES ($1, $2, 'owner', $3, 'active')`,
        [userB, restB, SYSTEM_ROLE_IDS.owner],
      );
      await client.query(
        `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome)
         VALUES ($1, $2, 'rls_seed_b', 'low', 'success')`,
        [restB, userB],
      );
    });
  });

  afterAll(async () => {
    const client = await migratorPool.connect();
    try {
      for (const [uid, rid] of [
        [userA, restA],
        [userB, restB],
      ] as const) {
        if (rid) {
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
          await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
          await client.query("COMMIT");
        }
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', '', true)");
        await client.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await client.query(`DELETE FROM security_events WHERE user_id = $1`, [uid]);
        await client.query(`DELETE FROM memberships WHERE user_id = $1`, [uid]);
        await client.query(`DELETE FROM restaurants WHERE primary_owner_user_id = $1`, [uid]);
        await client.query(`DELETE FROM organizations WHERE created_by_user_id = $1`, [uid]);
        await client.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
        await client.query("COMMIT");
      }
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
    } finally {
      client.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  it("interdit toute lecture sans contexte SET LOCAL sur les 5 tables L01 protégées par FORCE RLS", async () => {
    for (const table of [
      "organizations",
      "restaurants",
      "memberships",
      "user_active_contexts",
      "security_events",
    ]) {
      const res = await appPool.query(`SELECT count(*)::int AS cnt FROM ${table}`);
      expect(res.rows[0]?.cnt).toBe(0);
    }
  });

  it("garantit que security_events est strictement append-only pour ros_app (UPDATE et DELETE refusés)", async () => {
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`UPDATE security_events SET outcome = 'failed' WHERE restaurant_id = $1`, [
          restA,
        ]);
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restA]);
      }),
    ).rejects.toThrow(/permission denied/i);
  });

  it("SEC-001 (couche DB) : verrouille totalement Tenant A hors des données de Tenant B en lecture et écriture", async () => {
    await withTenantTransaction(appPool, restA, async (client) => {
      const visibleRestaurants = await client.query<{ id: string }>(`SELECT id FROM restaurants`);
      expect(visibleRestaurants.rows.map((r) => r.id)).toEqual([restA]);

      const readB = await client.query(`SELECT id FROM restaurants WHERE id = $1`, [restB]);
      expect(readB.rowCount).toBe(0);

      const updateB = await client.query(
        `UPDATE restaurants SET name = 'Pirate' WHERE id = $1 RETURNING id`,
        [restB],
      );
      expect(updateB.rowCount).toBe(0);

      const visibleEvents = await client.query<{ restaurant_id: string }>(
        `SELECT restaurant_id FROM security_events`,
      );
      expect(visibleEvents.rows.every((e) => e.restaurant_id === restA)).toBe(true);

      await expect(
        client.query(
          `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome)
           VALUES ($1, $2, 'forged_cross_tenant', 'critical', 'success')`,
          [restB, userA],
        ),
      ).rejects.toThrow(/row-level security/i);
    });
  });
});
