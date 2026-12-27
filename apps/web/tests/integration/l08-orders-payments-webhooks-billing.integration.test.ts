import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as acceptInvitePost } from "../../src/app/api/v1/invitations/[token]/accept/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as jekoWebhookPost } from "../../src/app/api/v1/providers/jeko/webhook/route";
import { POST as activatePost } from "../../src/app/api/v1/restaurants/[restaurantId]/activate/route";
import { POST as createInvitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/route";
import { POST as cancelOrderPost } from "../../src/app/api/v1/restaurants/[restaurantId]/orders/[orderId]/cancel/route";
import { GET as getOrderDetail } from "../../src/app/api/v1/restaurants/[restaurantId]/orders/[orderId]/route";
import { GET as listOrders } from "../../src/app/api/v1/restaurants/[restaurantId]/orders/route";
import { GET as listRoles } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { GET as getSubscriptionCycles } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/cycles/route";
import { POST as createRenewalOrderPost } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/renewal-order/route";
import { GET as getSubscription } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { getJekoPaymentGateway } from "../../src/lib/payment-provider";
import { createPgPool } from "@ros/db";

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
    "cf-connecting-ip": "196.47.128.98",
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

describe("L08 Intégration PG16 — Commandes, Simulateur Jèko, Webhooks HMAC (PAY-001..005), PLAN-009/010, Concurrence, Rollback & RBAC/RLS", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const runId = randomUUID().slice(0, 8);
  const password = "L08PaymentsPassword#2026!";

  const createdUsers: string[] = [];
  const createdOrgs: string[] = [];
  const createdRests: string[] = [];
  const createdEventIds: string[] = [];
  const testPlanVersionIds: string[] = [];

  async function setupActivatedRestaurant(cookie: string, orgId: string, name: string, slug: string) {
    const rRes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie,
        body: { name, slug },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    expect(rRes.status).toBe(201);
    const rest = ((await rRes.json()) as { data: { id: string; slug: string } }).data;
    createdRests.push(rest.id);

    const schedRes = await putSchedules(
      req(`/api/v1/restaurants/${rest.id}/schedules`, {
        method: "PUT",
        cookie,
        body: {
          services: [
            {
              weekday: 1,
              serviceName: "Dîner",
              localStart: "19:00",
              localEnd: "23:00",
              durationMinutes: 90,
              slotStepMinutes: 15,
              isActive: true,
            },
          ],
        },
      }),
      { params: Promise.resolve({ restaurantId: rest.id }) },
    );
    expect(schedRes.status).toBe(200);

    const zRes = await createZonePost(
      req(`/api/v1/restaurants/${rest.id}/zones`, {
        method: "POST",
        cookie,
        body: { name: "Salle", isActive: true, sortOrder: 0 },
      }),
      { params: Promise.resolve({ restaurantId: rest.id }) },
    );
    expect(zRes.status).toBe(201);
    const zoneId = ((await zRes.json()) as { data: { id: string } }).data.id;

    const tRes = await createTablePost(
      req(`/api/v1/restaurants/${rest.id}/tables`, {
        method: "POST",
        cookie,
        body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4, isActive: true },
      }),
      { params: Promise.resolve({ restaurantId: rest.id }) },
    );
    expect(tRes.status).toBe(201);

    const actRes = await activatePost(
      req(`/api/v1/restaurants/${rest.id}/activate`, { method: "POST", cookie, body: {} }),
      { params: Promise.resolve({ restaurantId: rest.id }) },
    );
    expect(actRes.status).toBe(200);
    return rest;
  }

  beforeAll(() => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.APP_ENV = "test";
    getJekoPaymentGateway().reset();
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      for (const rid of createdRests) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await c.query(`DELETE FROM billing_documents WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM order_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM payment_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM payment_attempts WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM orders WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM invitations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
        await c.query("COMMIT");
      }
      if (testPlanVersionIds.length > 0) {
        await c.query("BEGIN");
        await c.query(`DELETE FROM plan_versions WHERE id = ANY($1::uuid[])`, [testPlanVersionIds]);
        await c.query("COMMIT");
      }
      if (createdEventIds.length > 0) {
        await c.query("BEGIN");
        await c.query(`DELETE FROM payment_events WHERE external_event_id = ANY($1::text[])`, [createdEventIds]);
        await c.query("COMMIT");
      }
      for (const org of createdOrgs) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', '', true)");
        await c.query("SELECT set_config('app.user_id', $1, true)", [createdUsers[0] ?? ""]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [org]);
        await c.query("COMMIT");
      }
      if (createdUsers.length > 0) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', '', true)");
        await c.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await c.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUsers]);
        await c.query("COMMIT");
      }
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await migratorPool.end();
    }
  });

  it("DEC-076, PAY-001..004, 10x replay, désordre, PLAN-009/010, concurrence, échec/annulation/expiration, PAY-005, rollback & RBAC/RLS", async () => {
    const ownerA = await signUp(`l08.ownerA.${runId}@example.test`, "Owner A L08", password);
    const managerA = await signUp(`l08.mgrA.${runId}@example.test`, "Manager A L08", password);
    const ownerB = await signUp(`l08.ownerB.${runId}@example.test`, "Owner B L08", password);
    createdUsers.push(ownerA.id, managerA.id, ownerB.id);

    const orgARes = await createOrgPost(
      req("/api/v1/organizations", { method: "POST", cookie: ownerA.cookie, body: { name: `Org L08 ${runId}` } }),
    );
    expect(orgARes.status).toBe(201);
    const orgAId = ((await orgARes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push(orgAId);

    const r1 = await setupActivatedRestaurant(ownerA.cookie, orgAId, "Resto L08 Pay", `resto-l08-${runId}`);

    // 1. DEC-076 : si la dernière version active d'un plan n'est pas approuvée (price_amount=NULL), POST /renewal-order -> 422 !
    const unapprovedProVersionId = randomUUID();
    const testProVersionId = randomUUID();
    const nextVersionNum = 900 + Math.floor(Math.random() * 9000);
    const mcPre = await migratorPool.connect();
    try {
      await mcPre.query("BEGIN");
      await mcPre.query(
        `INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
         SELECT $1, id, 'pro', $2,
           '{"code":"pro","maxReservationsPerCycle":null,"maxSeats":5,"maxActiveZones":null,"floorPlan2D":true,"publicWidget":true,"advancedReportsAndExport":true,"customRolesPremium":false,"savedAndSharedReports":false,"activityDashboardAndAuditLog":false,"ownerDataPortability":true}'::jsonb,
           NULL, 'XOF', false
         FROM plans WHERE code = 'pro'`,
        [unapprovedProVersionId, nextVersionNum - 1],
      );
      await mcPre.query("COMMIT");
      testPlanVersionIds.push(unapprovedProVersionId);
    } finally {
      mcPre.release();
    }

    const blockedNoPrice = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l08-noprice-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(blockedNoPrice.status).toBe(422);

    // 2. Seed temporaire en base de TEST uniquement d'une version synthétique approuvée (1000 XOF unité test — nettoyée en afterAll)
    const mc = await migratorPool.connect();
    try {
      await mc.query("BEGIN");
      await mc.query(
        `INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
         SELECT $1, id, 'pro', $2,
           '{"code":"pro","maxReservationsPerCycle":null,"maxSeats":5,"maxActiveZones":null,"floorPlan2D":true,"publicWidget":true,"advancedReportsAndExport":true,"customRolesPremium":false,"savedAndSharedReports":false,"activityDashboardAndAuditLog":false,"ownerDataPortability":true}'::jsonb,
           1000, 'XOF', true
         FROM plans WHERE code = 'pro'`,
        [testProVersionId, nextVersionNum],
      );
      await mc.query("COMMIT");
      testPlanVersionIds.push(testProVersionId);
    } finally {
      mc.release();
    }

    // Inviter Manager A pour vérifier RBAC billing:change
    const rolesRes = await listRoles(
      req(`/api/v1/restaurants/${r1.id}/roles`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    const managerRoleId = (
      (await rolesRes.json()).data.roles as Array<{ id: string; code: string }>
    ).find((r) => r.code === "manager")!.id;
    const invRes = await createInvitePost(
      req(`/api/v1/restaurants/${r1.id}/invitations`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { recipient: managerA.email, roleId: managerRoleId },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    const acceptToken = ((await invRes.json()) as { data: { acceptToken: string } }).data.acceptToken;
    await acceptInvitePost(
      req(`/api/v1/invitations/${acceptToken}/accept`, { method: "POST", cookie: managerA.cookie, body: {} }),
      { params: Promise.resolve({ token: acceptToken }) },
    );

    // 3. RBAC & RLS : Manager -> 403, Owner B (tenant étranger) -> 404
    const mgrOrder = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: managerA.cookie,
        headers: { "idempotency-key": `l08-mgr-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(mgrOrder.status).toBe(403);

    const foreignOrders = await listOrders(
      req(`/api/v1/restaurants/${r1.id}/orders`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(foreignOrders.status).toBe(404);

    // 4. Concurrence création commande + Idempotence (2 clés distinctes en parallèle -> 1 seul 201, 1 409)
    const idem1 = `l08-ord1-${runId}`;
    const idem2 = `l08-ord2-${runId}`;
    const [c1, c2] = await Promise.all([
      createRenewalOrderPost(
        req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
          method: "POST",
          cookie: ownerA.cookie,
          headers: { "idempotency-key": idem1 },
          body: { planCode: "pro", clientAcknowledged: true },
        }),
        { params: Promise.resolve({ restaurantId: r1.id }) },
      ),
      createRenewalOrderPost(
        req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
          method: "POST",
          cookie: ownerA.cookie,
          headers: { "idempotency-key": idem2 },
          body: { planCode: "pro", clientAcknowledged: true },
        }),
        { params: Promise.resolve({ restaurantId: r1.id }) },
      ),
    ]);
    const statuses = [c1.status, c2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winningRes = c1.status === 201 ? c1 : c2;
    const winningKey = c1.status === 201 ? idem1 : idem2;
    const created1 = (await winningRes.json()).data;
    expect(created1.order.state).toBe("pending");
    expect(created1.order.amountMinor).toBe(1000);
    expect(created1.order.currency).toBe("XOF");
    expect(created1.simulatorMode).toBe(true);

    // Rejeu idempotent même clé + même payload -> 200 idempotentReplay=true
    const replaySame = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": winningKey },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(replaySame.status).toBe(200);
    expect((await replaySame.json()).data.idempotentReplay).toBe(true);

    // Même clé + payload différent -> 409 CONFLICT
    const replayDiff = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": winningKey },
        body: { planCode: "starter", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(replayDiff.status).toBe(409);

    // 5. PAY-004 : retour navigateur (?reconcile=true) alors que provider = pending -> AUCUNE activation !
    const detailPending = await getOrderDetail(
      req(`/api/v1/restaurants/${r1.id}/orders/${created1.order.id}?reconcile=true`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: r1.id, orderId: created1.order.id }) },
    );
    expect(detailPending.status).toBe(200);
    const detailJson = (await detailPending.json()).data;
    expect(detailJson.order.state).toBe("pending");
    expect(detailJson.reconciledWithProvider).toBe(true);
    expect(detailJson.billingDocument).toBeNull();

    // 6. PAY-001 : webhook HMAC invalide -> 401 AUTH_REQUIRED, zéro activation
    const badWh = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": "0".repeat(64) },
        rawBody: JSON.stringify({
          eventId: `evt-bad-${runId}`,
          eventType: "payment.succeeded",
          providerRef: created1.attempt.providerRef,
          orderReference: created1.order.orderReference,
          merchantId: created1.attempt.merchantId,
          amountMinor: 1000,
          currency: "XOF",
        }),
      }),
    );
    expect(badWh.status).toBe(401);

    // 7. PAY-002 : webhook HMAC VALIDE mais montant falsifié (500 != 1000) -> under_review (JAMAIS paid)
    const tamperedEvtId = `evt-tamper-amt-${runId}`;
    const tampered = signWebhook({
      eventId: tamperedEvtId,
      eventType: "payment.succeeded",
      providerRef: created1.attempt.providerRef,
      orderReference: created1.order.orderReference,
      merchantId: created1.attempt.merchantId,
      amountMinor: 500,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 500,
    });
    const tamperedRes = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": tampered.sig, "x-jeko-timestamp": tampered.ts },
        rawBody: tampered.rawBody,
      }),
    );
    expect(tamperedRes.status).toBe(200);
    const tamperedBody = (await tamperedRes.json()).data;
    expect(tamperedBody.status).toBe("under_review_mismatch");
    expect(tamperedBody.orderState).toBe("under_review");

    // 8. Rejeter la commande under_review par échec fournisseur -> libère une nouvelle commande propre
    const failEvt = signWebhook({
      eventId: `evt-fail-review-${runId}`,
      eventType: "payment.failed",
      providerRef: created1.attempt.providerRef,
      orderReference: created1.order.orderReference,
      merchantId: created1.attempt.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "failed",
    });
    const failRes = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": failEvt.sig, "x-jeko-timestamp": failEvt.ts },
        rawBody: failEvt.rawBody,
      }),
    );
    expect(failRes.status).toBe(200);
    expect((await failRes.json()).data.orderState).toBe("failed");

    // 9. Annulation commande ouverte + Expiration inline
    const cancelableOrdRes = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l08-cancel-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(cancelableOrdRes.status).toBe(201);
    const cancelableId = (await cancelableOrdRes.json()).data.order.id as string;

    const canceledRes = await cancelOrderPost(
      req(`/api/v1/restaurants/${r1.id}/orders/${cancelableId}/cancel`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { reason: "Test annulation" },
      }),
      { params: Promise.resolve({ restaurantId: r1.id, orderId: cancelableId }) },
    );
    expect(canceledRes.status).toBe(200);
    expect((await canceledRes.json()).data.state).toBe("canceled");

    // Expiration inline
    const expOrdRes = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l08-exp-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(expOrdRes.status).toBe(201);
    const expOrdId = (await expOrdRes.json()).data.order.id as string;
    const mcExp = await migratorPool.connect();
    try {
      await mcExp.query("BEGIN");
      await mcExp.query("SELECT set_config('app.tenant_id', $1, true)", [r1.id]);
      await mcExp.query(`UPDATE orders SET expires_at = now() - interval '5 minutes' WHERE id = $1`, [expOrdId]);
      await mcExp.query("COMMIT");
    } finally {
      mcExp.release();
    }
    const expCheck = await getOrderDetail(
      req(`/api/v1/restaurants/${r1.id}/orders/${expOrdId}`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: r1.id, orderId: expOrdId }) },
    );
    expect((await expCheck.json()).data.order.state).toBe("expired");

    // 10. Paiement simulé réussi + PAY-003 (10 répétitions identiques dont 5 concurrentes) + Désordre après verified_paid
    const paidOrdRes = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l08-paid-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(paidOrdRes.status).toBe(201);
    const paidData = (await paidOrdRes.json()).data;

    const successWh = signWebhook({
      eventId: `evt-success-10x-${runId}`,
      eventType: "payment.succeeded",
      providerRef: paidData.attempt.providerRef,
      orderReference: paidData.order.orderReference,
      merchantId: paidData.attempt.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 1000,
    });

    // 5 appels concurrents + 5 appels séquentiels = 10 répétitions exactes (PAY-003)
    const batch1 = await Promise.all(
      Array.from({ length: 5 }, () =>
        jekoWebhookPost(
          req("/api/v1/providers/jeko/webhook", {
            method: "POST",
            headers: { "x-jeko-signature": successWh.sig, "x-jeko-timestamp": successWh.ts },
            rawBody: successWh.rawBody,
          }),
        ),
      ),
    );
    const batch2 = [];
    for (let i = 0; i < 5; i += 1) {
      batch2.push(
        await jekoWebhookPost(
          req("/api/v1/providers/jeko/webhook", {
            method: "POST",
            headers: { "x-jeko-signature": successWh.sig, "x-jeko-timestamp": successWh.ts },
            rawBody: successWh.rawBody,
          }),
        ),
      );
    }
    const allBodies = await Promise.all([...batch1, ...batch2].map((r) => r.json()));
    expect(allBodies.filter((b) => b.data?.status === "processed").length).toBe(1);
    expect(allBodies.filter((b) => b.data?.status === "duplicate_ignored").length).toBe(9);

    // Vérifie 1 seul cycle actif payé + 1 seul document FNE pending
    const subActive = (
      await (
        await getSubscription(
          req(`/api/v1/restaurants/${r1.id}/subscription`, { cookie: ownerA.cookie }),
          { params: Promise.resolve({ restaurantId: r1.id }) },
        )
      ).json()
    ).data;
    expect(subActive.subscription.state).toBe("active");
    expect(subActive.subscription.paymentStatus).toBe("paid");
    const firstPaidCycleEndsAt = subActive.subscription.currentCycle.endsAt;

    const ordersAfterPay = (
      await (
        await listOrders(
          req(`/api/v1/restaurants/${r1.id}/orders`, { cookie: ownerA.cookie }),
          { params: Promise.resolve({ restaurantId: r1.id }) },
        )
      ).json()
    ).data;
    expect(ordersAfterPay.billingDocuments.length).toBe(1);
    expect(ordersAfterPay.billingDocuments[0].status).toBe("pending_fne_verification");
    expect(ordersAfterPay.billingDocuments[0].fneReference).toBeNull();

    // Événement `payment.failed` reçu dans le DÉSORDRE après `verified_paid` -> ignored_out_of_order, état intact !
    const lateFail = signWebhook({
      eventId: `evt-late-fail-${runId}`,
      eventType: "payment.failed",
      providerRef: paidData.attempt.providerRef,
      orderReference: paidData.order.orderReference,
      merchantId: paidData.attempt.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "failed",
    });
    const lateFailRes = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": lateFail.sig, "x-jeko-timestamp": lateFail.ts },
        rawBody: lateFail.rawBody,
      }),
    );
    expect(lateFailRes.status).toBe(200);
    expect((await lateFailRes.json()).data.status).toBe("ignored_out_of_order");

    // Impossible d'annuler une commande verified_paid -> 422
    const cancelPaid = await cancelOrderPost(
      req(`/api/v1/restaurants/${r1.id}/orders/${paidData.order.id}/cancel`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: r1.id, orderId: paidData.order.id }) },
    );
    expect(cancelPaid.status).toBe(422);

    // 11. PLAN-009 & PLAN-010 : renouvellement anticipé (cycle futur prépayé sans raccourcir le présent) + rejet 2e prépaiement
    const prepaidOrdRes = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l08-prepaid-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(prepaidOrdRes.status).toBe(201);
    const prepaidData = (await prepaidOrdRes.json()).data;
    expect(prepaidData.order.isPrepaidFutureTarget).toBe(true);
    expect(prepaidData.order.periodStartsAt).toBe(firstPaidCycleEndsAt);

    const prepaidWh = signWebhook({
      eventId: `evt-prepaid-ok-${runId}`,
      eventType: "payment.succeeded",
      providerRef: prepaidData.attempt.providerRef,
      orderReference: prepaidData.order.orderReference,
      merchantId: prepaidData.attempt.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 1000,
    });
    const prepaidWhRes = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": prepaidWh.sig, "x-jeko-timestamp": prepaidWh.ts },
        rawBody: prepaidWh.rawBody,
      }),
    );
    expect(prepaidWhRes.status).toBe(200);
    expect((await prepaidWhRes.json()).data.status).toBe("processed");

    const subWithPrepaid = (
      await (
        await getSubscription(
          req(`/api/v1/restaurants/${r1.id}/subscription`, { cookie: ownerA.cookie }),
          { params: Promise.resolve({ restaurantId: r1.id }) },
        )
      ).json()
    ).data;
    expect(subWithPrepaid.subscription.currentCycle.endsAt).toBe(firstPaidCycleEndsAt);
    expect(subWithPrepaid.subscription.nextPrepaidCycle).not.toBeNull();
    expect(subWithPrepaid.subscription.nextPrepaidCycle.paidState).toBe("prepaid_future");

    // 2e renouvellement anticipé bloqué -> 409 CONFLICT (PLAN-010, DEC-048)
    const secondPrepaid = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r1.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l08-prepaid-2-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(secondPrepaid.status).toBe(409);

    // 12. Rollback transactionnel en cas de conflit sur un prépaiement concurrent + PAY-005 (2+ mois impayés)
    const r2 = await setupActivatedRestaurant(ownerA.cookie, orgAId, "Resto L08 Multi", `resto-l08-m-${runId}`);
    const mc2 = await migratorPool.connect();
    try {
      await mc2.query("BEGIN");
      await mc2.query("SELECT set_config('app.tenant_id', $1, true)", [r2.id]);
      const subR2 = (await mc2.query<{ id: string }>(`SELECT id FROM subscriptions WHERE restaurant_id = $1`, [r2.id])).rows[0]!.id;
      const oldCycleId = (
        await mc2.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
           )
           VALUES ($1, $2, $3, 'pro', '2026-01-01', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z', 'unpaid', '2026-01-01T00:00:00Z', false)
           RETURNING id`,
          [r2.id, subR2, testProVersionId],
        )
      ).rows[0]!.id;
      await mc2.query(
        `UPDATE subscriptions
         SET state = 'restricted', payment_status = 'unpaid', current_cycle_id = $2, billing_anchor_day = 1
         WHERE restaurant_id = $1`,
        [r2.id, oldCycleId],
      );
      await mc2.query("COMMIT");
    } finally {
      mc2.release();
    }

    // PAY-005 (DEC-028) : 2+ cycles impayés -> refuse commande automatique (422)
    const multiMissed = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r2.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l08-pay005-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r2.id }) },
    );
    expect(multiMissed.status).toBe(422);

    // Preuve de rollback atomique : forcer un conflit `next_prepaid_cycle_id` après création d'un ordre prépayé
    const r3 = await setupActivatedRestaurant(ownerA.cookie, orgAId, "Resto L08 Rollback", `resto-l08-rb-${runId}`);
    const mc3 = await migratorPool.connect();
    let subR3 = "";
    try {
      await mc3.query("BEGIN");
      await mc3.query("SELECT set_config('app.tenant_id', $1, true)", [r3.id]);
      subR3 = (await mc3.query<{ id: string }>(`SELECT id FROM subscriptions WHERE restaurant_id = $1`, [r3.id])).rows[0]!.id;
      const actCyc = (
        await mc3.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
           )
           VALUES ($1, $2, $3, 'pro', '2026-11-25', now() - interval '5 days', now() + interval '25 days', 'paid', now() - interval '5 days', false)
           RETURNING id`,
          [r3.id, subR3, testProVersionId],
        )
      ).rows[0]!.id;
      await mc3.query(
        `UPDATE subscriptions SET state = 'active', payment_status = 'paid', current_cycle_id = $2 WHERE restaurant_id = $1`,
        [r3.id, actCyc],
      );
      await mc3.query("COMMIT");
    } finally {
      mc3.release();
    }

    const rbOrdRes = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${r3.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l08-rb-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(rbOrdRes.status).toBe(201);
    const rbOrdData = (await rbOrdRes.json()).data;

    // Simule un prépaiement concurrent déjà inséré avant réception du webhook -> doit rollback proprement (409)
    const mc4 = await migratorPool.connect();
    try {
      await mc4.query("BEGIN");
      await mc4.query("SELECT set_config('app.tenant_id', $1, true)", [r3.id]);
      const conflictPrepaid = (
        await mc4.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
           )
           VALUES ($1, $2, $3, 'pro', '2026-12-20', now() + interval '25 days', now() + interval '55 days', 'prepaid_future', now(), true)
           RETURNING id`,
          [r3.id, subR3, testProVersionId],
        )
      ).rows[0]!.id;
      await mc4.query(
        `UPDATE subscriptions SET next_prepaid_cycle_id = $2 WHERE restaurant_id = $1`,
        [r3.id, conflictPrepaid],
      );
      await mc4.query("COMMIT");
    } finally {
      mc4.release();
    }

    const rbWh = signWebhook({
      eventId: `evt-rb-conflict-${runId}`,
      eventType: "payment.succeeded",
      providerRef: rbOrdData.attempt.providerRef,
      orderReference: rbOrdData.order.orderReference,
      merchantId: rbOrdData.attempt.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 1000,
    });
    const rbWhRes = await jekoWebhookPost(
      req("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": rbWh.sig, "x-jeko-timestamp": rbWh.ts },
        rawBody: rbWh.rawBody,
      }),
    );
    expect(rbWhRes.status).toBe(409);

    // Vérifier que la transaction a rollback intégralement : commande toujours pending, 0 billing_document créé !
    const rbOrderCheck = (
      await (
        await getOrderDetail(
          req(`/api/v1/restaurants/${r3.id}/orders/${rbOrdData.order.id}`, { cookie: ownerA.cookie }),
          { params: Promise.resolve({ restaurantId: r3.id, orderId: rbOrdData.order.id }) },
        )
      ).json()
    ).data;
    expect(rbOrderCheck.order.state).toBe("pending");
    expect(rbOrderCheck.billingDocument).toBeNull();

    // Cycles R1 cohérents
    const cyclesR1 = (
      await (
        await getSubscriptionCycles(
          req(`/api/v1/restaurants/${r1.id}/subscription/cycles`, { cookie: ownerA.cookie }),
          { params: Promise.resolve({ restaurantId: r1.id }) },
        )
      ).json()
    ).data;
    expect(cyclesR1.cycles.length).toBe(3); // 1 trial + 1 paid + 1 prepaid_future
  });

  it("Confinement fail-closed strict du simulateur Jèko : refuse production, staging, jeko_live, env absent/invalide sur commande ET webhook", async () => {
    const ownerF = await signUp(`l08.failclosed.${runId}@example.test`, "Owner FailClosed L08", password);
    createdUsers.push(ownerF.id);

    const orgFRes = await createOrgPost(
      req("/api/v1/organizations", { method: "POST", cookie: ownerF.cookie, body: { name: `Org L08 FC ${runId}` } }),
    );
    expect(orgFRes.status).toBe(201);
    const orgFId = ((await orgFRes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push(orgFId);

    const rf = await setupActivatedRestaurant(ownerF.cookie, orgFId, "Resto L08 FailClosed", `resto-l08-fc-${runId}`);

    // Crée une commande légitime en mode test pour disposer d'un webhook signé valide à tenter d'injecter hors local/test
    const testVerId = randomUUID();
    const mc = await migratorPool.connect();
    try {
      await mc.query("BEGIN");
      await mc.query(
        `INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
         SELECT $1, id, 'pro', $2,
           '{"code":"pro","maxReservationsPerCycle":null,"maxSeats":5,"maxActiveZones":null,"floorPlan2D":true,"publicWidget":true,"advancedReportsAndExport":true,"customRolesPremium":false,"savedAndSharedReports":false,"activityDashboardAndAuditLog":false,"ownerDataPortability":true}'::jsonb,
           1000, 'XOF', true
         FROM plans WHERE code = 'pro'`,
        [testVerId, 9500 + Math.floor(Math.random() * 5000)],
      );
      await mc.query("COMMIT");
      testPlanVersionIds.push(testVerId);
    } finally {
      mc.release();
    }

    const ordRes = await createRenewalOrderPost(
      req(`/api/v1/restaurants/${rf.id}/subscription/renewal-order`, {
        method: "POST",
        cookie: ownerF.cookie,
        headers: { "idempotency-key": `l08-fc-ord-${runId}` },
        body: { planCode: "pro", clientAcknowledged: true },
      }),
      { params: Promise.resolve({ restaurantId: rf.id }) },
    );
    expect(ordRes.status).toBe(201);
    const ordData = (await ordRes.json()).data;

    const validWh = signWebhook({
      eventId: `evt-fc-blocked-${runId}`,
      eventType: "payment.succeeded",
      providerRef: ordData.attempt.providerRef,
      orderReference: ordData.order.orderReference,
      merchantId: ordData.attempt.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 1000,
    });

    const forbiddenMatrix: Array<{ label: string; appEnv: string | undefined; mode: string | undefined }> = [
      { label: "APP_ENV=production", appEnv: "production", mode: undefined },
      { label: "APP_ENV=staging", appEnv: "staging", mode: undefined },
      { label: "APP_ENV=development", appEnv: "development", mode: undefined },
      { label: "APP_ENV absent", appEnv: undefined, mode: undefined },
      { label: "APP_ENV vide", appEnv: "", mode: undefined },
      { label: "APP_ENV invalide", appEnv: "preview", mode: undefined },
      { label: "PAYMENT_PROVIDER_MODE=jeko_live", appEnv: "test", mode: "jeko_live" },
      { label: "PAYMENT_PROVIDER_MODE invalide", appEnv: "local", mode: "stripe" },
    ];

    const prevAppEnv = process.env.APP_ENV;
    const prevMode = process.env.PAYMENT_PROVIDER_MODE;

    try {
      for (const scenario of forbiddenMatrix) {
        if (scenario.appEnv === undefined) {
          delete process.env.APP_ENV;
        } else {
          process.env.APP_ENV = scenario.appEnv;
        }
        if (scenario.mode === undefined) {
          delete process.env.PAYMENT_PROVIDER_MODE;
        } else {
          process.env.PAYMENT_PROVIDER_MODE = scenario.mode;
        }

        // 1) Création de commande bloquée en fail-closed (503)
        const blockedOrder = await createRenewalOrderPost(
          req(`/api/v1/restaurants/${rf.id}/subscription/renewal-order`, {
            method: "POST",
            cookie: ownerF.cookie,
            headers: { "idempotency-key": `l08-fc-blk-${scenario.label}-${runId}` },
            body: { planCode: "pro", clientAcknowledged: true },
          }),
          { params: Promise.resolve({ restaurantId: rf.id }) },
        );
        expect(blockedOrder.status, `order ${scenario.label}`).toBe(503);

        // 2) Injection d'un webhook simulé (même signé HMAC) bloquée en fail-closed (503)
        const blockedWh = await jekoWebhookPost(
          req("/api/v1/providers/jeko/webhook", {
            method: "POST",
            headers: { "x-jeko-signature": validWh.sig, "x-jeko-timestamp": validWh.ts },
            rawBody: validWh.rawBody,
          }),
        );
        expect(blockedWh.status, `webhook ${scenario.label}`).toBe(503);
      }
    } finally {
      process.env.APP_ENV = prevAppEnv;
      if (prevMode === undefined) {
        delete process.env.PAYMENT_PROVIDER_MODE;
      } else {
        process.env.PAYMENT_PROVIDER_MODE = prevMode;
      }
    }

    // Confirme qu'AUCUN cycle n'a été crédité et que la commande reste strictement pending !
    const checkOrder = (
      await (
        await getOrderDetail(
          req(`/api/v1/restaurants/${rf.id}/orders/${ordData.order.id}`, { cookie: ownerF.cookie }),
          { params: Promise.resolve({ restaurantId: rf.id, orderId: ordData.order.id }) },
        )
      ).json()
    ).data;
    expect(checkOrder.order.state).toBe("pending");
    expect(checkOrder.billingDocument).toBeNull();

    const checkSub = (
      await (
        await getSubscription(
          req(`/api/v1/restaurants/${rf.id}/subscription`, { cookie: ownerF.cookie }),
          { params: Promise.resolve({ restaurantId: rf.id }) },
        )
      ).json()
    ).data;
    expect(checkSub.subscription.state).toBe("trial");
    expect(checkSub.subscription.paymentStatus).toBe("trial");
  });
});
