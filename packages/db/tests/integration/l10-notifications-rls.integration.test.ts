import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_ROLE_IDS, createPgPool, withTenantTransaction, type Pool } from "../../src";

const TEST_APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l10";
const TEST_MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l10";

describe("Lot 10 (L10) — RLS PostgreSQL 16 & contraintes : notification_outbox, reminder_intents & notification_attempts", () => {
  let appPool: Pool;
  let migratorPool: Pool;

  const ownerAId = `l10-owner-a-${randomUUID().slice(0, 8)}`;
  const ownerBId = `l10-owner-b-${randomUUID().slice(0, 8)}`;
  let orgAId = "";
  let orgBId = "";
  let restAId = "";
  let restBId = "";
  let resAId = "";
  let resBId = "";

  beforeAll(async () => {
    appPool = createPgPool(TEST_APP_URL, 5);
    migratorPool = createPgPool(TEST_MIGRATOR_URL, 5);

    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");

      for (const [id, name] of [
        [ownerAId, "Owner L10 A"],
        [ownerBId, "Owner L10 B"],
      ] as const) {
        await client.query(
          `INSERT INTO auth_user (id, name, email, email_verified)
           VALUES ($1, $2, $3, true)`,
          [id, name, `${id}@ros-l10-rls.test`],
        );
      }

      // Tenant A
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerAId]);
      orgAId = (
        await client.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ('Org L10 A', $1) RETURNING id`,
          [ownerAId],
        )
      ).rows[0]!.id;
      restAId = (
        await client.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
           VALUES ($1, $2, 'Resto L10 A', $3, 'pro', 'active') RETURNING id`,
          [orgAId, `l10-rls-a-${randomUUID().slice(0, 6)}`, ownerAId],
        )
      ).rows[0]!.id;
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
      await client.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restAId, ownerAId, SYSTEM_ROLE_IDS.owner],
      );
      const custAId = (
        await client.query<{ id: string }>(
          `INSERT INTO customers (restaurant_id, name, email_normalized)
           VALUES ($1, 'Client A', 'client-a@ros-l10.test') RETURNING id`,
          [restAId],
        )
      ).rows[0]!.id;
      resAId = (
        await client.query<{ id: string }>(
          `INSERT INTO reservations (
             restaurant_id, public_reference, customer_id, party_size, service_name,
             service_start, service_end, duration_minutes, state, confirmation_mode, source
           )
           VALUES ($1, $2, $3, 2, 'Dîner', now() + interval '36 hours', now() + interval '37 hours 30 minutes', 90, 'confirmed', 'auto', 'public')
           RETURNING id`,
          [restAId, `ROS-A${randomUUID().slice(0, 7).toUpperCase().replace(/[^A-Z0-9]/g, "9")}`, custAId],
        )
      ).rows[0]!.id;

      // Tenant B
      await client.query(`SELECT set_config('app.tenant_id', '', true)`);
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [ownerBId]);
      orgBId = (
        await client.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ('Org L10 B', $1) RETURNING id`,
          [ownerBId],
        )
      ).rows[0]!.id;
      restBId = (
        await client.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code, status)
           VALUES ($1, $2, 'Resto L10 B', $3, 'pro', 'active') RETURNING id`,
          [orgBId, `l10-rls-b-${randomUUID().slice(0, 6)}`, ownerBId],
        )
      ).rows[0]!.id;
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restBId]);
      await client.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'owner', 'active')`,
        [restBId, ownerBId, SYSTEM_ROLE_IDS.owner],
      );
      const custBId = (
        await client.query<{ id: string }>(
          `INSERT INTO customers (restaurant_id, name, email_normalized)
           VALUES ($1, 'Client B', 'client-b@ros-l10.test') RETURNING id`,
          [restBId],
        )
      ).rows[0]!.id;
      resBId = (
        await client.query<{ id: string }>(
          `INSERT INTO reservations (
             restaurant_id, public_reference, customer_id, party_size, service_name,
             service_start, service_end, duration_minutes, state, confirmation_mode, source
           )
           VALUES ($1, $2, $3, 4, 'Dîner', now() + interval '36 hours', now() + interval '37 hours 30 minutes', 90, 'confirmed', 'auto', 'public')
           RETURNING id`,
          [restBId, `ROS-B${randomUUID().slice(0, 7).toUpperCase().replace(/[^A-Z0-9]/g, "8")}`, custBId],
        )
      ).rows[0]!.id;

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
      for (const restId of [restAId, restBId]) {
        if (!restId) continue;
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
        await client.query(`DELETE FROM notification_attempts WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reminder_intents WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM notification_outbox WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
        await client.query("COMMIT");
      }
      for (const [orgId, uid] of [
        [orgAId, ownerAId],
        [orgBId, ownerBId],
      ] as const) {
        if (!orgId) continue;
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [uid]);
        await client.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
        await client.query("COMMIT");
      }
      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.tenant_id', '', true)`);
      await client.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [[ownerAId, ownerBId]]);
      await client.query("COMMIT");
    } finally {
      client.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  it("isole strictement les 3 tables L10 entre tenant A et tenant B sous ros_app FORCE RLS", async () => {
    const eventKeyA = `l10:rls:a:${randomUUID()}`;
    const eventKeyB = `l10:rls:b:${randomUUID()}`;

    const outboxAId = await withTenantTransaction(appPool, restAId, async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO notification_outbox (
           restaurant_id, event_key, event_type, entity_type, entity_id,
           channel, recipient_address, due_at, state, attempts, max_attempts, payload_redacted
         )
         VALUES ($1, $2, 'reservation_reminder', 'reservation', $3, 'email', 'client-a@ros-l10.test', now(), 'pending', 0, 3, '{}'::jsonb)
         RETURNING id`,
        [restAId, eventKeyA, resAId],
      );
      const obId = ins.rows[0]!.id;

      await client.query(
        `INSERT INTO reminder_intents (
           restaurant_id, reservation_id, outbox_id, reminder_kind, due_at, service_start, state, provider_channel, logical_key
         )
         VALUES ($1, $2, $3, 't_minus_24h', now() + interval '12 hours', now() + interval '36 hours', 'scheduled', 'email', $4)`,
        [restAId, resAId, obId, `reminder:reservation:${resAId}`],
      );

      await client.query(
        `INSERT INTO notification_attempts (
           restaurant_id, outbox_id, attempt_number, result_state, provider_name, provider_ref
         )
         VALUES ($1, $2, 1, 'failed_confirmed', 'local_email_simulator', 'sim-ref-a-1')`,
        [restAId, obId],
      );

      return obId;
    });

    await withTenantTransaction(appPool, restBId, async (client) => {
      await client.query(
        `INSERT INTO notification_outbox (
           restaurant_id, event_key, event_type, entity_type, entity_id,
           channel, recipient_address, due_at, state, attempts, max_attempts, payload_redacted
         )
         VALUES ($1, $2, 'reservation_confirmed', 'reservation', $3, 'email', 'client-b@ros-l10.test', now(), 'pending', 0, 3, '{}'::jsonb)`,
        [restBId, eventKeyB, resBId],
      );

      // Tenant B ne doit voir AUCUNE ligne de Tenant A
      const seenOutbox = await client.query(`SELECT id FROM notification_outbox WHERE id = $1`, [
        outboxAId,
      ]);
      expect(seenOutbox.rowCount).toBe(0);

      const seenReminders = await client.query(
        `SELECT id FROM reminder_intents WHERE reservation_id = $1`,
        [resAId],
      );
      expect(seenReminders.rowCount).toBe(0);

      const seenAttempts = await client.query(
        `SELECT id FROM notification_attempts WHERE outbox_id = $1`,
        [outboxAId],
      );
      expect(seenAttempts.rowCount).toBe(0);
    });

    // Sans app.tenant_id, zéro ligne visible sous ros_app
    const rawClient = await appPool.connect();
    try {
      await rawClient.query("BEGIN");
      await rawClient.query(`SELECT set_config('app.tenant_id', '', true)`);
      const countOutbox = await rawClient.query(`SELECT count(*)::int AS c FROM notification_outbox`);
      const countReminders = await rawClient.query(`SELECT count(*)::int AS c FROM reminder_intents`);
      const countAttempts = await rawClient.query(`SELECT count(*)::int AS c FROM notification_attempts`);
      expect(countOutbox.rows[0]!.c).toBe(0);
      expect(countReminders.rows[0]!.c).toBe(0);
      expect(countAttempts.rows[0]!.c).toBe(0);
      await rawClient.query("COMMIT");
    } finally {
      rawClient.release();
    }
  });

  it("applique UNIQUE(event_key), UNIQUE(reservation_id), UNIQUE(outbox_id, attempt_number) et attempt_number <= 3", async () => {
    const dupKey = `l10:uniq:${randomUUID()}`;
    const outboxId = await withTenantTransaction(appPool, restAId, async (client) => {
      const r = await client.query<{ id: string }>(
        `INSERT INTO notification_outbox (
           restaurant_id, event_key, event_type, entity_type, entity_id,
           channel, recipient_address, due_at, state, attempts, max_attempts
         )
         VALUES ($1, $2, 'reservation_confirmed', 'reservation', $3, 'email', 'client-a@ros-l10.test', now(), 'pending', 0, 3)
         RETURNING id`,
        [restAId, dupKey, resAId],
      );
      return r.rows[0]!.id;
    });

    // Duplicate event_key -> 23505
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(
          `INSERT INTO notification_outbox (
             restaurant_id, event_key, event_type, entity_type, entity_id,
             channel, recipient_address, due_at, state, attempts, max_attempts
           )
           VALUES ($1, $2, 'reservation_confirmed', 'reservation', $3, 'email', 'client-a@ros-l10.test', now(), 'pending', 0, 3)`,
          [restAId, dupKey, resAId],
        );
      }),
    ).rejects.toMatchObject({ code: "23505" });

    // Duplicate reminder_intents(reservation_id) -> 23505 (DEC-033)
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(
          `INSERT INTO reminder_intents (
             restaurant_id, reservation_id, outbox_id, reminder_kind, due_at, service_start, state, provider_channel, logical_key
           )
           VALUES ($1, $2, $3, 't_minus_2h', now() + interval '34 hours', now() + interval '36 hours', 'scheduled', 'email', $4)`,
          [restAId, resAId, outboxId, `reminder:dup:${randomUUID()}`],
        );
      }),
    ).rejects.toMatchObject({ code: "23505" });

    // attempt_number > 3 -> 23514 CHECK violation (DEC-055)
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(
          `INSERT INTO notification_attempts (
             restaurant_id, outbox_id, attempt_number, result_state, provider_name
           )
           VALUES ($1, $2, 4, 'failed_confirmed', 'local_email_simulator')`,
          [restAId, outboxId],
        );
      }),
    ).rejects.toMatchObject({ code: "23514" });

    // Duplicate (outbox_id, attempt_number) -> 23505
    await withTenantTransaction(appPool, restAId, async (client) => {
      await client.query(
        `INSERT INTO notification_attempts (
           restaurant_id, outbox_id, attempt_number, result_state, provider_name
         )
         VALUES ($1, $2, 1, 'delivered', 'local_email_simulator')`,
        [restAId, outboxId],
      );
    });
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(
          `INSERT INTO notification_attempts (
             restaurant_id, outbox_id, attempt_number, result_state, provider_name
           )
           VALUES ($1, $2, 1, 'delivered', 'local_email_simulator')`,
          [restAId, outboxId],
        );
      }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("interdit DELETE sur outbox/reminders et impose APPEND-ONLY (REVOKE UPDATE, DELETE) sur notification_attempts pour ros_app", async () => {
    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(`DELETE FROM notification_outbox WHERE restaurant_id = $1`, [restAId]);
      }),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(`DELETE FROM reminder_intents WHERE restaurant_id = $1`, [restAId]);
      }),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(
          `UPDATE notification_attempts SET result_state = 'delivered' WHERE restaurant_id = $1`,
          [restAId],
        );
      }),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      withTenantTransaction(appPool, restAId, async (client) => {
        await client.query(`DELETE FROM notification_attempts WHERE restaurant_id = $1`, [restAId]);
      }),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
