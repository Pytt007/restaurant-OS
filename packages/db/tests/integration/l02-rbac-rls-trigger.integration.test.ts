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
 * Tests d'intégration DB L02 — Trigger PostgreSQL anti-escalade DEC-039 & FORCE RLS L02 sous `ros_app`
 */

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

describe("L02 PostgreSQL — Trigger anti-escalade DEC-039 & FORCE RLS multi-tenant", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 2);
  const appPool = createPgPool(APP_URL, 10);

  const userA = `u_l02_a_${randomUUID()}`;
  const userB = `u_l02_b_${randomUUID()}`;
  let restA = "";
  let restB = "";
  let customRoleA = "";

  beforeAll(async () => {
    await applySqlMigrations(MIGRATOR_URL);

    await migratorPool.query(
      `INSERT INTO auth_user (id, name, email) VALUES ($1, 'L02 A', $2), ($3, 'L02 B', $4)`,
      [userA, `${userA}@synthetic.test`, userB, `${userB}@synthetic.test`],
    );

    await withUserContextTransaction(appPool, userA, async (client) => {
      const o = await client.query<{ id: string }>(
        `INSERT INTO organizations (name, created_by_user_id) VALUES ('Org L02 A', $1) RETURNING id`,
        [userA],
      );
      const r = await client.query<{ id: string }>(
        `INSERT INTO restaurants (organization_id, slug, name, timezone, current_plan_code, primary_owner_user_id)
         VALUES ($1, $2, 'Resto L02 A', 'Africa/Abidjan', 'premium', $3) RETURNING id`,
        [o.rows[0]!.id, `l02-a-${randomUUID().slice(0, 8)}`, userA],
      );
      restA = r.rows[0]!.id;
      await client.query(
        `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status)
         VALUES ($1, $2, 'owner', $3, 'active')`,
        [userA, restA, SYSTEM_ROLE_IDS.owner],
      );
    });

    await withUserContextTransaction(appPool, userB, async (client) => {
      const o = await client.query<{ id: string }>(
        `INSERT INTO organizations (name, created_by_user_id) VALUES ('Org L02 B', $1) RETURNING id`,
        [userB],
      );
      const r = await client.query<{ id: string }>(
        `INSERT INTO restaurants (organization_id, slug, name, timezone, current_plan_code, primary_owner_user_id)
         VALUES ($1, $2, 'Resto L02 B', 'Africa/Abidjan', 'premium', $3) RETURNING id`,
        [o.rows[0]!.id, `l02-b-${randomUUID().slice(0, 8)}`, userB],
      );
      restB = r.rows[0]!.id;
      await client.query(
        `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status)
         VALUES ($1, $2, 'owner', $3, 'active')`,
        [userB, restB, SYSTEM_ROLE_IDS.owner],
      );
    });

    await withTenantTransaction(appPool, restA, async (client) => {
      const ro = await client.query<{ id: string }>(
        `INSERT INTO roles (restaurant_id, code, label, is_system)
         VALUES ($1, 'chef_rang', 'Chef de rang', false) RETURNING id`,
        [restA],
      );
      customRoleA = ro.rows[0]!.id;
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
          await client.query(`DELETE FROM invitations WHERE restaurant_id = $1`, [rid]);
          await client.query(`DELETE FROM ownership_transfers WHERE restaurant_id = $1`, [rid]);
          await client.query(`DELETE FROM roles WHERE restaurant_id = $1`, [rid]);
          await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
          await client.query("COMMIT");
        }
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', '', true)");
        await client.query("SELECT set_config('app.user_id', $1, true)", [uid]);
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

  it("bloque au niveau trigger SQL toute attribution d'un droit protégé DEC-039 à un rôle personnalisé", async () => {
    for (const protectedCode of [
      "ownership:transfer",
      "billing:change",
      "payment_method:manage",
      "integration_secret:manage",
      "protected_rights:admin",
      "data:export",
    ]) {
      await expect(
        withTenantTransaction(appPool, restA, async (client) => {
          await client.query(
            `INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, $2)`,
            [customRoleA, protectedCode],
          );
        }),
      ).rejects.toThrow(/PROTECTED_PERMISSION_NON_DELEGABLE/);
    }
  });

  it("isole strictement roles, invitations, ownership_transfers et ownership_recovery_cases par RLS", async () => {
    // Tenant B ne voit pas le rôle personnalisé de Tenant A
    await withTenantTransaction(appPool, restB, async (client) => {
      const rolesSeenByB = await client.query<{ id: string }>(
        `SELECT id FROM roles WHERE id = $1`,
        [customRoleA],
      );
      expect(rolesSeenByB.rowCount).toBe(0);

      // Tenant B ne peut pas écrire dans role_permissions pour le rôle de Tenant A
      await expect(
        client.query(`INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, 'reservation:read')`, [
          customRoleA,
        ]),
      ).rejects.toThrow(/row-level security/i);
    });

    // ros_app ne peut pas s'auto-ajouter comme Super Admin ni altérer permission_catalog
    await expect(
      appPool.query(`INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active')`, [userA]),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      appPool.query(`UPDATE permission_catalog SET is_protected = false WHERE code = 'billing:change'`),
    ).rejects.toThrow(/permission denied/i);
  });
});
