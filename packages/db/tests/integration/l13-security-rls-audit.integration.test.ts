import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_ROLE_IDS, createPgPool, withTenantTransaction, type Pool } from "../../src";

const TEST_APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";
const TEST_MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";

const PRO_V1 = "11000000-0000-4000-8000-000000000002";

/**
 * Liste blanche stricte et exhaustive des seules tables globales non-tenant autorisées
 * sans RLS (tables d'identité Better Auth, référentiels globaux en lecture seule, métadonnées de migration).
 * Toute nouvelle table métier ajoutée dans les lots futurs (L10–L12+) sera automatiquement
 * vérifiée pour `relrowsecurity = true` ET `relforcerowsecurity = true`.
 */
const ALLOWED_GLOBAL_NON_RLS_TABLES = new Set([
  "_ros_migrations",
  "auth_user",
  "auth_session",
  "auth_account",
  "auth_verification",
  "auth_two_factor",
  "permission_catalog",
  "plans",
  "plan_versions",
  "saas_admins",
]);

/** Tables append-only (L00–L12) : ros_app ne doit avoir QUE SELECT + INSERT (aucun UPDATE/DELETE/TRUNCATE). */
const APPEND_ONLY_TABLES = [
  "security_events",
  "reservation_events",
  "quota_ledger",
  "subscription_events",
  "payment_events",
  "order_events",
  "financial_resolution_events",
  "notification_attempts",
  "external_record_links",
  "migration_audit_events",
  "audit_events",
] as const;

/** Tables financières/contractuelles & journaux/rapports (L00–L12) : ros_app ne doit JAMAIS posséder DELETE ou TRUNCATE. */
const NO_DELETE_FINANCIAL_TABLES = [
  "subscriptions",
  "subscription_cycles",
  "orders",
  "payment_attempts",
  "billing_documents",
  "plan_change_requests",
  "financial_resolutions",
  "notification_outbox",
  "reminder_intents",
  "migration_jobs",
  "export_artifacts",
  "saved_reports",
  "report_shares",
] as const;

/** Tables référentielles globales : strictement SELECT-only pour ros_app. */
const READ_ONLY_CATALOG_TABLES = [
  "permission_catalog",
  "plans",
  "plan_versions",
  "saas_admins",
] as const;

describe("Lot 13 (L13) — Audit exhaustif FORCE RLS, privilèges PostgreSQL 16 & isolation fail-closed (SEC-001, SEC-006)", () => {
  let appPool: Pool;
  let migratorPool: Pool;

  const runId = randomUUID().slice(0, 8);
  const ownerAId = `l13-owner-a-${runId}`;
  const ownerBId = `l13-owner-b-${runId}`;
  const adminId = `l13-admin-${runId}`;

  let orgAId = "";
  let orgBId = "";
  let restAId = "";
  let restBId = "";
  let customRoleAId = "";
  let reservationAId = "";
  let orderAId = "";
  let attemptAId = "";
  let subAId = "";
  let resolutionAId = "";
  let discoveredTenantTables: string[] = [];

  beforeAll(async () => {
    appPool = createPgPool(TEST_APP_URL, 4);
    migratorPool = createPgPool(TEST_MIGRATOR_URL, 4);

    // 1. Découverte dynamique des tables du schéma public
    const tableRes = await migratorPool.query<{ table_name: string }>(
      `SELECT c.relname AS table_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
       ORDER BY c.relname`,
    );
    discoveredTenantTables = tableRes.rows
      .map((r) => r.table_name)
      .filter((t) => !ALLOWED_GLOBAL_NON_RLS_TABLES.has(t));

    // 2. Seed synthétique multi-tenant complet pour prouver l'isolation empirique (A vs B vs sans contexte)
    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      for (const [id, name] of [
        [ownerAId, "Owner L13 A"],
        [ownerBId, "Owner L13 B"],
        [adminId, "Admin L13"],
      ] as const) {
        await client.query(
          `INSERT INTO auth_user (id, name, email, email_verified)
           VALUES ($1, $2, $3, true)`,
          [id, name, `${id}@ros-l13-audit.test`],
        );
      }
      await client.query(`INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active')`, [
        adminId,
      ]);

      // Tenant A
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerAId]);
      orgAId = (
        await client.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L13 A ${runId}`, ownerAId],
        )
      ).rows[0]!.id;

      restAId = (
        await client.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
           VALUES ($1, $2, 'Resto L13 A', $3, 'premium', 'active') RETURNING id`,
          [orgAId, `l13-audit-a-${runId}`, ownerAId],
        )
      ).rows[0]!.id;

      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
      await client.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restAId, ownerAId, SYSTEM_ROLE_IDS.owner],
      );

      customRoleAId = (
        await client.query<{ id: string }>(
          `INSERT INTO roles (restaurant_id, code, label, is_system)
           VALUES ($1, $2, 'Chef de rang L13', false) RETURNING id`,
          [restAId, `chef_l13_${runId}`],
        )
      ).rows[0]!.id;
      await client.query(
        `INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, 'reservation:read')`,
        [customRoleAId],
      );

      const zoneAId = (
        await client.query<{ id: string }>(
          `INSERT INTO zones (restaurant_id, name, name_normalized, is_active, sort_order)
           VALUES ($1, 'Salle A', 'salle a', true, 0) RETURNING id`,
          [restAId],
        )
      ).rows[0]!.id;

      const tableAId = (
        await client.query<{ id: string }>(
          `INSERT INTO dining_tables (restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity, is_active)
           VALUES ($1, $2, 'T-L13-A', 't-l13-a', 1, 4, true) RETURNING id`,
          [restAId, zoneAId],
        )
      ).rows[0]!.id;

      const customerAId = (
        await client.query<{ id: string }>(
          `INSERT INTO customers (restaurant_id, name, phone_e164, email_normalized)
           VALUES ($1, 'Client Confidentiel A', '+2250701112233', $2) RETURNING id`,
          [restAId, `client.a.${runId}@example.test`],
        )
      ).rows[0]!.id;

      const startsAt = new Date(Date.now() + 48 * 3600 * 1000);
      const endsAt = new Date(startsAt.getTime() + 90 * 60 * 1000);

      reservationAId = (
        await client.query<{ id: string }>(
          `INSERT INTO reservations (
             restaurant_id, customer_id, public_reference, party_size, service_name,
             service_start, service_end, duration_minutes, state, confirmation_mode, source
           )
           VALUES ($1, $2, $3, 2, 'Dîner', $4::timestamptz, $5::timestamptz, 90, 'confirmed', 'auto', 'public')
           RETURNING id`,
          [
            restAId,
            customerAId,
            `ROS-L13${runId.slice(0, 6).toUpperCase()}`,
            startsAt.toISOString(),
            endsAt.toISOString(),
          ],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO reservation_events (
           restaurant_id, reservation_id, actor_kind, from_state, to_state, event_type
         ) VALUES ($1, $2, 'system', NULL, 'confirmed', 'l13_seed')`,
        [restAId, reservationAId],
      );

      await client.query(
        `INSERT INTO reservation_access_tokens (restaurant_id, reservation_id, token_hash, generation, expires_at)
         VALUES ($1, $2, $3, 1, now() + interval '2 days')`,
        [restAId, reservationAId, "b".repeat(64)],
      );

      await client.query(
        `INSERT INTO occupancy_blocks (restaurant_id, table_id, period, reason, block_kind)
         VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), 'Seed L13', 'manual_block')`,
        [restAId, tableAId, startsAt.toISOString(), endsAt.toISOString()],
      );

      await client.query(
        `INSERT INTO quota_ledger (restaurant_id, reservation_id, cycle_key, entry_kind, units, idempotency_key)
         VALUES ($1, $2, '2026-11-01', 'consume', 1, $3)`,
        [restAId, reservationAId, `l13-q-${runId}`],
      );

      await client.query(
        `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome)
         VALUES ($1, $2, 'l13_audit_seed', 'low', 'success')`,
        [restAId, ownerAId],
      );

      subAId = (
        await client.query<{ id: string }>(
          `INSERT INTO subscriptions (restaurant_id, current_plan_version_id, current_plan_code, billing_anchor_day, state, payment_status)
           VALUES ($1, $2, 'pro', 15, 'active', 'paid') RETURNING id`,
          [restAId, PRO_V1],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO subscription_events (restaurant_id, subscription_id, actor_kind, to_state, event_type)
         VALUES ($1, $2, 'system', 'active', 'l13_sub_seed')`,
        [restAId, subAId],
      );

      const cycleStart = new Date();
      const cycleEnd = new Date(Date.now() + 30 * 24 * 3600 * 1000);
      orderAId = (
        await client.query<{ id: string }>(
          `INSERT INTO orders (
             restaurant_id, subscription_id, plan_version_id, plan_code, order_reference,
             idempotency_key, request_hash, purpose, state, amount_minor, currency,
             period_starts_at, period_ends_at, target_cycle_key, price_snapshot,
             client_acknowledged_at, expires_at, created_by_user_id
           )
           VALUES (
             $1, $2, $3, 'pro', $4, $5, $6, 'renewal', 'pending', 1000, 'XOF',
             $7::timestamptz, $8::timestamptz, '2026-11-15', '{}'::jsonb, now(), now() + interval '1 hour', $9
           ) RETURNING id`,
          [
            restAId,
            subAId,
            PRO_V1,
            `ORD-L13-${runId.toUpperCase()}`,
            `l13-ord-${runId}`,
            "c".repeat(64),
            cycleStart.toISOString(),
            cycleEnd.toISOString(),
            ownerAId,
          ],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO order_events (restaurant_id, order_id, actor_kind, from_state, to_state, event_type)
         VALUES ($1, $2, 'system', 'created', 'pending', 'l13_order_seed')`,
        [restAId, orderAId],
      );

      attemptAId = (
        await client.query<{ id: string }>(
          `INSERT INTO payment_attempts (
             restaurant_id, order_id, provider, provider_ref, idempotency_key,
             requested_amount_minor, currency, provider_status, checkout_url, merchant_id
           )
           VALUES ($1, $2, 'jeko_simulator', $3, $4, 1000, 'XOF', 'pending', 'http://localhost:3113/sim', 'm-l13')
           RETURNING id`,
          [restAId, orderAId, `jeko-l13-${runId}`, `att-l13-${runId}`],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO payment_events (
           restaurant_id, payment_attempt_id, provider, external_event_id,
           event_type, signature_valid, payload_digest, process_status
         )
         VALUES ($1, $2, 'jeko_simulator', $3, 'payment.pending', true, $4, 'processed')`,
        [restAId, attemptAId, `evt-l13-${runId}`, "d".repeat(64)],
      );

      await client.query(`SELECT set_config('app.saas_admin_id', $1, true)`, [adminId]);
      resolutionAId = (
        await client.query<{ id: string }>(
          `INSERT INTO financial_resolutions (
             restaurant_id, subscription_id, case_reference, case_type, status,
             related_cycles, justification, opened_by_admin_id, opened_by_kind
           )
           VALUES ($1, $2, $3, 'multi_cycle_unpaid', 'open', '[]'::jsonb, 'Dossier synthétique audit L13 FORCE RLS et isolation multi-tenant.', $4, 'saas_admin')
           RETURNING id`,
          [restAId, subAId, `FIN-L13-${runId.toUpperCase()}`, adminId],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO financial_resolution_events (
           restaurant_id, resolution_id, actor_user_id, actor_kind, to_status, event_type
         )
         VALUES ($1, $2, $3, 'saas_admin', 'open', 'l13_res_seed')`,
        [restAId, resolutionAId, adminId],
      );
      await client.query(`SELECT set_config('app.saas_admin_id', '', true)`);

      // Tenant B (vide pour tester l'isolation cross-tenant)
      await client.query(`SELECT set_config('app.tenant_id', '', true)`);
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerBId]);
      orgBId = (
        await client.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L13 B ${runId}`, ownerBId],
        )
      ).rows[0]!.id;

      restBId = (
        await client.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
           VALUES ($1, $2, 'Resto L13 B', $3, 'starter', 'active') RETURNING id`,
          [orgBId, `l13-audit-b-${runId}`, ownerBId],
        )
      ).rows[0]!.id;

      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restBId]);
      await client.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restBId, ownerBId, SYSTEM_ROLE_IDS.owner],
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
    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      if (restAId) {
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerAId]);
        await client.query(`DELETE FROM financial_resolution_events WHERE restaurant_id = $1`, [
          restAId,
        ]);
        await client.query(`DELETE FROM financial_resolutions WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM payment_events WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM payment_attempts WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM order_events WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM orders WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [
          restAId,
        ]);
        await client.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM role_permissions WHERE role_id = $1`, [customRoleAId]);
        await client.query(`DELETE FROM roles WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restAId]);
        await client.query(`DELETE FROM restaurants WHERE id = $1`, [restAId]);
      }
      if (restBId) {
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restBId]);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerBId]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restBId]);
        await client.query(`DELETE FROM restaurants WHERE id = $1`, [restBId]);
      }
      if (orgAId) {
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerAId]);
        await client.query(`DELETE FROM organizations WHERE id = $1`, [orgAId]);
      }
      if (orgBId) {
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerBId]);
        await client.query(`DELETE FROM organizations WHERE id = $1`, [orgBId]);
      }
      await client.query(`DELETE FROM saas_admins WHERE user_id = $1`, [adminId]);
      await client.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [
        [ownerAId, ownerBId, adminId],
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

  it("1. Vérifie que 100 % des tables multi-tenant ont ENABLE + FORCE ROW LEVEL SECURITY et >= 1 policy active", async () => {
    const res = await migratorPool.query<{
      table_name: string;
      rls_enabled: boolean;
      force_rls: boolean;
      policy_count: number;
    }>(
      `SELECT c.relname AS table_name,
              c.relrowsecurity AS rls_enabled,
              c.relforcerowsecurity AS force_rls,
              (SELECT count(*)::int
               FROM pg_policies p
               WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policy_count
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
       ORDER BY c.relname`,
    );

    const tenantRows = res.rows.filter((r) => !ALLOWED_GLOBAL_NON_RLS_TABLES.has(r.table_name));
    expect(tenantRows.length).toBeGreaterThan(0);
    // Vérifie dynamiquement 100 % des tables multi-tenant découvertes (sans comptage figé)
    const violations: string[] = [];
    for (const row of tenantRows) {
      if (!row.rls_enabled) violations.push(`${row.table_name}: relrowsecurity=false`);
      if (!row.force_rls) violations.push(`${row.table_name}: relforcerowsecurity=false`);
      if (row.policy_count < 1) violations.push(`${row.table_name}: 0 pg_policies`);
    }
    expect(violations).toEqual([]);
  });

  it("2. Vérifie que ros_app est strictement NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB", async () => {
    const res = await migratorPool.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
    }>(
      `SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
       FROM pg_roles
       WHERE rolname = 'ros_app'`,
    );

    expect(res.rowCount).toBe(1);
    expect(res.rows[0]).toEqual({
      rolname: "ros_app",
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
    });
  });

  it("3. Vérifie les privilèges minimaux : 11 tables append-only (L00–L12) sans UPDATE/DELETE, tables protégées sans DELETE, catalogues SELECT-only, _ros_migrations révoquée", async () => {
    const res = await migratorPool.query<{
      table_name: string;
      privilege_type: string;
    }>(
      `SELECT table_name, privilege_type
       FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND grantee = 'ros_app'`,
    );

    const privsByTable = new Map<string, Set<string>>();
    for (const row of res.rows) {
      const set = privsByTable.get(row.table_name) ?? new Set<string>();
      set.add(row.privilege_type);
      privsByTable.set(row.table_name, set);
    }

    for (const table of APPEND_ONLY_TABLES) {
      const privs = privsByTable.get(table) ?? new Set<string>();
      expect(privs.has("SELECT"), `${table} doit autoriser SELECT`).toBe(true);
      expect(privs.has("INSERT"), `${table} doit autoriser INSERT`).toBe(true);
      expect(privs.has("UPDATE"), `${table} ne doit JAMAIS autoriser UPDATE à ros_app`).toBe(false);
      expect(privs.has("DELETE"), `${table} ne doit JAMAIS autoriser DELETE à ros_app`).toBe(false);
      expect(privs.has("TRUNCATE"), `${table} ne doit JAMAIS autoriser TRUNCATE à ros_app`).toBe(
        false,
      );
    }

    for (const table of NO_DELETE_FINANCIAL_TABLES) {
      const privs = privsByTable.get(table) ?? new Set<string>();
      expect(privs.has("DELETE"), `${table} ne doit pas autoriser DELETE à ros_app`).toBe(false);
      expect(privs.has("TRUNCATE"), `${table} ne doit pas autoriser TRUNCATE à ros_app`).toBe(
        false,
      );
    }

    for (const table of READ_ONLY_CATALOG_TABLES) {
      const privs = Array.from(privsByTable.get(table) ?? []).sort();
      expect(privs, `${table} doit être strictement SELECT-only pour ros_app`).toEqual(["SELECT"]);
    }

    // Durcissement 0012 : ros_app ne possède AUCUN privilège sur _ros_migrations
    const migrationsPrivs = Array.from(privsByTable.get("_ros_migrations") ?? []).sort();
    expect(migrationsPrivs, `_ros_migrations ne doit accorder aucun privilège à ros_app`).toEqual([]);
  });

  it("4. Prouve empiriquement qu'une connexion ros_app sans app.tenant_id lit strictement 0 ligne sensible sur 100 % des tables multi-tenant", async () => {
    const client = await appPool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      // S'assure explicitement qu'aucune GUC de contexte n'est active
      for (const setting of [
        "app.tenant_id",
        "app.user_id",
        "app.saas_admin_id",
        "app.public_restaurant_slug",
        "app.reservation_token_hash",
        "app.invitation_token_hash",
        "app.webhook_provider_ref",
        "app.webhook_ingest",
      ]) {
        await client.query(`SELECT set_config($1, '', true)`, [setting]);
      }

      const leakedTables: Array<{ table: string; count: number }> = [];

      for (const table of discoveredTenantTables) {
        if (table === "roles") {
          // Les 3 rôles système globaux (is_system=true) sont publics ; 0 rôle personnalisé tenant ne doit être visible
          const r = await client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM roles WHERE is_system = false`,
          );
          if ((r.rows[0]?.cnt ?? 0) > 0) {
            leakedTables.push({ table: "roles(custom)", count: r.rows[0]!.cnt });
          }
          continue;
        }
        if (table === "role_permissions") {
          // Seules les permissions des rôles système immuables sont visibles ; 0 permission custom tenant
          const r = await client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt
             FROM role_permissions rp
             LEFT JOIN roles ro ON ro.id = rp.role_id
             WHERE ro.is_system IS DISTINCT FROM true`,
          );
          if ((r.rows[0]?.cnt ?? 0) > 0) {
            leakedTables.push({ table: "role_permissions(custom)", count: r.rows[0]!.cnt });
          }
          continue;
        }

        const r = await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM "${table}"`);
        if ((r.rows[0]?.cnt ?? 0) > 0) {
          leakedTables.push({ table, count: r.rows[0]!.cnt });
        }
      }

      await client.query("COMMIT");
      expect(leakedTables).toEqual([]);
    } finally {
      client.release();
    }
  });

  it("5. Prouve l'isolation cross-tenant stricte (Tenant B voit 0 ligne de Tenant A) et l'absence de fuite SET LOCAL sur pool max=1", async () => {
    const singleConnPool = createPgPool(TEST_APP_URL, 1);
    try {
      // Transaction 1 : Tenant A voit bien ses données
      const seenByA = await withTenantTransaction(singleConnPool, restAId, async (client) => {
        const res = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM reservations WHERE id = $1`,
          [reservationAId],
        );
        return res.rows[0]?.cnt ?? 0;
      });
      expect(seenByA).toBe(1);

      // Transaction 2 sur LA MÊME connexion physique : aucune GUC posée -> 0 ligne (SET LOCAL purgé)
      const client = await singleConnPool.connect();
      try {
        const leakedAfterRelease = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM reservations WHERE id = $1`,
          [reservationAId],
        );
        expect(leakedAfterRelease.rows[0]?.cnt).toBe(0);
      } finally {
        client.release();
      }

      // Transaction 3 : Tenant B voit 0 ligne de Tenant A sur toutes les tables sensibles
      await withTenantTransaction(singleConnPool, restBId, async (client) => {
        const checks = [
          ["restaurants", `SELECT count(*)::int AS cnt FROM restaurants WHERE id = $1`, [restAId]],
          [
            "memberships",
            `SELECT count(*)::int AS cnt FROM memberships WHERE restaurant_id = $1`,
            [restAId],
          ],
          [
            "customers",
            `SELECT count(*)::int AS cnt FROM customers WHERE restaurant_id = $1`,
            [restAId],
          ],
          [
            "reservations",
            `SELECT count(*)::int AS cnt FROM reservations WHERE id = $1`,
            [reservationAId],
          ],
          [
            "reservation_access_tokens",
            `SELECT count(*)::int AS cnt FROM reservation_access_tokens WHERE restaurant_id = $1`,
            [restAId],
          ],
          [
            "quota_ledger",
            `SELECT count(*)::int AS cnt FROM quota_ledger WHERE restaurant_id = $1`,
            [restAId],
          ],
          [
            "security_events",
            `SELECT count(*)::int AS cnt FROM security_events WHERE restaurant_id = $1`,
            [restAId],
          ],
          ["subscriptions", `SELECT count(*)::int AS cnt FROM subscriptions WHERE id = $1`, [subAId]],
          ["orders", `SELECT count(*)::int AS cnt FROM orders WHERE id = $1`, [orderAId]],
          [
            "payment_attempts",
            `SELECT count(*)::int AS cnt FROM payment_attempts WHERE id = $1`,
            [attemptAId],
          ],
          [
            "payment_events",
            `SELECT count(*)::int AS cnt FROM payment_events WHERE restaurant_id = $1`,
            [restAId],
          ],
          [
            "financial_resolutions",
            `SELECT count(*)::int AS cnt FROM financial_resolutions WHERE id = $1`,
            [resolutionAId],
          ],
          [
            "roles(custom)",
            `SELECT count(*)::int AS cnt FROM roles WHERE id = $1`,
            [customRoleAId],
          ],
        ] as const;

        for (const [label, sql, params] of checks) {
          const r = await client.query<{ cnt: number }>(sql, [...params]);
          expect(r.rows[0]?.cnt, `Fuite cross-tenant détectée sur ${label}`).toBe(0);
        }
      });
    } finally {
      await singleConnPool.end();
    }
  });

  it("6. Prouve par tentative DML directe sous ros_app que UPDATE et DELETE échouent (42501) sur les 11 tables append-only (L00–L12) et que _ros_migrations est inaccessible", async () => {
    const updateSqls: Array<[string, string]> = [
      ["security_events", `UPDATE security_events SET event_type = 'tampered' WHERE restaurant_id = $1`],
      ["reservation_events", `UPDATE reservation_events SET event_type = 'tampered' WHERE restaurant_id = $1`],
      ["quota_ledger", `UPDATE quota_ledger SET units = 0 WHERE restaurant_id = $1`],
      ["subscription_events", `UPDATE subscription_events SET event_type = 'tampered' WHERE restaurant_id = $1`],
      ["payment_events", `UPDATE payment_events SET event_type = 'tampered' WHERE restaurant_id = $1`],
      ["order_events", `UPDATE order_events SET event_type = 'tampered' WHERE restaurant_id = $1`],
      [
        "financial_resolution_events",
        `UPDATE financial_resolution_events SET event_type = 'tampered' WHERE restaurant_id = $1`,
      ],
      [
        "notification_attempts",
        `UPDATE notification_attempts SET result_state = 'tampered' WHERE restaurant_id = $1`,
      ],
      [
        "external_record_links",
        `UPDATE external_record_links SET source_external_id = 'tampered' WHERE restaurant_id = $1`,
      ],
      [
        "migration_audit_events",
        `UPDATE migration_audit_events SET action = 'tampered' WHERE restaurant_id = $1`,
      ],
      ["audit_events", `UPDATE audit_events SET action = 'tampered' WHERE restaurant_id = $1`],
    ];

    for (const [table, sql] of updateSqls) {
      await expect(
        withTenantTransaction(appPool, restAId, async (client) => {
          await client.query(sql, [restAId]);
        }),
        `UPDATE devrait être refusé sur ${table}`,
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        withTenantTransaction(appPool, restAId, async (client) => {
          await client.query(`DELETE FROM "${table}" WHERE restaurant_id = $1`, [restAId]);
        }),
        `DELETE devrait être refusé sur ${table}`,
      ).rejects.toMatchObject({ code: "42501" });
    }

    await expect(
      appPool.query(`SELECT count(*) FROM _ros_migrations`),
      `ros_app ne doit pas pouvoir lire _ros_migrations`,
    ).rejects.toMatchObject({ code: "42501" });
  });
});
