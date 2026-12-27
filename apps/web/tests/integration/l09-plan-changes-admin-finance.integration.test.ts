import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as adminCloseResolutionPost } from "../../src/app/api/v1/admin/financial-resolutions/[resolutionId]/close/route";
import { POST as adminProposeResolutionPost } from "../../src/app/api/v1/admin/financial-resolutions/[resolutionId]/propose/route";
import {
  GET as adminListResolutionsGet,
  POST as adminOpenResolutionPost,
} from "../../src/app/api/v1/admin/financial-resolutions/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as jekoWebhookPost } from "../../src/app/api/v1/providers/jeko/webhook/route";
import { POST as activatePost } from "../../src/app/api/v1/restaurants/[restaurantId]/activate/route";
import { POST as ownerAckResolutionPost } from "../../src/app/api/v1/restaurants/[restaurantId]/financial-resolutions/[resolutionId]/acknowledge/route";
import { GET as ownerListResolutionsGet } from "../../src/app/api/v1/restaurants/[restaurantId]/financial-resolutions/route";
import { POST as createReservationPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { POST as reassignReservationPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/reassign/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { POST as cancelDowngradePost } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/downgrade-request/cancel/route";
import {
  GET as getDowngradeOverview,
  POST as scheduleDowngradePost,
} from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/downgrade-request/route";
import { POST as createRegularizationOrderPost } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/regularization-order/route";
import { POST as createRenewalOrderPost } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/renewal-order/route";
import { GET as getSubscription } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/route";
import { POST as createUpgradeOrderPost } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/upgrade-order/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { getJekoPaymentGateway } from "../../src/lib/payment-provider";
import { syncAndLoadRestaurantSubscriptionInTx } from "../../src/lib/subscription-engine";
import { SYSTEM_ROLE_IDS, createPgPool, withTenantTransaction } from "@ros/db";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

function extractCookies(response: Response): string {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function req(
  pathname: string,
  options: {
    method?: string;
    body?: unknown;
    rawBody?: string;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.99",
    origin: "http://localhost:3000",
    ...(options.headers ?? {}),
  });
  if (options.cookie) headers.set("cookie", options.cookie);
  const bodyStr =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;
  if (bodyStr !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Request(`http://localhost:3000${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(bodyStr !== undefined ? { body: bodyStr } : {}),
  });
}

async function signUp(email: string, name: string, password: string) {
  const r = await authPost(
    req("/api/auth/sign-up/email", { method: "POST", body: { email, password, name } }),
  );
  expect(r.status).toBe(200);
  const json = (await r.json()) as { user: { id: string } };
  return { id: json.user.id, email, cookie: extractCookies(r) };
}

function signWebhook(payload: Record<string, unknown>) {
  const sim = getJekoPaymentGateway();
  const rawBody = JSON.stringify(payload);
  const sig = sim.signRawBody(rawBody);
  return { rawBody, sig, ts: String(Math.floor(Date.now() / 1000)) };
}

describe("L09 Intégration PG16 — Upgrades (PLAN-011/012), Downgrades programmés (PLAN-013/014/006), Super Admin Finance (DEC-028/049/058/059) & Sécurité", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const appPool = createPgPool(APP_URL, 5);
  const runId = randomUUID().slice(0, 8);
  const password = "L09CommercialPassword#2026!";

  const createdUsers: string[] = [];
  const createdOrgs: string[] = [];
  const createdRests: string[] = [];
  const testPlanVersionIds: string[] = [];

  let ownerA!: { id: string; email: string; cookie: string };
  let ownerB!: { id: string; email: string; cookie: string };
  let managerA!: { id: string; email: string; cookie: string };
  let saasAdmin!: { id: string; email: string; cookie: string };
  let orgAId = "";
  let orgBId = "";

  async function setupActivatedRestaurant(
    cookie: string,
    orgId: string,
    name: string,
    slug: string,
  ): Promise<{ restaurantId: string; zone1Id: string; table1Id: string; serviceId: string }> {
    const rRes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie,
        body: { name, slug },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    expect(rRes.status).toBe(201);
    const rJson = (await rRes.json()) as { data: { id: string } };
    const restaurantId = rJson.data.id;
    createdRests.push(restaurantId);

    const schRes = await putSchedules(
      req(`/api/v1/restaurants/${restaurantId}/schedules`, {
        method: "PUT",
        cookie,
        body: {
          services: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
            weekday,
            serviceName: "Dîner",
            localStart: "18:00",
            localEnd: "23:00",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          })),
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(schRes.status).toBe(200);
    const schJson = (await schRes.json()) as { data: { services: Array<{ id: string }> } };
    const serviceId = schJson.data.services[0]!.id;

    const z1Res = await createZonePost(
      req(`/api/v1/restaurants/${restaurantId}/zones`, {
        method: "POST",
        cookie,
        body: { name: "Salle principale", isActive: true, sortOrder: 1 },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(z1Res.status).toBe(201);
    const z1Json = (await z1Res.json()) as { data: { id: string } };
    const zone1Id = z1Json.data.id;

    const t1Res = await createTablePost(
      req(`/api/v1/restaurants/${restaurantId}/tables`, {
        method: "POST",
        cookie,
        body: {
          zoneId: zone1Id,
          label: "T1",
          minCapacity: 1,
          maxCapacity: 4,
          isActive: true,
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(t1Res.status).toBe(201);
    const t1Json = (await t1Res.json()) as { data: { id: string } };
    const table1Id = t1Json.data.id;

    const actRes = await activatePost(
      req(`/api/v1/restaurants/${restaurantId}/activate`, { method: "POST", cookie, body: {} }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(actRes.status).toBe(200);

    return { restaurantId, zone1Id, table1Id, serviceId };
  }

  async function seedApprovedTestPrices() {
    const client = await migratorPool.connect();
    try {
      const specs: Array<[string, string, number]> = [
        ["10000000-0000-4000-8000-000000000001", "starter", 15000],
        ["10000000-0000-4000-8000-000000000002", "pro", 35000],
        ["10000000-0000-4000-8000-000000000003", "premium", 65000],
      ];
      for (const [planId, code, amount] of specs) {
        const id = randomUUID();
        testPlanVersionIds.push(id);
        await client.query(
          `INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
           SELECT $1, $2, $3, 99, entitlements, $4, 'XOF', true
           FROM plan_versions WHERE plan_code = $3 AND version = 1`,
          [id, planId, code, amount],
        );
      }
    } finally {
      client.release();
    }
  }

  async function removeApprovedTestPrices() {
    if (testPlanVersionIds.length === 0) return;
    const client = await migratorPool.connect();
    try {
      // Restaure les références vers v1 avant suppression des v99 de test
      await client.query(
        `UPDATE orders SET plan_version_id = CASE plan_code
           WHEN 'starter' THEN '11000000-0000-4000-8000-000000000001'::uuid
           WHEN 'pro' THEN '11000000-0000-4000-8000-000000000002'::uuid
           ELSE '11000000-0000-4000-8000-000000000003'::uuid END
         WHERE plan_version_id = ANY($1::uuid[])`,
        [testPlanVersionIds],
      );
      await client.query(
        `UPDATE subscription_cycles SET plan_version_id = CASE plan_code
           WHEN 'starter' THEN '11000000-0000-4000-8000-000000000001'::uuid
           WHEN 'pro' THEN '11000000-0000-4000-8000-000000000002'::uuid
           ELSE '11000000-0000-4000-8000-000000000003'::uuid END
         WHERE plan_version_id = ANY($1::uuid[])`,
        [testPlanVersionIds],
      );
      await client.query(
        `UPDATE subscriptions
         SET current_plan_version_id = CASE current_plan_code
               WHEN 'starter' THEN '11000000-0000-4000-8000-000000000001'::uuid
               WHEN 'pro' THEN '11000000-0000-4000-8000-000000000002'::uuid
               ELSE '11000000-0000-4000-8000-000000000003'::uuid END,
             scheduled_plan_version_id = CASE scheduled_plan_code
               WHEN 'starter' THEN '11000000-0000-4000-8000-000000000001'::uuid
               WHEN 'pro' THEN '11000000-0000-4000-8000-000000000002'::uuid
               WHEN 'premium' THEN '11000000-0000-4000-8000-000000000003'::uuid
               ELSE NULL END
         WHERE current_plan_version_id = ANY($1::uuid[])
            OR scheduled_plan_version_id = ANY($1::uuid[])`,
        [testPlanVersionIds],
      );
      await client.query(
        `UPDATE plan_change_requests SET target_plan_version_id = CASE target_plan_code
           WHEN 'starter' THEN '11000000-0000-4000-8000-000000000001'::uuid
           WHEN 'pro' THEN '11000000-0000-4000-8000-000000000002'::uuid
           ELSE '11000000-0000-4000-8000-000000000003'::uuid END
         WHERE target_plan_version_id = ANY($1::uuid[])`,
        [testPlanVersionIds],
      );
      await client.query(`DELETE FROM plan_versions WHERE id = ANY($1::uuid[])`, [
        testPlanVersionIds,
      ]);
      testPlanVersionIds.length = 0;
    } finally {
      client.release();
    }
  }

  beforeAll(async () => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.APP_ENV = "test";
    process.env.PAYMENT_PROVIDER_MODE = "jeko_simulator";
    getJekoPaymentGateway().reset();

    ownerA = await signUp(`l09-owner-a-${runId}@ros.test`, "Owner A L09", password);
    ownerB = await signUp(`l09-owner-b-${runId}@ros.test`, "Owner B L09", password);
    managerA = await signUp(`l09-mgr-a-${runId}@ros.test`, "Manager A L09", password);
    saasAdmin = await signUp(`l09-admin-${runId}@ros.test`, "Super Admin L09", password);
    createdUsers.push(ownerA.id, ownerB.id, managerA.id, saasAdmin.id);

    const client = await migratorPool.connect();
    try {
      await client.query(
        `INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active') ON CONFLICT (user_id) DO NOTHING`,
        [saasAdmin.id],
      );
    } finally {
      client.release();
    }

    const orgARes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: `Org L09 A ${runId}` },
      }),
    );
    expect(orgARes.status).toBe(201);
    orgAId = ((await orgARes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push(orgAId);

    const orgBRes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie: ownerB.cookie,
        body: { name: `Org L09 B ${runId}` },
      }),
    );
    expect(orgBRes.status).toBe(201);
    orgBId = ((await orgBRes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push(orgBId);
  });

  afterAll(async () => {
    process.env.APP_ENV = "test";
    process.env.PAYMENT_PROVIDER_MODE = "jeko_simulator";

    const client = await migratorPool.connect();
    try {
      for (const restId of createdRests) {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
        await client.query(`DELETE FROM billing_documents WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM order_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM payment_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM payment_attempts WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM orders WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM financial_resolution_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM financial_resolutions WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM plan_change_requests WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`UPDATE subscriptions SET current_cycle_id = NULL, next_prepaid_cycle_id = NULL WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
        await client.query("COMMIT");
      }
      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.tenant_id', '', true)`);
      for (const [orgId, uid] of [
        [orgAId, ownerA.id],
        [orgBId, ownerB.id],
      ] as const) {
        if (!orgId) continue;
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [uid]);
        await client.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
      }
      await client.query(`DELETE FROM saas_admins WHERE user_id = $1`, [saasAdmin.id]);
      await client.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUsers]);
      await client.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUsers]);
      await client.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUsers]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    await removeApprovedTestPrices();
    await appPool.end();
    await migratorPool.end();
  });

  it("DEC-076 + confinement simulateur (503 hors local/test) + PLAN-011 : upgrade Starter -> Pro -> Premium immédiat sans prorata après webhook vérifié", async () => {
    const { restaurantId } = await setupActivatedRestaurant(
      ownerA.cookie,
      orgAId,
      `Resto Upgrade ${runId}`,
      `resto-up-${runId}`,
    );

    // 1. Place le restaurant en Starter actif payé
    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restaurantId]);
      await client.query(
        `UPDATE subscriptions
         SET state = 'active', payment_status = 'paid',
             current_plan_code = 'starter',
             current_plan_version_id = '11000000-0000-4000-8000-000000000001'
         WHERE restaurant_id = $1`,
        [restaurantId],
      );
      await client.query(
        `UPDATE restaurants SET current_plan_code = 'starter' WHERE id = $1`,
        [restaurantId],
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }

    // 2. DEC-076 : si la dernière version du plan cible n'est pas approuvée -> 422 BUSINESS_RULE
    const unapprovedProVerId = randomUUID();
    const unapprovedClient = await migratorPool.connect();
    try {
      await unapprovedClient.query(
        `INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
         SELECT $1, '10000000-0000-4000-8000-000000000002'::uuid, 'pro', 98, entitlements, NULL, 'XOF', false
         FROM plan_versions WHERE plan_code = 'pro' AND version = 1`,
        [unapprovedProVerId],
      );
      testPlanVersionIds.push(unapprovedProVerId);
    } finally {
      unapprovedClient.release();
    }

    const unapprovedRes = await createUpgradeOrderPost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/upgrade-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `up-dec076-${runId}` },
        body: { targetPlanCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(unapprovedRes.status).toBe(422);

    // 3. Confinement simulateur : APP_ENV=production -> 503 fail-closed
    const prevEnv = process.env.APP_ENV;
    process.env.APP_ENV = "production";
    try {
      const blockedProd = await createUpgradeOrderPost(
        req(`/api/v1/restaurants/${restaurantId}/subscription/upgrade-order`, {
          method: "POST",
          cookie: ownerA.cookie,
          headers: { "idempotency-key": `up-prod-${runId}` },
          body: { targetPlanCode: "pro", clientAcknowledged: true },
        }),
        { params: Promise.resolve({ restaurantId }) },
      );
      expect(blockedProd.status).toBe(503);
    } finally {
      process.env.APP_ENV = prevEnv;
    }

    // 4. Active les tarifs synthétiques de test uniquement pour vérifier PLAN-011
    await seedApprovedTestPrices();

    // Starter -> Pro : création commande pending (plan encore starter avant webhook !)
    const upRes = await createUpgradeOrderPost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/upgrade-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `up-pro-${runId}` },
        body: { targetPlanCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(upRes.status).toBe(201);
    const upJson = (await upRes.json()) as {
      data: {
        order: { id: string; orderReference: string; purpose: string; state: string; amountMinor: number };
        attempt: { providerRef: string; merchantId: string };
      };
    };
    expect(upJson.data.order.purpose).toBe("upgrade");
    expect(upJson.data.order.state).toBe("pending");
    expect(upJson.data.order.amountMinor).toBe(35000);

    // Avant webhook, la formule reste strictement starter (PAY-004)
    const beforeSub = await getSubscription(
      req(`/api/v1/restaurants/${restaurantId}/subscription`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId }) },
    );
    const beforeJson = (await beforeSub.json()) as {
      data: { effectiveAccess: { effectivePlanCode: string } };
    };
    expect(beforeJson.data.effectiveAccess.effectivePlanCode).toBe("starter");

    // Webhook HMAC signé -> activation immédiate Pro sans prorata + billing document pending_fne_verification
    const whPayload = {
      eventId: `evt-up-pro-${runId}`,
      eventType: "payment.succeeded",
      providerRef: upJson.data.attempt.providerRef,
      orderReference: upJson.data.order.orderReference,
      merchantId: upJson.data.attempt.merchantId,
      amountMinor: 35000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 35000,
    };
    const signed = signWebhook(whPayload);
    const whRes = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        rawBody: signed.rawBody,
        headers: { "x-jeko-signature": signed.sig, "x-jeko-timestamp": signed.ts },
      }),
    );
    expect(whRes.status).toBe(200);
    const whJson = (await whRes.json()) as { data: { status: string; orderState: string; billingDocumentId: string } };
    expect(whJson.data.status).toBe("processed");
    expect(whJson.data.orderState).toBe("verified_paid");
    expect(whJson.data.billingDocumentId).toBeTruthy();

    // Replay webhook -> duplicate_ignored
    const replayRes = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        rawBody: signed.rawBody,
        headers: { "x-jeko-signature": signed.sig, "x-jeko-timestamp": signed.ts },
      }),
    );
    expect(replayRes.status).toBe(200);
    expect(((await replayRes.json()) as { data: { status: string } }).data.status).toBe(
      "duplicate_ignored",
    );

    // Après webhook : formule immédiatement PRO !
    const afterSub = await getSubscription(
      req(`/api/v1/restaurants/${restaurantId}/subscription`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId }) },
    );
    const afterJson = (await afterSub.json()) as {
      data: { effectiveAccess: { effectivePlanCode: string }; subscription: { state: string } };
    };
    expect(afterJson.data.effectiveAccess.effectivePlanCode).toBe("pro");
    expect(afterJson.data.subscription.state).toBe("active");

    // 5. PLAN-012 / DEC-049 : prépaiement d'un cycle futur -> upgrade & downgrade bloqués 409 CONFLICT
    const renRes = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `prepay-pro-${runId}` },
        body: { clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(renRes.status).toBe(201);
    const renJson = (await renRes.json()) as {
      data: { order: { orderReference: string }; attempt: { providerRef: string; merchantId: string } };
    };
    const signedPrepay = signWebhook({
      eventId: `evt-prepay-${runId}`,
      eventType: "payment.succeeded",
      providerRef: renJson.data.attempt.providerRef,
      orderReference: renJson.data.order.orderReference,
      merchantId: renJson.data.attempt.merchantId,
      amountMinor: 35000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 35000,
    });
    const prepayWh = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        rawBody: signedPrepay.rawBody,
        headers: { "x-jeko-signature": signedPrepay.sig, "x-jeko-timestamp": signedPrepay.ts },
      }),
    );
    expect(prepayWh.status).toBe(200);

    // Upgrade Pro -> Premium bloqué 409 CONFLICT (PLAN-012)
    const blockedUp = await createUpgradeOrderPost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/upgrade-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `up-blocked-prepay-${runId}` },
        body: { targetPlanCode: "premium", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(blockedUp.status).toBe(409);

    // Super Admin ouvre un dossier prepaid_plan_change_conflict -> propose -> owner ack -> close
    const openRes = await adminOpenResolutionPost(
      req("/api/v1/admin/financial-resolutions", {
        method: "POST",
        cookie: saasAdmin.cookie,
        body: {
          restaurantId,
          caseType: "prepaid_plan_change_conflict",
          justification: "Conflit upgrade Pro->Premium avec cycle futur prépayé (PLAN-012).",
          relatedCycles: ["2026-12-01"],
        },
      }),
    );
    expect(openRes.status).toBe(201);
    const resolutionId = ((await openRes.json()) as { data: { resolution: { id: string } } }).data
      .resolution.id;

    // Clôture resolved refusée sans accord propriétaire (DEC-059)
    const prematureClose = await adminCloseResolutionPost(
      req(`/api/v1/admin/financial-resolutions/${resolutionId}/close`, {
        method: "POST",
        cookie: saasAdmin.cookie,
        body: { outcome: "closed_resolved", reason: "Tentative sans accord client." },
      }),
      { params: Promise.resolve({ resolutionId }) },
    );
    expect(prematureClose.status).toBe(422);

    // Proposition admin
    const propRes = await adminProposeResolutionPost(
      req(`/api/v1/admin/financial-resolutions/${resolutionId}/propose`, {
        method: "POST",
        cookie: saasAdmin.cookie,
        body: {
          actionKind: "defer_change_after_prepaid",
          targetPlanCode: "premium",
          summary: "Maintien du cycle prépayé sans remboursement puis passage Premium à l'échéance.",
          noRetroactiveBillingConfirmed: true,
          noAutoRefundOrProrataConfirmed: true,
        },
      }),
      { params: Promise.resolve({ resolutionId }) },
    );
    expect(propRes.status).toBe(200);

    // Accord propriétaire
    const ackRes = await ownerAckResolutionPost(
      req(`/api/v1/restaurants/${restaurantId}/financial-resolutions/${resolutionId}/acknowledge`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId, resolutionId }) },
    );
    expect(ackRes.status).toBe(200);

    // Clôture resolved autorisée après accord (actionKind = defer_change_after_prepaid)
    const closeRes = await adminCloseResolutionPost(
      req(`/api/v1/admin/financial-resolutions/${resolutionId}/close`, {
        method: "POST",
        cookie: saasAdmin.cookie,
        body: { outcome: "closed_resolved", reason: "Accord propriétaire vérifié (DEC-059)." },
      }),
      { params: Promise.resolve({ resolutionId }) },
    );
    expect(closeRes.status).toBe(200);
    expect(
      ((await closeRes.json()) as { data: { resolution: { status: string } } }).data.resolution
        .status,
    ).toBe("closed_resolved");
  });

  it("PLAN-013, PLAN-014 & PLAN-006 (DEC-029/035/036/052/053) : pré-validation réservations futures, départ membre sans auto-remplacement & descente impayée en grâce", async () => {
    const { restaurantId, zone1Id, table1Id } = await setupActivatedRestaurant(
      ownerA.cookie,
      orgAId,
      `Resto Downgrade ${runId}`,
      `resto-down-${runId}`,
    );

    // Ajoute une 2e zone (Terrasse) + table T2 + passe l'abonnement en PRO actif avec cycle se terminant dans 5 jours
    const z2Res = await createZonePost(
      req(`/api/v1/restaurants/${restaurantId}/zones`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Terrasse", isActive: true, sortOrder: 2 },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(z2Res.status).toBe(201);
    const zone2Id = ((await z2Res.json()) as { data: { id: string } }).data.id;

    const t2Res = await createTablePost(
      req(`/api/v1/restaurants/${restaurantId}/tables`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          zoneId: zone2Id,
          label: "T2",
          minCapacity: 1,
          maxCapacity: 4,
          isActive: true,
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(t2Res.status).toBe(201);
    const table2Id = ((await t2Res.json()) as { data: { id: string } }).data.id;

    const cycleStartsAt = new Date(Date.now() - 25 * 24 * 60 * 60 * 1000);
    const cycleEndsAt = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);

    // Ajoute Manager A dans l'établissement + met en Pro actif avec cycle défini
    let ownerMembershipId = "";
    let managerMembershipId = "";
    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restaurantId]);

      const ownMRes = await client.query<{ id: string }>(
        `SELECT id FROM memberships WHERE restaurant_id = $1 AND user_id = $2`,
        [restaurantId, ownerA.id],
      );
      ownerMembershipId = ownMRes.rows[0]!.id;

      const mgrMRes = await client.query<{ id: string }>(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'manager', 'active') RETURNING id`,
        [restaurantId, managerA.id, SYSTEM_ROLE_IDS.manager],
      );
      managerMembershipId = mgrMRes.rows[0]!.id;

      const subRes = await client.query<{ id: string }>(
        `SELECT id FROM subscriptions WHERE restaurant_id = $1`,
        [restaurantId],
      );
      const subId = subRes.rows[0]!.id;

      const cycRes = await client.query<{ id: string }>(
        `INSERT INTO subscription_cycles (
           restaurant_id, subscription_id, plan_version_id, plan_code,
           cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
         )
         VALUES ($1, $2, '11000000-0000-4000-8000-000000000002', 'pro',
                 $3, $4::timestamptz, $5::timestamptz, 'paid', now(), false)
         RETURNING id`,
        [
          restaurantId,
          subId,
          cycleStartsAt.toISOString().slice(0, 10),
          cycleStartsAt.toISOString(),
          cycleEndsAt.toISOString(),
        ],
      );

      await client.query(
        `UPDATE subscriptions
         SET state = 'active', payment_status = 'paid',
             current_plan_code = 'pro',
             current_plan_version_id = '11000000-0000-4000-8000-000000000002',
             current_cycle_id = $2
         WHERE restaurant_id = $1`,
        [restaurantId, cycRes.rows[0]!.id],
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }

    // Crée une réservation future (+7 jours, donc APRÈS cycleEndsAt) sur table T2 (zone Terrasse)
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const futureDateStr = futureDate.toISOString().slice(0, 10);
    const resCreate = await createReservationPost(
      req(`/api/v1/restaurants/${restaurantId}/reservations`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `res-plan013-${runId}` },
        body: {
          name: "Client Plan013",
          phone: "+2250701020304",
          partySize: 2,
          startsAt: `${futureDateStr}T19:30:00.000Z`,
          preferredZoneId: zone2Id,
          preferredTableId: table2Id,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(resCreate.status).toBe(201);
    const resCreatedJson = (await resCreate.json()) as {
      data: { reservation: { id: string; version: number } };
    };
    const futureResId = resCreatedJson.data.reservation.id;

    // RBAC : Manager (sans billing:change) reçoit 403 sur downgrade-request
    const mgrForbidden = await getDowngradeOverview(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`, {
        cookie: managerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(mgrForbidden.status).toBe(403);

    // Isolation cross-tenant : Owner B reçoit 404
    const crossTenant = await getDowngradeOverview(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`, {
        cookie: ownerB.cookie,
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(crossTenant.status).toBe(404);

    // Vérifie aussi que le propriétaire principal est OBLIGATOIREMENT conservé (DEC-029 -> 422 si omis)
    const missingOwnerDown = await scheduleDowngradePost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `down-no-owner-${runId}` },
        body: {
          targetPlanCode: "starter",
          retainMemberIds: [managerMembershipId],
          retainZoneIds: [zone1Id],
          clientAcknowledged: true,
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(missingOwnerDown.status).toBe(422);

    // PLAN-013 : descente Pro -> Starter en conservant Salle (désactivant Terrasse) BLOQUÉE 422 !
    const blockedDown = await scheduleDowngradePost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `down-plan013-blocked-${runId}` },
        body: {
          targetPlanCode: "starter",
          retainMemberIds: [ownerMembershipId],
          retainZoneIds: [zone1Id],
          clientAcknowledged: true,
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(blockedDown.status).toBe(422);

    // Réaffectation atomique de la réservation future vers table T1 (Salle principale)
    const reassignRes = await reassignReservationPost(
      req(`/api/v1/restaurants/${restaurantId}/reservations/${futureResId}/reassign`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          expectedVersion: resCreatedJson.data.reservation.version,
          destinationZoneId: zone1Id,
          tableId: table1Id,
        },
      }),
      { params: Promise.resolve({ restaurantId, reservationId: futureResId }) },
    );
    expect(reassignRes.status).toBe(200);

    // Maintenant la descente Pro -> Starter passe (201) + rejeu idempotent (200)
    const idemKey = `down-plan013-ok-${runId}`;
    const okDown = await scheduleDowngradePost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": idemKey },
        body: {
          targetPlanCode: "starter",
          retainMemberIds: [ownerMembershipId],
          retainZoneIds: [zone1Id],
          clientAcknowledged: true,
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(okDown.status).toBe(201);

    const replayDown = await scheduleDowngradePost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": idemKey },
        body: {
          targetPlanCode: "starter",
          retainMemberIds: [ownerMembershipId],
          retainZoneIds: [zone1Id],
          clientAcknowledged: true,
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(replayDown.status).toBe(200);
    expect(((await replayDown.json()) as { data: { idempotentReplay: boolean } }).data.idempotentReplay).toBe(true);

    // Test annulation puis re-programmation avant échéance
    const cancelRes = await cancelDowngradePost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request/cancel`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { reason: "Vérification annulation L09" },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(cancelRes.status).toBe(200);

    const reschedule = await scheduleDowngradePost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `down-final-${runId}` },
        body: {
          targetPlanCode: "starter",
          retainMemberIds: [ownerMembershipId],
          retainZoneIds: [zone1Id],
          clientAcknowledged: true,
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(reschedule.status).toBe(201);

    // PLAN-006 / DEC-052 : saut d'horloge 2h après échéance IMPAYÉE -> grâce 72h + descente Starter appliquée immédiatement !
    const afterExpiryUtc = new Date(cycleEndsAt.getTime() + 2 * 60 * 60 * 1000);
    const synced = await withTenantTransaction(appPool, restaurantId, async (tx) => {
      return syncAndLoadRestaurantSubscriptionInTx(tx, restaurantId, {
        nowUtc: afterExpiryUtc,
        lockRestaurant: true,
      });
    });

    expect(synced?.subscription?.state).toBe("grace");
    expect(synced?.effectivePlanCode).toBe("starter");
    expect(synced?.access.entitlements.floorPlan2D).toBe(false);
    expect(synced?.access.entitlements.publicWidget).toBe(false);
    expect(synced?.access.entitlements.maxActiveZones).toBe(1);

    // Vérifie que Manager A est SUSPENDU (jamais supprimé), Terrasse DÉSACTIVÉE (jamais supprimée),
    // et la réservation future intégralement CONSERVÉE !
    await withTenantTransaction(appPool, restaurantId, async (tx) => {
      const mRes = await tx.query<{ status: string }>(
        `SELECT status FROM memberships WHERE restaurant_id = $1 AND id = $2`,
        [restaurantId, managerMembershipId],
      );
      expect(mRes.rows[0]?.status).toBe("suspended");

      const zRes = await tx.query<{ is_active: boolean }>(
        `SELECT is_active FROM zones WHERE restaurant_id = $1 AND id = $2`,
        [restaurantId, zone2Id],
      );
      expect(zRes.rows[0]?.is_active).toBe(false);

      const rRes = await tx.query<{ id: string; state: string }>(
        `SELECT id, state FROM reservations WHERE restaurant_id = $1 AND id = $2`,
        [restaurantId, futureResId],
      );
      expect(rRes.rows[0]?.id).toBe(futureResId);
      expect(rRes.rows[0]?.state).not.toBe("canceled");

      // L'historique reservation_events est intégralement préservé après la descente
      const evRes = await tx.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM reservation_events WHERE restaurant_id = $1 AND reservation_id = $2`,
        [restaurantId, futureResId],
      );
      expect(Number(evRes.rows[0]?.cnt ?? 0)).toBeGreaterThanOrEqual(2);
    });

    // PLAN-014 / DEC-053 : vérifie le cas départ d'un membre retenu avant échéance SANS auto-remplacement
    const { restaurantId: premRestId } = await setupActivatedRestaurant(
      ownerA.cookie,
      orgAId,
      `Resto Plan014 ${runId}`,
      `resto-p14-${runId}`,
    );
    const extraUsers = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        signUp(`l09-p14-u${n}-${runId}@ros.test`, `Staff ${n}`, password),
      ),
    );
    createdUsers.push(...extraUsers.map((u) => u.id));

    const premCycleEnd = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    let premOwnerMId = "";
    const extraMIds: string[] = [];
    const c2 = await migratorPool.connect();
    try {
      await c2.query("BEGIN");
      await c2.query(`SELECT set_config('app.tenant_id', $1, true)`, [premRestId]);
      premOwnerMId = (
        await c2.query<{ id: string }>(
          `SELECT id FROM memberships WHERE restaurant_id = $1 AND user_id = $2`,
          [premRestId, ownerA.id],
        )
      ).rows[0]!.id;

      for (const u of extraUsers) {
        const m = await c2.query<{ id: string }>(
          `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
           VALUES ($1, $2, $3, 'manager', 'active') RETURNING id`,
          [premRestId, u.id, SYSTEM_ROLE_IDS.manager],
        );
        extraMIds.push(m.rows[0]!.id);
      }

      const subId = (
        await c2.query<{ id: string }>(`SELECT id FROM subscriptions WHERE restaurant_id = $1`, [
          premRestId,
        ])
      ).rows[0]!.id;
      const cycId = (
        await c2.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
           )
           VALUES ($1, $2, '11000000-0000-4000-8000-000000000003', 'premium',
                   $3, now() - interval '27 days', $4::timestamptz, 'paid', now(), false)
           RETURNING id`,
          [premRestId, subId, new Date().toISOString().slice(0, 10), premCycleEnd.toISOString()],
        )
      ).rows[0]!.id;
      await c2.query(
        `UPDATE subscriptions
         SET state = 'active', payment_status = 'paid',
             current_plan_code = 'premium',
             current_plan_version_id = '11000000-0000-4000-8000-000000000003',
             current_cycle_id = $2
         WHERE restaurant_id = $1`,
        [premRestId, cycId],
      );
      await c2.query("COMMIT");
    } finally {
      c2.release();
    }

    // Programme Premium -> Pro (5 sièges max) en retenant [Owner, u1, u2, u3, u4] (u5 non retenu)
    const schedP14 = await scheduleDowngradePost(
      req(`/api/v1/restaurants/${premRestId}/subscription/downgrade-request`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `p14-sched-${runId}` },
        body: {
          targetPlanCode: "pro",
          retainMemberIds: [premOwnerMId, extraMIds[0]!, extraMIds[1]!, extraMIds[2]!, extraMIds[3]!],
          retainZoneIds: [],
          clientAcknowledged: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: premRestId }) },
    );
    expect(schedP14.status).toBe(201);

    // u4 quitte l'établissement AVANT l'échéance !
    await withTenantTransaction(appPool, premRestId, async (tx) => {
      await tx.query(
        `UPDATE memberships SET status = 'suspended' WHERE restaurant_id = $1 AND id = $2`,
        [premRestId, extraMIds[3]!],
      );
    });

    // Passage de l'échéance -> u4 ignoré SANS auto-remplacer par u5 (u5 est suspendu -> 4 actifs au total)
    await withTenantTransaction(appPool, premRestId, async (tx) => {
      await syncAndLoadRestaurantSubscriptionInTx(tx, premRestId, {
        nowUtc: new Date(premCycleEnd.getTime() + 60 * 60 * 1000),
        lockRestaurant: true,
      });
      const activeRes = await tx.query<{ id: string; status: string }>(
        `SELECT id, status FROM memberships WHERE restaurant_id = $1`,
        [premRestId],
      );
      const activeIds = activeRes.rows.filter((r) => r.status === "active").map((r) => r.id);
      expect(activeIds).toHaveLength(4);
      expect(activeIds).not.toContain(extraMIds[4]!); // u5 N'A JAMAIS remplacé u4 !
      expect(activeRes.rows.find((r) => r.id === extraMIds[4]!)?.status).toBe("suspended");
    });
  });

  it("DEC-028/058/059 : Super Admin Finance interdit aux non-admins (403), zéro faux-payé admin, reprise via webhook vérifié clôture automatiquement le dossier", async () => {
    // 1. Non-admin -> 403 strict sur les routes admin
    const nonAdminGet = await adminListResolutionsGet(
      req("/api/v1/admin/financial-resolutions", { cookie: ownerA.cookie }),
    );
    expect(nonAdminGet.status).toBe(403);

    const { restaurantId } = await setupActivatedRestaurant(
      ownerB.cookie,
      orgBId,
      `Resto MultiCycle ${runId}`,
      `resto-mc-${runId}`,
    );

    // Met le restaurant B en restricted multi-cycle
    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restaurantId]);
      await client.query(
        `UPDATE subscriptions
         SET state = 'restricted', payment_status = 'unpaid', current_plan_code = 'pro'
         WHERE restaurant_id = $1`,
        [restaurantId],
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }

    // 2. Super Admin ouvre un dossier multi_cycle_unpaid -> propose allow_fresh_restart_order
    const openRes = await adminOpenResolutionPost(
      req("/api/v1/admin/financial-resolutions", {
        method: "POST",
        cookie: saasAdmin.cookie,
        body: {
          restaurantId,
          caseType: "multi_cycle_unpaid",
          justification: "2 cycles mensuels impayés : aucune dette rétroactive (DEC-028).",
          relatedCycles: ["2026-06-01", "2026-07-01"],
        },
      }),
    );
    expect(openRes.status).toBe(201);
    const resolutionId = ((await openRes.json()) as { data: { resolution: { id: string } } }).data
      .resolution.id;

    const propRes = await adminProposeResolutionPost(
      req(`/api/v1/admin/financial-resolutions/${resolutionId}/propose`, {
        method: "POST",
        cookie: saasAdmin.cookie,
        body: {
          actionKind: "allow_fresh_restart_order",
          targetPlanCode: "pro",
          summary: "Reprise sur un nouveau cycle mensuel Pro après paiement vérifié par webhook.",
          noRetroactiveBillingConfirmed: true,
          noAutoRefundOrProrataConfirmed: true,
        },
      }),
      { params: Promise.resolve({ resolutionId }) },
    );
    expect(propRes.status).toBe(200);

    // Owner B voit son dossier (Owner A voit 404 cross-tenant)
    const listB = await ownerListResolutionsGet(
      req(`/api/v1/restaurants/${restaurantId}/financial-resolutions`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(listB.status).toBe(200);

    // Owner B donne son accord explicite (DEC-059)
    const ackB = await ownerAckResolutionPost(
      req(`/api/v1/restaurants/${restaurantId}/financial-resolutions/${resolutionId}/acknowledge`, {
        method: "POST",
        cookie: ownerB.cookie,
        body: { clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId, resolutionId }) },
    );
    expect(ackB.status).toBe(200);

    // GARDE-FOU CRITIQUE : l'admin NE PEUT PAS clôturer `closed_resolved` un dossier allow_fresh_restart_order
    // tant qu'aucun paiement n'a été vérifié par webhook !
    const fakeClose = await adminCloseResolutionPost(
      req(`/api/v1/admin/financial-resolutions/${resolutionId}/close`, {
        method: "POST",
        cookie: saasAdmin.cookie,
        body: { outcome: "closed_resolved", reason: "Tentative sans paiement vérifié" },
      }),
      { params: Promise.resolve({ resolutionId }) },
    );
    expect(fakeClose.status).toBe(422);

    // Owner B initie la commande admin_regularization -> webhook signé active le nouveau cycle + clôt le dossier !
    const regOrderRes = await createRegularizationOrderPost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/regularization-order`, {
        method: "POST",
        cookie: ownerB.cookie,
        headers: { "idempotency-key": `reg-order-${runId}` },
        body: { financialResolutionId: resolutionId, clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(regOrderRes.status).toBe(201);
    const regJson = (await regOrderRes.json()) as {
      data: {
        order: { orderReference: string; purpose: string };
        attempt: { providerRef: string; merchantId: string };
      };
    };
    expect(regJson.data.order.purpose).toBe("admin_regularization");

    const signedReg = signWebhook({
      eventId: `evt-reg-${runId}`,
      eventType: "payment.succeeded",
      providerRef: regJson.data.attempt.providerRef,
      orderReference: regJson.data.order.orderReference,
      merchantId: regJson.data.attempt.merchantId,
      amountMinor: 35000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 35000,
    });
    const whReg = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        rawBody: signedReg.rawBody,
        headers: { "x-jeko-signature": signedReg.sig, "x-jeko-timestamp": signedReg.ts },
      }),
    );
    expect(whReg.status).toBe(200);

    // Vérifie abonnement redevenu active + dossier clôturé automatiquement closed_resolved !
    const subAfter = await getSubscription(
      req(`/api/v1/restaurants/${restaurantId}/subscription`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId }) },
    );
    const subAfterJson = (await subAfter.json()) as {
      data: { subscription: { state: string; paymentStatus: string } };
    };
    expect(subAfterJson.data.subscription.state).toBe("active");
    expect(subAfterJson.data.subscription.paymentStatus).toBe("paid");

    const listAfter = await ownerListResolutionsGet(
      req(`/api/v1/restaurants/${restaurantId}/financial-resolutions`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId }) },
    );
    const listAfterJson = (await listAfter.json()) as {
      data: { resolutions: Array<{ id: string; status: string }> };
    };
    expect(listAfterJson.data.resolutions.find((r) => r.id === resolutionId)?.status).toBe(
      "closed_resolved",
    );
  });

  it("applied_with_conflict (conflit tardif après programmation) + Super Admin suspendu refusé (403) sur toutes les routes admin", async () => {
    // 1. Conflit tardif : descente Pro -> Starter programmée proprement, PUIS réservation future créée sur zone Terrasse avant échéance
    const { restaurantId, zone1Id } = await setupActivatedRestaurant(
      ownerA.cookie,
      orgAId,
      `Resto LateConflict ${runId}`,
      `resto-lc-${runId}`,
    );

    const z2Res = await createZonePost(
      req(`/api/v1/restaurants/${restaurantId}/zones`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Terrasse Conflit", isActive: true, sortOrder: 2 },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(z2Res.status).toBe(201);
    const zone2Id = ((await z2Res.json()) as { data: { id: string } }).data.id;

    const t2Res = await createTablePost(
      req(`/api/v1/restaurants/${restaurantId}/tables`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { zoneId: zone2Id, label: "TC2", minCapacity: 1, maxCapacity: 4, isActive: true },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(t2Res.status).toBe(201);
    const table2Id = ((await t2Res.json()) as { data: { id: string } }).data.id;

    const cycleEnd = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
    let ownerMId = "";
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restaurantId]);
      ownerMId = (
        await c.query<{ id: string }>(
          `SELECT id FROM memberships WHERE restaurant_id = $1 AND user_id = $2`,
          [restaurantId, ownerA.id],
        )
      ).rows[0]!.id;
      const subId = (
        await c.query<{ id: string }>(`SELECT id FROM subscriptions WHERE restaurant_id = $1`, [
          restaurantId,
        ])
      ).rows[0]!.id;
      const cycId = (
        await c.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
           )
           VALUES ($1, $2, '11000000-0000-4000-8000-000000000002', 'pro',
                   $3, now() - interval '26 days', $4::timestamptz, 'paid', now(), false)
           RETURNING id`,
          [restaurantId, subId, new Date().toISOString().slice(0, 10), cycleEnd.toISOString()],
        )
      ).rows[0]!.id;
      await c.query(
        `UPDATE subscriptions
         SET state = 'active', payment_status = 'paid', current_plan_code = 'pro', current_cycle_id = $2
         WHERE restaurant_id = $1`,
        [restaurantId, cycId],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    // Programmation propre (0 réservation future sur Terrasse)
    const sched = await scheduleDowngradePost(
      req(`/api/v1/restaurants/${restaurantId}/subscription/downgrade-request`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `lc-sched-${runId}` },
        body: {
          targetPlanCode: "starter",
          retainMemberIds: [ownerMId],
          retainZoneIds: [zone1Id],
          clientAcknowledged: true,
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(sched.status).toBe(201);

    // Une réservation future (+8j, après cycleEnd) est créée TARDIVEMENT sur Terrasse après programmation
    const lateDateStr = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const lateRes = await createReservationPost(
      req(`/api/v1/restaurants/${restaurantId}/reservations`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `lc-res-${runId}` },
        body: {
          name: "Client Conflit Tardif",
          phone: "+2250709090909",
          partySize: 2,
          startsAt: `${lateDateStr}T19:30:00.000Z`,
          preferredZoneId: zone2Id,
          preferredTableId: table2Id,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(lateRes.status).toBe(201);
    const lateResId = ((await lateRes.json()) as { data: { reservation: { id: string } } }).data
      .reservation.id;

    // Passage de l'échéance : descente appliquée (Starter + grâce DEC-052), état = applied_with_conflict,
    // zéro suppression/annulation de la réservation, dossier downgrade_transition_conflict ouvert automatiquement !
    await withTenantTransaction(appPool, restaurantId, async (tx) => {
      const synced = await syncAndLoadRestaurantSubscriptionInTx(tx, restaurantId, {
        nowUtc: new Date(cycleEnd.getTime() + 2 * 60 * 60 * 1000),
        lockRestaurant: true,
      });
      expect(synced?.effectivePlanCode).toBe("starter");
      expect(synced?.subscription?.state).toBe("grace");

      const pcr = await tx.query<{ state: string }>(
        `SELECT state FROM plan_change_requests WHERE restaurant_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [restaurantId],
      );
      expect(pcr.rows[0]?.state).toBe("applied_with_conflict");

      const resCheck = await tx.query<{ id: string; state: string }>(
        `SELECT id, state FROM reservations WHERE restaurant_id = $1 AND id = $2`,
        [restaurantId, lateResId],
      );
      expect(resCheck.rows[0]?.id).toBe(lateResId);
      expect(resCheck.rows[0]?.state).toBe("confirmed");

      const frCheck = await tx.query<{ case_type: string; status: string; opened_by_kind: string }>(
        `SELECT case_type, status, opened_by_kind FROM financial_resolutions WHERE restaurant_id = $1 AND case_type = 'downgrade_transition_conflict'`,
        [restaurantId],
      );
      expect(frCheck.rowCount).toBe(1);
      expect(frCheck.rows[0]?.status).toBe("open");
      expect(frCheck.rows[0]?.opened_by_kind).toBe("system");
    });

    // 2. Super Admin SUSPENDU + non-admin refusés en 403 sur TOUTES les routes admin (GET, POST, propose, close)
    const suspendedAdmin = await signUp(`l09-susp-admin-${runId}@ros.test`, "Suspended Admin", password);
    createdUsers.push(suspendedAdmin.id);
    const c2 = await migratorPool.connect();
    try {
      await c2.query(`INSERT INTO saas_admins (user_id, status) VALUES ($1, 'suspended')`, [
        suspendedAdmin.id,
      ]);
    } finally {
      c2.release();
    }

    const fakeUuid = randomUUID();
    for (const cookie of [ownerA.cookie, suspendedAdmin.cookie]) {
      expect(
        (await adminListResolutionsGet(req("/api/v1/admin/financial-resolutions", { cookie }))).status,
      ).toBe(403);
      expect(
        (
          await adminOpenResolutionPost(
            req("/api/v1/admin/financial-resolutions", {
              method: "POST",
              cookie,
              body: {
                restaurantId,
                caseType: "multi_cycle_unpaid",
                justification: "Tentative non autorisée sur route admin directe.",
              },
            }),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await adminProposeResolutionPost(
            req(`/api/v1/admin/financial-resolutions/${fakeUuid}/propose`, {
              method: "POST",
              cookie,
              body: {
                actionKind: "close_no_payment",
                targetPlanCode: "pro",
                summary: "Tentative non autorisée propose.",
                noRetroactiveBillingConfirmed: true,
                noAutoRefundOrProrataConfirmed: true,
              },
            }),
            { params: Promise.resolve({ resolutionId: fakeUuid }) },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await adminCloseResolutionPost(
            req(`/api/v1/admin/financial-resolutions/${fakeUuid}/close`, {
              method: "POST",
              cookie,
              body: { outcome: "closed_rejected", reason: "Tentative non autorisée close." },
            }),
            { params: Promise.resolve({ resolutionId: fakeUuid }) },
          )
        ).status,
      ).toBe(403);
    }

    // Nettoyage de la ligne saas_admins suspendue
    const c3 = await migratorPool.connect();
    try {
      await c3.query(`DELETE FROM saas_admins WHERE user_id = $1`, [suspendedAdmin.id]);
    } finally {
      c3.release();
    }
  });
});
