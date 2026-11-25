import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgPool, withTenantTransaction } from "../../src/index";

/**
 * SPIKE C (Lot 0 — L00.5) : Preuve technique PostgreSQL 16 sur base isolée `restaurant_os_test`
 * Vérifie :
 *   1. Rôle applicatif `ros_app` strictement NOSUPERUSER + NOBYPASSRLS.
 *   2. Double barrière FORCE ROW LEVEL SECURITY sans fuite de contexte entre requêtes poolées.
 *   3. Contrainte EXCLUDE USING gist (table_id WITH =, occupancy_period WITH &&) avec btree_gist
 *      sous 20 requêtes concurrentes : exactement 1 allocation réussit, 19 reçoivent 23P01.
 *
 * Aucune table métier n'est conservée : la table technique temporaire est supprimée en afterAll.
 */

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";

const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const TABLE_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("SPIKE C — PostgreSQL RLS (ros_app) + btree_gist EXCLUDE concurrence", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 2);
  const appPool = createPgPool(APP_URL, 25);

  beforeAll(async () => {
    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DROP TABLE IF EXISTS lot0_spike_allocations;`);
      await client.query(`
        CREATE TABLE lot0_spike_allocations (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          restaurant_id uuid NOT NULL,
          table_id uuid NOT NULL,
          occupancy_period tstzrange NOT NULL,
          active boolean NOT NULL DEFAULT true,
          CONSTRAINT lot0_spike_no_overlap
            EXCLUDE USING gist (
              restaurant_id WITH =,
              table_id WITH =,
              occupancy_period WITH &&
            ) WHERE (active)
        );
      `);
      await client.query(`ALTER TABLE lot0_spike_allocations ENABLE ROW LEVEL SECURITY;`);
      await client.query(`ALTER TABLE lot0_spike_allocations FORCE ROW LEVEL SECURITY;`);
      await client.query(`
        CREATE POLICY lot0_spike_tenant_isolation ON lot0_spike_allocations
          USING (restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
          WITH CHECK (restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
      `);
      await client.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE lot0_spike_allocations TO ros_app;`,
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    await migratorPool.query(`DROP TABLE IF EXISTS lot0_spike_allocations;`).catch(() => undefined);
    await appPool.end();
    await migratorPool.end();
  });

  it("confirme que ros_app est strictement NOSUPERUSER et NOBYPASSRLS", async () => {
    const res = await appPool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    expect(res.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("isole strictement Tenant A et Tenant B via FORCE RLS sans fuite sur le pool", async () => {
    await withTenantTransaction(appPool, TENANT_A, async (client) => {
      await client.query(
        `INSERT INTO lot0_spike_allocations (restaurant_id, table_id, occupancy_period)
         VALUES ($1, $2, tstzrange('2026-12-01T19:00:00Z', '2026-12-01T20:30:00Z', '[)'))`,
        [TENANT_A, TABLE_1],
      );
    });

    // Sans contexte tenant, ros_app ne voit aucune ligne
    const withoutContext = await appPool.query(`SELECT id FROM lot0_spike_allocations`);
    expect(withoutContext.rowCount).toBe(0);

    // Tenant B ne voit pas la ligne de Tenant A et ne peut pas insérer pour Tenant A
    await withTenantTransaction(appPool, TENANT_B, async (client) => {
      const readB = await client.query(`SELECT id FROM lot0_spike_allocations`);
      expect(readB.rowCount).toBe(0);

      await expect(
        client.query(
          `INSERT INTO lot0_spike_allocations (restaurant_id, table_id, occupancy_period)
           VALUES ($1, $2, tstzrange('2026-12-02T19:00:00Z', '2026-12-02T20:30:00Z', '[)'))`,
          [TENANT_A, TABLE_1],
        ),
      ).rejects.toThrow(/row-level security/i);
    });

    // Tenant A voit exactement sa ligne
    await withTenantTransaction(appPool, TENANT_A, async (client) => {
      const readA = await client.query(`SELECT id FROM lot0_spike_allocations`);
      expect(readA.rowCount).toBe(1);
    });
  });

  it("empêche toute double allocation sur 20 requêtes concurrentes (exactement 1 succès, 19 rejets 23P01)", async () => {
    const attempts = Array.from({ length: 20 }, () =>
      withTenantTransaction(appPool, TENANT_B, async (client) => {
        await client.query(
          `INSERT INTO lot0_spike_allocations (restaurant_id, table_id, occupancy_period)
           VALUES ($1, $2, tstzrange('2026-12-05T20:00:00Z', '2026-12-05T21:30:00Z', '[)'))`,
          [TENANT_B, TABLE_1],
        );
        return "committed";
      })
        .then(() => ({ ok: true as const }))
        .catch((err: { code?: string }) => ({ ok: false as const, code: err.code })),
    );

    const results = await Promise.all(attempts);
    const successes = results.filter((r) => r.ok);
    const exclusionFailures = results.filter((r) => !r.ok && r.code === "23P01");

    expect(successes).toHaveLength(1);
    expect(exclusionFailures).toHaveLength(19);
  });
});
