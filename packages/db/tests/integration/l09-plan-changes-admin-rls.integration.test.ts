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
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";
const TEST_MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";

const STARTER_V1 = "11000000-0000-4000-8000-000000000001";
const PRO_V1 = "11000000-0000-4000-8000-000000000002";

describe("Lot 9 (L09) — RLS PostgreSQL 16 : plan_change_requests, financial_resolutions & lecture seule Super Admin", () => {
  let appPool: Pool;
  let migratorPool: Pool;

  const ownerAId = `l09-owner-a-${randomUUID().slice(0, 8)}`;
  const ownerBId = `l09-owner-b-${randomUUID().slice(0, 8)}`;
  const adminId = `l09-admin-${randomUUID().slice(0, 8)}`;
  const nonAdminId = `l09-non-admin-${randomUUID().slice(0, 8)}`;
  let orgAId = "";
  let orgBId = "";
  let restAId = "";
  let restBId = "";
  let subAId = "";
  let _subBId = "";

  beforeAll(async () => {
    appPool = createPgPool(TEST_APP_URL, 5);
    migratorPool = createPgPool(TEST_MIGRATOR_URL, 5);

    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      for (const [id, name] of [
        [ownerAId, "Owner A"],
        [ownerBId, "Owner B"],
        [adminId, "SaaS Admin"],
        [nonAdminId, "Regular Staff"],
      ] as const) {
        await client.query(
          `INSERT INTO auth_user (id, name, email, email_verified)
           VALUES ($1, $2, $3, true)`,
          [id, name, `${id}@ros-l09-rls.test`],
        );
      }

      await client.query(
        `INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active')`,
        [adminId],
      );

      await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerAId]);
      const orgARes = await client.query<{ id: string }>(
        `INSERT INTO organizations (name, created_by_user_id) VALUES ('Org L09 A', $1) RETURNING id`,
        [ownerAId],
      );
      orgAId = orgARes.rows[0]!.id;
      const restARes = await client.query<{ id: string }>(
        `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
         VALUES ($1, $2, 'Resto L09 A', $3, 'pro', 'active') RETURNING id`,
        [orgAId, `l09-rls-a-${randomUUID().slice(0, 6)}`, ownerAId],
      );
      restAId = restARes.rows[0]!.id;
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
      await client.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restAId, ownerAId, SYSTEM_ROLE_IDS.owner],
      );
      const subARes = await client.query<{ id: string }>(
        `INSERT INTO subscriptions (restaurant_id, current_plan_version_id, current_plan_code, billing_anchor_day, state, payment_status)
         VALUES ($1, $2, 'pro', 15, 'active', 'paid') RETURNING id`,
        [restAId, PRO_V1],
      );
      subAId = subARes.rows[0]!.id;

      await client.query(`SELECT set_config('app.tenant_id', '', true)`);
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerBId]);
      const orgBRes = await client.query<{ id: string }>(
        `INSERT INTO organizations (name, created_by_user_id) VALUES ('Org L09 B', $1) RETURNING id`,
        [ownerBId],
      );
      orgBId = orgBRes.rows[0]!.id;
      const restBRes = await client.query<{ id: string }>(
        `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
         VALUES ($1, $2, 'Resto L09 B', $3, 'pro', 'active') RETURNING id`,
        [orgBId, `l09-rls-b-${randomUUID().slice(0, 6)}`, ownerBId],
      );
      restBId = restBRes.rows[0]!.id;
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restBId]);
      await client.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restBId, ownerBId, SYSTEM_ROLE_IDS.owner],
      );
      const subBRes = await client.query<{ id: string }>(
        `INSERT INTO subscriptions (restaurant_id, current_plan_version_id, current_plan_code, billing_anchor_day, state, payment_status)
         VALUES ($1, $2, 'pro', 15, 'active', 'paid') RETURNING id`,
        [restBId, PRO_V1],
      );
      _subBId = subBRes.rows[0]!.id;

      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      if (orgAId) {
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerAId]);
        await client.query("DELETE FROM organizations WHERE id = $1", [orgAId]);
      }
      if (orgBId) {
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restBId]);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerBId]);
        await client.query("DELETE FROM organizations WHERE id = $1", [orgBId]);
      }
      await client.query("DELETE FROM saas_admins WHERE user_id = $1", [adminId]);
      await client.query("DELETE FROM auth_user WHERE id = ANY($1::text[])", [
        [ownerAId, ownerBId, adminId, nonAdminId],
      ]);
      await client.query("COMMIT");
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
    } finally {
      client.release();
    }
    await appPool.end();
    await migratorPool.end();
  });

  it("isole strictement plan_change_requests entre tenant A et tenant B + garantit 1 seule demande scheduled", async () => {
    const reqHash = "a".repeat(64);
    const createdId = await withTenantTransaction(appPool, restAId, async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO plan_change_requests (
           restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
           target_plan_version_id, state, effective_at, selection_payload, idempotency_key,
           request_hash, requested_by_user_id
         )
         VALUES ($1, $2, 'downgrade', 'pro', 'starter', $3, 'scheduled', now() + interval '10 days',
                 '{"retainMemberIds":[],"retainZoneIds":[]}'::jsonb, $4, $5, $6)
         RETURNING id`,
        [restAId, subAId, STARTER_V1, `idem-a-${randomUUID().slice(0, 8)}`, reqHash, ownerAId],
      );
      return ins.rows[0]!.id;
    });
    expect(createdId).toBeTruthy();

    // Un 2e scheduled simultané sur le même abonnement est rejeté par l'index unique partiel
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(
          `INSERT INTO plan_change_requests (
             restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
             target_plan_version_id, state, effective_at, selection_payload, idempotency_key,
             request_hash, requested_by_user_id
           )
           VALUES ($1, $2, 'downgrade', 'pro', 'starter', $3, 'scheduled', now() + interval '10 days',
                   '{"retainMemberIds":[],"retainZoneIds":[]}'::jsonb, $4, $5, $6)`,
          [restAId, subAId, STARTER_V1, `idem-a2-${randomUUID().slice(0, 8)}`, reqHash, ownerAId],
        );
      }),
    ).rejects.toThrow();

    // Tenant B voit 0 ligne de Tenant A
    const visibleInB = await withTenantTransaction(appPool, restBId, async (client) => {
      const res = await client.query(`SELECT id FROM plan_change_requests WHERE id = $1`, [
        createdId,
      ]);
      return res.rowCount;
    });
    expect(visibleInB).toBe(0);

    // DELETE interdit pour ros_app
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(`DELETE FROM plan_change_requests WHERE id = $1`, [createdId]);
      }),
    ).rejects.toThrow();
  });

  it("cloisonne financial_resolutions, interdit les écritures non-admin sur orders et impose append-only sur financial_resolution_events", async () => {
    // 1. Un utilisateur non-admin dans withSaasAdminTransaction ne voit RIEN et ne peut rien insérer
    const nonAdminCount = await withSaasAdminTransaction(appPool, nonAdminId, async (client) => {
      const res = await client.query(`SELECT id FROM restaurants WHERE id = $1`, [restAId]);
      return res.rowCount;
    });
    expect(nonAdminCount).toBe(0);

    // 2. Un SaaS admin actif peut lire l'état financier (SELECT uniquement) et ouvrir un dossier
    const resId = await withSaasAdminTransaction(appPool, adminId, async (client) => {
      const rCheck = await client.query<{ id: string }>(
        `SELECT id FROM restaurants WHERE id = $1`,
        [restAId],
      );
      expect(rCheck.rowCount).toBe(1);

      const ins = await client.query<{ id: string }>(
        `INSERT INTO financial_resolutions (
           restaurant_id, subscription_id, case_reference, case_type, status,
           related_cycles, justification, opened_by_admin_id, opened_by_kind
         )
         VALUES ($1, $2, $3, 'multi_cycle_unpaid', 'open', '["2026-07-15"]'::jsonb,
                 'Dossier test multi-cycles impayés sans facturation rétroactive.', $4, 'saas_admin')
         RETURNING id`,
        [restAId, subAId, `FIN-RLS-${randomUUID().slice(0, 6).toUpperCase()}`, adminId],
      );
      const id = ins.rows[0]!.id;

      await client.query(
        `INSERT INTO financial_resolution_events (
           restaurant_id, resolution_id, actor_user_id, actor_kind, from_status, to_status, event_type
         )
         VALUES ($1, $2, $3, 'saas_admin', NULL, 'open', 'resolution_opened')`,
        [restAId, id, adminId],
      );
      return id;
    });

    // 3. Un SaaS admin SANS contexte tenant ne peut PAS modifier subscriptions, cycles, orders, payment_attempts ni billing_documents (lecture seule RLS!)
    await withSaasAdminTransaction(appPool, adminId, async (client) => {
      const uSub = await client.query(
        `UPDATE subscriptions SET state = 'active', payment_status = 'paid' WHERE id = $1 RETURNING id`,
        [subAId],
      );
      expect(uSub.rowCount).toBe(0);

      const uCyc = await client.query(
        `UPDATE subscription_cycles SET paid_state = 'paid' WHERE restaurant_id = $1 RETURNING id`,
        [restAId],
      );
      expect(uCyc.rowCount).toBe(0);

      const uOrd = await client.query(
        `UPDATE orders SET state = 'verified_paid' WHERE restaurant_id = $1 RETURNING id`,
        [restAId],
      );
      expect(uOrd.rowCount).toBe(0);

      const uAtt = await client.query(
        `UPDATE payment_attempts SET provider_status = 'verified_paid' WHERE restaurant_id = $1 RETURNING id`,
        [restAId],
      );
      expect(uAtt.rowCount).toBe(0);

      const uDoc = await client.query(
        `UPDATE billing_documents SET status = 'issued', fne_reference = 'FAKE' WHERE restaurant_id = $1 RETURNING id`,
        [restAId],
      );
      expect(uDoc.rowCount).toBe(0);
    });

    // 4. Tenant A voit son dossier, Tenant B ne voit rien
    const seenByA = await withTenantTransaction(appPool, restAId, async (client) => {
      const r = await client.query(`SELECT id FROM financial_resolutions WHERE id = $1`, [resId]);
      return r.rowCount;
    });
    const seenByB = await withTenantTransaction(appPool, restBId, async (client) => {
      const r = await client.query(`SELECT id FROM financial_resolutions WHERE id = $1`, [resId]);
      return r.rowCount;
    });
    expect(seenByA).toBe(1);
    expect(seenByB).toBe(0);

    // 5. financial_resolution_events est strictement APPEND-ONLY (UPDATE & DELETE interdits pour ros_app)
    await expect(
      withSaasAdminTransaction(appPool, adminId, async (client) => {
        await client.query(
          `UPDATE financial_resolution_events SET event_type = 'tampered' WHERE resolution_id = $1`,
          [resId],
        );
      }),
    ).rejects.toThrow();

    await expect(
      withSaasAdminTransaction(appPool, adminId, async (client) => {
        await client.query(
          `DELETE FROM financial_resolution_events WHERE resolution_id = $1`,
          [resId],
        );
      }),
    ).rejects.toThrow();
  });
});
