import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applySqlMigrations } from "../../scripts/migrate";
import { createPgPool, withTenantTransaction, type Pool } from "../../src/index";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l11";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l11";

describe("L11 Portability PostgreSQL 16 FORCE RLS, Uniqueness & Append-Only Isolation", () => {
  let migratorPool: Pool;
  let appPool: Pool;

  const runId = randomUUID().slice(0, 8);
  const userA = `l11-rls-user-a-${runId}`;
  const userB = `l11-rls-user-b-${runId}`;
  let orgA = "";
  let orgB = "";
  let restA = "";
  let restB = "";
  let jobA = "";
  let jobB = "";

  beforeAll(async () => {
    await applySqlMigrations(MIGRATOR_URL);
    migratorPool = createPgPool(MIGRATOR_URL, 3);
    appPool = createPgPool(APP_URL, 4);

    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO auth_user (id, name, email, email_verified)
         VALUES ($1, 'Owner A L11', $2, true), ($3, 'Owner B L11', $4, true)`,
        [userA, `l11-rls-a-${runId}@ros.test`, userB, `l11-rls-b-${runId}@ros.test`],
      );
      await c.query(`SELECT set_config('app.user_id', $1, true)`, [userA]);
      const oA = await c.query<{ id: string }>(
        `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
        [`Org A L11 ${runId}`, userA],
      );
      orgA = oA.rows[0]!.id;
      const rA = await c.query<{ id: string }>(
        `INSERT INTO restaurants (organization_id, name, slug, timezone, primary_owner_user_id, current_plan_code)
         VALUES ($1, 'Resto A L11', $2, 'Africa/Abidjan', $3, 'starter') RETURNING id`,
        [orgA, `l11-rls-a-${runId}`, userA],
      );
      restA = rA.rows[0]!.id;

      await c.query(`SELECT set_config('app.user_id', $1, true)`, [userB]);
      const oB = await c.query<{ id: string }>(
        `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
        [`Org B L11 ${runId}`, userB],
      );
      orgB = oB.rows[0]!.id;
      const rB = await c.query<{ id: string }>(
        `INSERT INTO restaurants (organization_id, name, slug, timezone, primary_owner_user_id, current_plan_code)
         VALUES ($1, 'Resto B L11', $2, 'Africa/Abidjan', $3, 'pro') RETURNING id`,
        [orgB, `l11-rls-b-${runId}`, userB],
      );
      restB = rB.rows[0]!.id;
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
      for (const [rid, uid] of [
        [restA, userA],
        [restB, userB],
      ] as const) {
        if (!rid) continue;
        await c.query("BEGIN");
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [rid]);
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [uid]);
        await c.query(`DELETE FROM migration_audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM export_artifacts WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM external_record_links WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM import_rows WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM import_mappings WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM migration_jobs WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
        await c.query("COMMIT");
      }
      for (const [oid, uid] of [
        [orgA, userA],
        [orgB, userB],
      ] as const) {
        if (!oid) continue;
        await c.query("BEGIN");
        await c.query(`SELECT set_config('app.tenant_id', '', true)`);
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [uid]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [oid]);
        await c.query("COMMIT");
      }
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.tenant_id', '', true)`);
      await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [[userA, userB]]);
      await c.query("COMMIT");
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  it("enforces FORCE RLS across all 6 L11 tables (0 rows without tenant, 0 cross-tenant leak)", async () => {
    // 1. Insère sous tenant A et tenant B via ros_app
    jobA = await withTenantTransaction(appPool, restA, async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO migration_jobs (
           restaurant_id, type, entity_kind, status, requested_by_user_id,
           source_label, expires_at
         )
         VALUES ($1, 'import', 'customers', 'draft', $2, 'Import A', now() + interval '24 hours')
         RETURNING id`,
        [restA, userA],
      );
      const jid = ins.rows[0]!.id;
      await client.query(
        `INSERT INTO import_mappings (restaurant_id, job_id, entity_type, source_column, target_field)
         VALUES ($1, $2, 'customers', 'Nom', 'name')`,
        [restA, jid],
      );
      await client.query(
        `INSERT INTO import_rows (restaurant_id, job_id, row_number, entity_type, source_external_id, preview_status, outcome)
         VALUES ($1, $2, 1, 'customers', 'EXT-A-1', 'ready', 'pending')`,
        [restA, jid],
      );
      await client.query(
        `INSERT INTO external_record_links (restaurant_id, source_system, entity_type, source_external_id, target_id, import_job_id)
         VALUES ($1, 'legacy', 'customer', 'EXT-A-1', $2, $3)`,
        [restA, randomUUID(), jid],
      );
      await client.query(
        `INSERT INTO export_artifacts (
           restaurant_id, job_id, object_key, file_sha256, byte_size, purge_at
         )
         VALUES ($1, $2, 'exports/a.zip', $3, 128, now() + interval '24 hours')`,
        [restA, jid, "a".repeat(64)],
      );
      await client.query(
        `INSERT INTO migration_audit_events (restaurant_id, job_id, actor_id, action, details_redacted)
         VALUES ($1, $2, $3, 'import_job_created', '{"count":1}'::jsonb)`,
        [restA, jid, userA],
      );
      return jid;
    });

    jobB = await withTenantTransaction(appPool, restB, async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO migration_jobs (
           restaurant_id, type, entity_kind, status, requested_by_user_id,
           source_label, expires_at
         )
         VALUES ($1, 'export', NULL, 'ready', $2, 'Export B', now() + interval '24 hours')
         RETURNING id`,
        [restB, userB],
      );
      return ins.rows[0]!.id;
    });

    // 2. Sans app.tenant_id -> 0 ligne visible sur les 6 tables
    const rawClient = await appPool.connect();
    try {
      for (const tbl of [
        "migration_jobs",
        "import_mappings",
        "import_rows",
        "external_record_links",
        "export_artifacts",
        "migration_audit_events",
      ]) {
        const r = await rawClient.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM ${tbl}`);
        expect(r.rows[0]?.cnt).toBe(0);
      }
    } finally {
      rawClient.release();
    }

    // 3. Tenant B ne voit AUCUNE donnée de Tenant A
    await withTenantTransaction(appPool, restB, async (client) => {
      const jobs = await client.query<{ id: string }>(`SELECT id FROM migration_jobs`);
      expect(jobs.rows.map((r) => r.id)).toEqual([jobB]);
      expect(jobs.rows.map((r) => r.id)).not.toContain(jobA);

      for (const tbl of [
        "import_mappings",
        "import_rows",
        "external_record_links",
        "export_artifacts",
        "migration_audit_events",
      ]) {
        const res = await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM ${tbl}`);
        expect(res.rows[0]?.cnt).toBe(0);
      }

      // Tentative d'insertion cross-tenant dans migration_jobs refusée par RLS WITH CHECK
      await expect(
        client.query(
          `INSERT INTO migration_jobs (
             restaurant_id, type, status, requested_by_user_id, source_label, expires_at
           )
           VALUES ($1, 'export', 'ready', $2, 'Evil', now() + interval '1 hour')`,
          [restA, userB],
        ),
      ).rejects.toThrow(/row-level security/i);
    });
  });

  it("enforces REVOKE DELETE on migration_jobs & export_artifacts, append-only migration_audit_events, and uniqueness invariants", async () => {
    // 1. REVOKE DELETE sur migration_jobs & export_artifacts
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`DELETE FROM migration_jobs WHERE id = $1`, [jobA]);
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`DELETE FROM export_artifacts WHERE job_id = $1`, [jobA]);
      }),
    ).rejects.toThrow(/permission denied/i);

    // 2. Append-only strict sur migration_audit_events (REVOKE UPDATE & DELETE)
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(
          `UPDATE migration_audit_events SET action = 'tampered' WHERE job_id = $1`,
          [jobA],
        );
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`DELETE FROM migration_audit_events WHERE job_id = $1`, [jobA]);
      }),
    ).rejects.toThrow(/permission denied/i);

    // 3. Unicité (job_id, row_number, entity_type) sur import_rows
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(
          `INSERT INTO import_rows (restaurant_id, job_id, row_number, entity_type, preview_status, outcome)
           VALUES ($1, $2, 1, 'customers', 'ready', 'pending')`,
          [restA, jobA],
        );
      }),
    ).rejects.toThrow(/duplicate key|import_rows_job_row_entity_unique/i);

    // 4. Unicité (restaurant_id, source_system, entity_type, source_external_id) sur external_record_links
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(
          `INSERT INTO external_record_links (restaurant_id, source_system, entity_type, source_external_id, target_id)
           VALUES ($1, 'legacy', 'customer', 'EXT-A-1', $2)`,
          [restA, randomUUID()],
        );
      }),
    ).rejects.toThrow(/duplicate key|external_record_links_unique/i);
  });
});
