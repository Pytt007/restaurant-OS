import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SYSTEM_ROLE_IDS,
  createPgPool,
  withSaasAdminTransaction,
  withTenantTransaction,
  type Pool,
} from "../../src";

const TEST_APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l12";
const TEST_MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l12";

describe("Lot 12 (L12) — RLS PostgreSQL 16 : saved_reports, report_shares, audit_events APPEND-ONLY & Super Admin SELECT", () => {
  let appPool: Pool;
  let migratorPool: Pool;

  const runId = randomUUID().slice(0, 8);
  const ownerAId = `l12-rls-own-a-${runId}`;
  const staffAId = `l12-rls-stf-a-${runId}`;
  const ownerBId = `l12-rls-own-b-${runId}`;
  const activeAdminId = `l12-rls-adm-ok-${runId}`;
  const suspendedAdminId = `l12-rls-adm-ko-${runId}`;

  let orgAId = "";
  let orgBId = "";
  let restAId = "";
  let restBId = "";
  let staffAMembershipId = "";
  let reportAId = "";
  let shareAId = "";
  let auditAId = "";

  beforeAll(async () => {
    appPool = createPgPool(TEST_APP_URL, 5);
    migratorPool = createPgPool(TEST_MIGRATOR_URL, 5);

    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      for (const [id, name] of [
        [ownerAId, "Owner L12 A"],
        [staffAId, "Staff L12 A"],
        [ownerBId, "Owner L12 B"],
        [activeAdminId, "SaaS Admin Actif"],
        [suspendedAdminId, "SaaS Admin Suspendu"],
      ] as const) {
        await c.query(
          `INSERT INTO auth_user (id, name, email, email_verified) VALUES ($1, $2, $3, true)`,
          [id, name, `${id}@ros-l12-rls.test`],
        );
      }

      await c.query(`INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active')`, [
        activeAdminId,
      ]);
      await c.query(`INSERT INTO saas_admins (user_id, status) VALUES ($1, 'suspended')`, [
        suspendedAdminId,
      ]);

      await c.query(`SELECT set_config('app.user_id', $1, true)`, [ownerAId]);
      orgAId = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L12 RLS A ${runId}`, ownerAId],
        )
      ).rows[0]!.id;
      restAId = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
           VALUES ($1, $2, 'Resto L12 RLS A', $3, 'premium', 'active') RETURNING id`,
          [orgAId, `l12-rls-a-${runId}`, ownerAId],
        )
      ).rows[0]!.id;
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
      await c.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restAId, ownerAId, SYSTEM_ROLE_IDS.owner],
      );
      staffAMembershipId = (
        await c.query<{ id: string }>(
          `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
           VALUES ($1, $2, $3, 'receptionist', 'active') RETURNING id`,
          [restAId, staffAId, SYSTEM_ROLE_IDS.receptionist],
        )
      ).rows[0]!.id;

      await c.query(`SELECT set_config('app.tenant_id', '', true)`);
      await c.query(`SELECT set_config('app.user_id', $1, true)`, [ownerBId]);
      orgBId = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L12 RLS B ${runId}`, ownerBId],
        )
      ).rows[0]!.id;
      restBId = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
           VALUES ($1, $2, 'Resto L12 RLS B', $3, 'premium', 'active') RETURNING id`,
          [orgBId, `l12-rls-b-${runId}`, ownerBId],
        )
      ).rows[0]!.id;
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restBId]);
      await c.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restBId, ownerBId, SYSTEM_ROLE_IDS.owner],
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
      await c.query("BEGIN");
      for (const rid of [restAId, restBId].filter(Boolean)) {
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [rid]);
        await c.query(`DELETE FROM report_shares WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM saved_reports WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
      }
      await c.query(`SELECT set_config('app.tenant_id', '', true)`);
      if (orgAId) {
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [ownerAId]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [orgAId]);
      }
      if (orgBId) {
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [ownerBId]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [orgBId]);
      }
      await c.query(`DELETE FROM saas_admins WHERE user_id = ANY($1::text[])`, [
        [activeAdminId, suspendedAdminId],
      ]);
      await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [
        [ownerAId, staffAId, ownerBId, activeAdminId, suspendedAdminId],
      ]);
      await c.query("COMMIT");
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  it("isole saved_reports, report_shares et audit_events par FORCE RLS et bloque cross-tenant (AUDIT-002)", async () => {
    await withTenantTransaction(appPool, restAId, async (client) => {
      reportAId = (
        await client.query<{ id: string }>(
          `INSERT INTO saved_reports (restaurant_id, creator_user_id, title, config)
           VALUES ($1, $2, 'Rapport Privé A', '{"periodDays":7}'::jsonb)
           RETURNING id`,
          [restAId, ownerAId],
        )
      ).rows[0]!.id;

      shareAId = (
        await client.query<{ id: string }>(
          `INSERT INTO report_shares (restaurant_id, report_id, recipient_membership_id, granted_by_user_id)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [restAId, reportAId, staffAMembershipId, ownerAId],
        )
      ).rows[0]!.id;

      auditAId = (
        await client.query<{ id: string }>(
          `INSERT INTO audit_events (restaurant_id, actor_user_id, actor_kind, event_family, action, object_kind, object_id, diff_redacted)
           VALUES ($1, $2, 'owner', 'reports', 'report_created', 'saved_report', $3, '{"safe":true}'::jsonb)
           RETURNING id`,
          [restAId, ownerAId, reportAId],
        )
      ).rows[0]!.id;
    });

    // Tenant B ne voit AUCUNE ligne de Tenant A
    await withTenantTransaction(appPool, restBId, async (client) => {
      const r = await client.query(`SELECT id FROM saved_reports WHERE id = $1`, [reportAId]);
      const s = await client.query(`SELECT id FROM report_shares WHERE id = $1`, [shareAId]);
      const a = await client.query(`SELECT id FROM audit_events WHERE id = $1`, [auditAId]);
      expect(r.rowCount).toBe(0);
      expect(s.rowCount).toBe(0);
      expect(a.rowCount).toBe(0);
    });
  });

  it("applique REVOKE DELETE sur saved_reports/report_shares, UNIQUE partage actif et APPEND-ONLY strict sur audit_events", async () => {
    // Doublon de partage actif bloqué par index unique SQL
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(
          `INSERT INTO report_shares (restaurant_id, report_id, recipient_membership_id, granted_by_user_id)
           VALUES ($1, $2, $3, $4)`,
          [restAId, reportAId, staffAMembershipId, ownerAId],
        );
      }),
    ).rejects.toThrow(/report_shares_active_unique|duplicate key/i);

    // REVOKE DELETE sur saved_reports
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(`DELETE FROM saved_reports WHERE id = $1`, [reportAId]);
      }),
    ).rejects.toThrow(/permission denied/i);

    // REVOKE DELETE sur report_shares
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(`DELETE FROM report_shares WHERE id = $1`, [shareAId]);
      }),
    ).rejects.toThrow(/permission denied/i);

    // audit_events strictement APPEND-ONLY pour ros_app : UPDATE et DELETE refusés !
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(`UPDATE audit_events SET action = 'tampered' WHERE id = $1`, [auditAId]);
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(`DELETE FROM audit_events WHERE id = $1`, [auditAId]);
      }),
    ).rejects.toThrow(/permission denied/i);
  });

  it("autorise SELECT lecture seule aux saas_admins actifs sur organizations & audit_events et bloque admin suspendu", async () => {
    const activeVisible = await withSaasAdminTransaction(appPool, activeAdminId, async (client) => {
      const orgs = await client.query(`SELECT id FROM organizations WHERE id = $1`, [orgAId]);
      const aud = await client.query(`SELECT id FROM audit_events WHERE id = $1`, [auditAId]);
      return { orgsCount: orgs.rowCount ?? 0, auditCount: aud.rowCount ?? 0 };
    });
    expect(activeVisible.orgsCount).toBe(1);
    expect(activeVisible.auditCount).toBe(1);

    const suspendedVisible = await withSaasAdminTransaction(
      appPool,
      suspendedAdminId,
      async (client) => {
        const orgs = await client.query(`SELECT id FROM organizations WHERE id = $1`, [orgAId]);
        const aud = await client.query(`SELECT id FROM audit_events WHERE id = $1`, [auditAId]);
        return { orgsCount: orgs.rowCount ?? 0, auditCount: aud.rowCount ?? 0 };
      },
    );
    expect(suspendedVisible.orgsCount).toBe(0);
    expect(suspendedVisible.auditCount).toBe(0);
  });
});
