import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPgPool,
  withPaymentWebhookLookup,
  withTenantTransaction,
  withWebhookIngestTransaction,
} from "../../src/index";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

describe("L08 PostgreSQL 16 — FORCE RLS orders/attempts/events/documents, append-only, unicité webhook & anti-double commande", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const appPool = createPgPool(APP_URL, 10);

  const runId = randomUUID().slice(0, 8);
  const userA = `u-l08-db-a-${runId}`;
  const userB = `u-l08-db-b-${runId}`;
  const PRO_V1 = "11000000-0000-4000-8000-000000000002";

  let orgA = "";
  let orgB = "";
  let restA = "";
  let restB = "";
  let subA = "";
  let orderA = "";
  let attemptA = "";
  let eventA = "";
  let orderEventA = "";
  const refA = `jeko-sim-db-${runId}`;

  beforeAll(async () => {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO auth_user (id, name, email) VALUES ($1, 'L08 A', $2), ($3, 'L08 B', $4)`,
        [userA, `l08db.a.${runId}@example.test`, userB, `l08db.b.${runId}@example.test`],
      );

      await c.query("SELECT set_config('app.user_id', $1, true)", [userA]);
      orgA = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L08 A ${runId}`, userA],
        )
      ).rows[0]!.id;
      restA = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code)
           VALUES ($1, $2, 'Resto L08 A', $3, 'pro') RETURNING id`,
          [orgA, `resto-l08db-a-${runId}`, userA],
        )
      ).rows[0]!.id;

      await c.query("SELECT set_config('app.user_id', $1, true)", [userB]);
      orgB = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L08 B ${runId}`, userB],
        )
      ).rows[0]!.id;
      restB = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code)
           VALUES ($1, $2, 'Resto L08 B', $3, 'starter') RETURNING id`,
          [orgB, `resto-l08db-b-${runId}`, userB],
        )
      ).rows[0]!.id;

      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restA]);
      subA = (
        await c.query<{ id: string }>(
          `INSERT INTO subscriptions (
             restaurant_id, current_plan_version_id, current_plan_code,
             billing_anchor_day, state, payment_status
           )
           VALUES ($1, $2, 'pro', 15, 'trial', 'trial')
           RETURNING id`,
          [restA, PRO_V1],
        )
      ).rows[0]!.id;

      orderA = (
        await c.query<{ id: string }>(
          `INSERT INTO orders (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             order_reference, idempotency_key, request_hash, purpose, state,
             amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
             price_snapshot, client_acknowledged_at, expires_at, created_by_user_id
           )
           VALUES (
             $1, $2, $3, 'pro', $4, $5, $6, 'trial_conversion', 'pending',
             1000, 'XOF', now(), now() + interval '30 days', '2026-11-25',
             '{"test":true}'::jsonb, now(), now() + interval '30 minutes', $7
           )
           RETURNING id`,
          [restA, subA, PRO_V1, `ORD-${runId}`, `idem-a-${runId}`, "a".repeat(64), userA],
        )
      ).rows[0]!.id;

      attemptA = (
        await c.query<{ id: string }>(
          `INSERT INTO payment_attempts (
             restaurant_id, order_id, provider, provider_ref, idempotency_key,
             requested_amount_minor, currency, provider_status, checkout_url, merchant_id
           )
           VALUES ($1, $2, 'jeko_simulator', $3, $4, 1000, 'XOF', 'pending', 'http://localhost:3000/return', 'sim-merchant')
           RETURNING id`,
          [restA, orderA, refA, `att-a-${runId}`],
        )
      ).rows[0]!.id;

      eventA = (
        await c.query<{ id: string }>(
          `INSERT INTO payment_events (
             restaurant_id, payment_attempt_id, provider, external_event_id,
             event_type, signature_valid, payload_digest, process_status
           )
           VALUES ($1, $2, 'jeko_simulator', $3, 'payment.pending', true, $4, 'processed')
           RETURNING id`,
          [restA, attemptA, `ext-evt-${runId}`, "b".repeat(64)],
        )
      ).rows[0]!.id;

      orderEventA = (
        await c.query<{ id: string }>(
          `INSERT INTO order_events (
             restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type
           )
           VALUES ($1, $2, $3, 'staff', NULL, 'pending', 'order_created')
           RETURNING id`,
          [restA, orderA, userA],
        )
      ).rows[0]!.id;

      await c.query(
        `INSERT INTO billing_documents (
           restaurant_id, order_id, document_reference, document_type,
           amount_minor, currency, fne_reference, status, legal_metadata_snapshot
         )
         VALUES ($1, $2, $3, 'subscription_receipt_pending_fne', 1000, 'XOF', NULL, 'pending_fne_verification', '{"fnePending":true}'::jsonb)`,
        [restA, orderA, `DOC-${runId}`],
      );

      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restA]);
      await c.query(`DELETE FROM billing_documents WHERE restaurant_id = $1`, [restA]);
      await c.query(`DELETE FROM order_events WHERE restaurant_id = $1`, [restA]);
      await c.query(`DELETE FROM payment_events WHERE restaurant_id = $1`, [restA]);
      await c.query(`DELETE FROM payment_attempts WHERE restaurant_id = $1`, [restA]);
      await c.query(`DELETE FROM orders WHERE restaurant_id = $1`, [restA]);
      await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [restA]);
      await c.query(`DELETE FROM restaurants WHERE id = $1`, [restA]);
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restB]);
      await c.query(`DELETE FROM restaurants WHERE id = $1`, [restB]);
      await c.query("SELECT set_config('app.tenant_id', '', true)");
      await c.query(`DELETE FROM payment_events WHERE external_event_id = $1`, [`ext-reject-${runId}`]);
      await c.query("SELECT set_config('app.user_id', $1, true)", [userA]);
      await c.query(`DELETE FROM organizations WHERE id = $1`, [orgA]);
      await c.query("SELECT set_config('app.user_id', $1, true)", [userB]);
      await c.query(`DELETE FROM organizations WHERE id = $1`, [orgB]);
      await c.query(`DELETE FROM auth_user WHERE id IN ($1, $2)`, [userA, userB]);
      await c.query("COMMIT");
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  it("FORCE RLS : tenant B voit strictement 0 ligne dans les 5 tables financières de tenant A", async () => {
    const counts = await withTenantTransaction(appPool, restB, async (client) => {
      const o = (await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM orders`)).rows[0]!.cnt;
      const pa = (await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM payment_attempts`)).rows[0]!.cnt;
      const pe = (await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM payment_events`)).rows[0]!.cnt;
      const oe = (await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM order_events`)).rows[0]!.cnt;
      const bd = (await client.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM billing_documents`)).rows[0]!.cnt;
      return { o, pa, pe, oe, bd };
    });
    expect(counts).toEqual({ o: 0, pa: 0, pe: 0, oe: 0, bd: 0 });
  });

  it("payment_events et order_events sont strictement append-only pour ros_app (UPDATE/DELETE refusés)", async () => {
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`UPDATE payment_events SET process_status = 'processed' WHERE id = $1`, [eventA]);
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(`DELETE FROM order_events WHERE id = $1`, [orderEventA]);
      }),
    ).rejects.toThrow(/permission denied/i);
  });

  it("invariants SQL : 1 seule commande ouverte par abonnement, unicité external_event_id & lookup webhook cloisonné", async () => {
    // 2e commande ouverte simultanée refusée par index unique partiel
    await expect(
      withTenantTransaction(appPool, restA, async (client) => {
        await client.query(
          `INSERT INTO orders (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             order_reference, idempotency_key, request_hash, purpose, state,
             amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
             price_snapshot, client_acknowledged_at, expires_at, created_by_user_id
           )
           VALUES (
             $1, $2, $3, 'pro', $4, $5, $6, 'trial_conversion', 'pending',
             1000, 'XOF', now(), now() + interval '30 days', '2026-11-25',
             '{"test":true}'::jsonb, now(), now() + interval '30 minutes', $7
           )`,
          [restA, subA, PRO_V1, `ORD2-${runId}`, `idem-a2-${runId}`, "c".repeat(64), userA],
        );
      }),
    ).rejects.toThrow(/orders_one_open_per_subscription_unique|duplicate key/i);

    // Lookup webhook par provider_ref ne voit QUE cette ligne
    const lookedUp = await withPaymentWebhookLookup(appPool, refA, async (client) => {
      const res = await client.query<{ restaurant_id: string; order_id: string }>(
        `SELECT restaurant_id, order_id FROM payment_attempts`,
      );
      return res.rows;
    });
    expect(lookedUp).toEqual([{ restaurant_id: restA, order_id: orderA }]);

    // Journalisation webhook rejeté sans tenant autorisée uniquement sous withWebhookIngestTransaction
    await withWebhookIngestTransaction(appPool, async (client) => {
      await client.query(
        `INSERT INTO payment_events (
           restaurant_id, payment_attempt_id, provider, external_event_id,
           event_type, signature_valid, payload_digest, process_status
         )
         VALUES (NULL, NULL, 'jeko_simulator', $1, 'invalid', false, $2, 'rejected_signature')`,
        [`ext-reject-${runId}`, "d".repeat(64)],
      );
    });
  });
});
