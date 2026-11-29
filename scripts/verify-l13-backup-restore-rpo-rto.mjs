#!/usr/bin/env node
/**
 * Lot 13 (L13) — Test réel de sauvegarde / restauration PostgreSQL 16 (OPS-001, DEC-078)
 *
 * 1. Insère un jeu de données synthétique dans `restaurant_os_test_l13`.
 * 2. Exécute un `pg_dump --format=custom` réel via le conteneur Docker `ros-postgres-local`.
 * 3. Crée une base temporaire isolée `restaurant_os_restore_check_l13` et exécute `pg_restore`.
 * 4. Mesure la durée réelle de sauvegarde et de restauration (RTO local mesuré).
 * 5. Vérifie l'intégrité des tables, des données restaurées, des contraintes EXCLUDE,
 *    de `FORCE ROW LEVEL SECURITY` (100 % des tables multi-tenant) et des privilèges `ros_app`.
 * 6. Supprime proprement `restaurant_os_restore_check_l13`, le dump temporaire et les données synthétiques.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const DOCKER_CONTAINER = process.env.ROS_PG_CONTAINER ?? "ros-postgres-local";
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const SOURCE_DB = new URL(MIGRATOR_URL).pathname.replace(/^\//, "");
const RESTORE_DB = "restaurant_os_restore_check_l13";
const RESTORE_APP_URL = `postgresql://ros_app:local_app_dev_only@localhost:5433/${RESTORE_DB}`;
const RESTORE_MIGRATOR_URL = `postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/${RESTORE_DB}`;
const SYSTEM_OWNER_ROLE_ID = "00000000-0000-4000-8000-000000000001";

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

function dockerExec(args) {
  return execFileSync("docker", ["exec", DOCKER_CONTAINER, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function main() {
  if (!SOURCE_DB.startsWith("restaurant_os_test")) {
    throw new Error(`Sécurité isolation : la source doit être une base restaurant_os_test* (reçu: ${SOURCE_DB}).`);
  }

  const runId = randomUUID().slice(0, 8);
  const dumpPathInContainer = `/tmp/ros_l13_backup_${runId}.dump`;
  const sourcePool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });

  const ownerId = `l13-bkp-owner-${runId}`;
  let orgId = "";
  let restId = "";
  let tableId = "";
  let reservationId = "";
  const startsAt = new Date(Date.now() + 72 * 3600 * 1000);
  const endsAt = new Date(startsAt.getTime() + 90 * 60 * 1000);

  let restoreMigratorPool = null;
  let restoreAppPool = null;

  try {
    // 1. Seed synthétique dans restaurant_os_test_l13
    const c = await sourcePool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO auth_user (id, name, email, email_verified)
         VALUES ($1, 'Backup Owner L13', $2, true)`,
        [ownerId, `${ownerId}@ros-l13-backup.test`],
      );
      await c.query(`SELECT set_config('app.user_id', $1, true)`, [ownerId]);
      orgId = (
        await c.query(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org Backup L13 ${runId}`, ownerId],
        )
      ).rows[0].id;
      restId = (
        await c.query(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
           VALUES ($1, $2, 'Resto Backup L13', $3, 'pro', 'active') RETURNING id`,
          [orgId, `l13-bkp-${runId}`, ownerId],
        )
      ).rows[0].id;
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
      await c.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restId, ownerId, SYSTEM_OWNER_ROLE_ID],
      );
      const zoneId = (
        await c.query(
          `INSERT INTO zones (restaurant_id, name, name_normalized, is_active, sort_order)
           VALUES ($1, 'Terrasse Backup', 'terrasse backup', true, 0) RETURNING id`,
          [restId],
        )
      ).rows[0].id;
      tableId = (
        await c.query(
          `INSERT INTO dining_tables (restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity, is_active)
           VALUES ($1, $2, 'T-BKP-01', 't-bkp-01', 1, 4, true) RETURNING id`,
          [restId, zoneId],
        )
      ).rows[0].id;
      const customerId = (
        await c.query(
          `INSERT INTO customers (restaurant_id, name, phone_e164)
           VALUES ($1, 'Client Intégrité Backup', '+2250709998877') RETURNING id`,
          [restId],
        )
      ).rows[0].id;
      const sentinelRef = `ROS-BKP${runId.slice(0, 6).toUpperCase()}`;
      reservationId = (
        await c.query(
          `INSERT INTO reservations (
             restaurant_id, customer_id, public_reference, party_size, service_name,
             service_start, service_end, duration_minutes, state, confirmation_mode, source
           )
           VALUES ($1, $2, $3, 4, 'Dîner', $4::timestamptz, $5::timestamptz, 90, 'confirmed', 'auto', 'public')
           RETURNING id`,
          [
            restId,
            customerId,
            sentinelRef,
            startsAt.toISOString(),
            endsAt.toISOString(),
          ],
        )
      ).rows[0].id;
      await c.query(
        `INSERT INTO occupancy_blocks (restaurant_id, table_id, period, reason, block_kind)
         VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), 'Backup Sentinel L13', 'manual_block')`,
        [restId, tableId, startsAt.toISOString(), endsAt.toISOString()],
      );
      await c.query(
        `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome)
         VALUES ($1, $2, 'l13_backup_sentinel', 'low', 'success')`,
        [restId, ownerId],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    // 2. Sauvegarde pg_dump réelle (format custom compressé, incluant privilèges & propriétaires)
    const dumpStart = performance.now();
    dockerExec([
      "pg_dump",
      "-U",
      "postgres",
      "--format=custom",
      "--no-password",
      "-f",
      dumpPathInContainer,
      SOURCE_DB,
    ]);
    const dumpDurationMs = Number((performance.now() - dumpStart).toFixed(1));
    const dumpSizeBytes = Number(
      dockerExec(["stat", "-c", "%s", dumpPathInContainer]).trim(),
    );
    console.log(
      `[L13 OPS-001] pg_dump réussi : ${dumpSizeBytes} octets en ${dumpDurationMs} ms`,
    );

    // 3. Création de la base temporaire isolée + restauration pg_restore (mesure RTO local)
    dockerExec([
      "psql",
      "-U",
      "postgres",
      "-c",
      `DROP DATABASE IF EXISTS ${RESTORE_DB} WITH (FORCE);`,
    ]);
    dockerExec(["psql", "-U", "postgres", "-c", `CREATE DATABASE ${RESTORE_DB};`]);
    dockerExec([
      "psql",
      "-U",
      "postgres",
      "-d",
      RESTORE_DB,
      "-c",
      `GRANT CONNECT ON DATABASE ${RESTORE_DB} TO ros_migrator, ros_app;`,
    ]);

    const restoreStart = performance.now();
    dockerExec([
      "pg_restore",
      "-U",
      "postgres",
      "-d",
      RESTORE_DB,
      "--exit-on-error",
      dumpPathInContainer,
    ]);
    const restoreDurationMs = Number((performance.now() - restoreStart).toFixed(1));
    console.log(`[L13 OPS-001] pg_restore réussi dans ${RESTORE_DB} en ${restoreDurationMs} ms (RTO local)`);

    // 4. Vérifications d'intégrité post-restauration
    restoreMigratorPool = new Pool({ connectionString: RESTORE_MIGRATOR_URL, max: 2 });
    restoreAppPool = new Pool({ connectionString: RESTORE_APP_URL, max: 2 });

    // 4a. Tables & FORCE RLS 100 %
    const rlsCheck = await restoreMigratorPool.query(
      `SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS force_rls
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
       ORDER BY c.relname`,
    );
    const totalTables = rlsCheck.rows.length;
    const tenantTables = rlsCheck.rows.filter((r) => !ALLOWED_GLOBAL_NON_RLS_TABLES.has(r.table_name));
    const missingRls = tenantTables.filter((r) => !r.rls_enabled || !r.force_rls);
    if (missingRls.length > 0) {
      throw new Error(`FORCE RLS manquant après restauration : ${JSON.stringify(missingRls)}`);
    }

    // 4b. Intégrité des données sentinelles sous ros_app avec app.tenant_id
    const appClient = await restoreAppPool.connect();
    let restoredReservationRef = "";
    let noCtxLeakedRows = -1;
    let excludeConstraintTriggered = false;
    let appendOnlyBlocked = false;

    try {
      // Sans contexte tenant -> 0 ligne lue
      await appClient.query("BEGIN READ ONLY");
      noCtxLeakedRows = (
        await appClient.query(`SELECT count(*)::int AS cnt FROM reservations WHERE id = $1`, [
          reservationId,
        ])
      ).rows[0].cnt;
      await appClient.query("COMMIT");

      // Avec contexte tenant -> donnée restaurée intacte
      await appClient.query("BEGIN");
      await appClient.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
      const resRow = await appClient.query(
        `SELECT public_reference FROM reservations WHERE id = $1`,
        [reservationId],
      );
      restoredReservationRef = resRow.rows[0]?.public_reference ?? "";
      await appClient.query("COMMIT");

      // Vérifie que la contrainte EXCLUDE GiST `occupancy_blocks` est active après restauration (23P01)
      await appClient.query("BEGIN");
      await appClient.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
      try {
        await appClient.query(
          `INSERT INTO occupancy_blocks (restaurant_id, table_id, period, reason, block_kind)
           VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), 'Overlap Check L13', 'manual_block')`,
          [restId, tableId, startsAt.toISOString(), endsAt.toISOString()],
        );
      } catch (pgErr) {
        if (pgErr?.code === "23P01") {
          excludeConstraintTriggered = true;
        } else {
          throw pgErr;
        }
      } finally {
        await appClient.query("ROLLBACK").catch(() => undefined);
      }

      // Vérifie que les privilèges append-only sont préservés après restauration (42501)
      await appClient.query("BEGIN");
      await appClient.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
      try {
        await appClient.query(
          `DELETE FROM security_events WHERE restaurant_id = $1`,
          [restId],
        );
      } catch (pgErr) {
        if (pgErr?.code === "42501") {
          appendOnlyBlocked = true;
        } else {
          throw pgErr;
        }
      } finally {
        await appClient.query("ROLLBACK").catch(() => undefined);
      }
    } finally {
      appClient.release();
    }

    const expectedSentinelRef = `ROS-BKP${runId.slice(0, 6).toUpperCase()}`;
    if (restoredReservationRef !== expectedSentinelRef) {
      throw new Error(`Réservation sentinelle absente après restauration: ${restoredReservationRef}`);
    }
    if (noCtxLeakedRows !== 0) {
      throw new Error(`RLS fail-closed violé après restauration: ${noCtxLeakedRows} lignes lues`);
    }
    if (!excludeConstraintTriggered) {
      throw new Error("Contrainte EXCLUDE GiST non déclenchée après restauration (23P01 attendu)");
    }
    if (!appendOnlyBlocked) {
      throw new Error("Privilèges append-only sur security_events non préservés après restauration");
    }

    const report = {
      status: "PASS",
      sourceDatabase: SOURCE_DB,
      restoreDatabase: RESTORE_DB,
      dumpDurationMs,
      dumpSizeBytes,
      restoreDurationMs,
      rtoLocalMeasuredMs: restoreDurationMs,
      totalTablesRestored: totalTables,
      multiTenantTablesWithForceRls: tenantTables.length,
      sentinelReservationRestored: restoredReservationRef,
      rlsNoContextRows: noCtxLeakedRows,
      excludeConstraintVerified23P01: excludeConstraintTriggered,
      appendOnlyPrivilegeVerified42501: appendOnlyBlocked,
    };
    console.log("\n=== RÉSUMÉ JSON L13 SAUVEGARDE / RESTAURATION (OPS-001) ===");
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error("ÉCHEC vérification L13 sauvegarde/restauration :", err);
    process.exitCode = 1;
  } finally {
    if (restoreAppPool) await restoreAppPool.end().catch(() => undefined);
    if (restoreMigratorPool) await restoreMigratorPool.end().catch(() => undefined);

    // Suppression systématique de la base temporaire et du dump dans le conteneur
    try {
      dockerExec([
        "psql",
        "-U",
        "postgres",
        "-c",
        `DROP DATABASE IF EXISTS ${RESTORE_DB} WITH (FORCE);`,
      ]);
    } catch {
      // ignore
    }
    try {
      dockerExec(["rm", "-f", dumpPathInContainer]);
    } catch {
      // ignore
    }

    // Nettoyage des données sentinelles dans restaurant_os_test_l13
    const c = await sourcePool.connect().catch(() => null);
    if (c) {
      try {
        await c.query("BEGIN");
        if (restId) {
          await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
          await c.query(`SELECT set_config('app.user_id', $1, true)`, [ownerId]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
        }
        if (orgId) {
          await c.query(`SELECT set_config('app.tenant_id', '', true)`);
          await c.query(`SELECT set_config('app.user_id', $1, true)`, [ownerId]);
          await c.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
        }
        await c.query(`DELETE FROM auth_user WHERE id = $1`, [ownerId]);
        await c.query("COMMIT");
      } catch {
        await c.query("ROLLBACK").catch(() => undefined);
      } finally {
        c.release();
      }
    }
    await sourcePool.end().catch(() => undefined);
  }
}

await main();
