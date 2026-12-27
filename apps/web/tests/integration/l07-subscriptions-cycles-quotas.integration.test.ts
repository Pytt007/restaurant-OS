import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as acceptInvitePost } from "../../src/app/api/v1/invitations/[token]/accept/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as publicCreateResPost } from "../../src/app/api/v1/public/restaurants/[slug]/reservations/route";
import { POST as activatePost } from "../../src/app/api/v1/restaurants/[restaurantId]/activate/route";
import { POST as createInvitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/route";
import { POST as cancelPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/cancel/route";
import { POST as checkInPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/check-in/route";
import {
  GET as listReservations,
  POST as staffCreateResPost,
} from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { GET as listRoles } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { GET as getSubscriptionCycles } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/cycles/route";
import { GET as getSubscription } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { PUT as putWidgetSettings } from "../../src/app/api/v1/restaurants/[restaurantId]/widget-settings/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { createPgPool } from "@ros/db";
import { PLAN_VERSION_IDS_V1, formatUtcCycleKey } from "@ros/domain";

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
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.97",
    origin: "http://localhost:3000",
    ...(options.headers ?? {}),
  });
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  return new Request(`http://localhost:3000${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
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

function futureSlotIso(daysAhead: number, hourUtc: number, minuteUtc = 0): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  d.setUTCHours(hourUtc, minuteUtc, 0, 0);
  return d.toISOString();
}

describe("L07 Intégration PG16 — Abonnements, essai 14j/org, grâce 72h, DEC-052, QUOTA-004, cycle prépayé & RBAC/RLS", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const runId = randomUUID().slice(0, 8);
  const password = "L07SubscriptionsPassword#2026!";

  const createdUsers: string[] = [];
  const createdOrgs: string[] = [];
  const createdRests: string[] = [];

  async function configureMinimalRestaurant(cookie: string, restaurantId: string) {
    // 7 jours/7 12:00-23:00 pour pouvoir créer des réservations sur n'importe quel jour futur
    const schedules = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      serviceName: "Service continu",
      localStart: "12:00",
      localEnd: "23:00",
      durationMinutes: 90,
      slotStepMinutes: 15,
      isActive: true,
    }));
    const schedRes = await putSchedules(
      req(`/api/v1/restaurants/${restaurantId}/schedules`, {
        method: "PUT",
        cookie,
        body: { services: schedules },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(schedRes.status).toBe(200);

    const zRes = await createZonePost(
      req(`/api/v1/restaurants/${restaurantId}/zones`, {
        method: "POST",
        cookie,
        body: { name: "Salle Principale", isActive: true, sortOrder: 0 },
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(zRes.status).toBe(201);
    const zoneId = ((await zRes.json()) as { data: { id: string } }).data.id;

    for (let i = 1; i <= 4; i += 1) {
      const tRes = await createTablePost(
        req(`/api/v1/restaurants/${restaurantId}/tables`, {
          method: "POST",
          cookie,
          body: {
            zoneId,
            label: `T0${i}`,
            minCapacity: 1,
            maxCapacity: 6,
            isActive: true,
          },
        }),
        { params: Promise.resolve({ restaurantId }) },
      );
      expect(tRes.status).toBe(201);
    }

    return { zoneId };
  }

  beforeAll(() => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.APP_ENV = "test";
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      for (const rid of createdRests) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM recovery_requests WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM table_combination_members WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM table_combinations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM schedule_exceptions WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM invitations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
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

  it("PLAN-001, PLAN-002, PLAN-003 (concurrence), PLAN-004, RBAC & RLS multi-tenant", async () => {
    const ownerA = await signUp(`l07.ownerA.${runId}@example.test`, "Owner A L07", password);
    const managerA = await signUp(`l07.mgrA.${runId}@example.test`, "Manager A L07", password);
    const ownerB = await signUp(`l07.ownerB.${runId}@example.test`, "Owner B L07", password);
    createdUsers.push(ownerA.id, managerA.id, ownerB.id);

    // Org A avec 2 restaurants R1 & R2
    const orgARes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: `Org L07 A ${runId}` },
      }),
    );
    expect(orgARes.status).toBe(201);
    const orgAId = ((await orgARes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push(orgAId);

    const r1Res = await createRestaurantPost(
      req(`/api/v1/organizations/${orgAId}/restaurants`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Maquis L07 R1", slug: `maquis-l07-r1-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgAId }) },
    );
    expect(r1Res.status).toBe(201);
    const r1 = ((await r1Res.json()) as { data: { id: string; slug: string } }).data;
    createdRests.push(r1.id);

    const r2Res = await createRestaurantPost(
      req(`/api/v1/organizations/${orgAId}/restaurants`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Maquis L07 R2", slug: `maquis-l07-r2-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgAId }) },
    );
    expect(r2Res.status).toBe(201);
    const r2 = ((await r2Res.json()) as { data: { id: string; slug: string } }).data;
    createdRests.push(r2.id);

    // PLAN-001 : avant configuration, l'essai n'a pas démarré et /activate retourne 422
    const subDraftRes = await getSubscription(
      req(`/api/v1/restaurants/${r1.id}/subscription`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(subDraftRes.status).toBe(200);
    const subDraft = (await subDraftRes.json()).data;
    expect(subDraft.restaurant.status).toBe("draft");
    expect(subDraft.subscription).toBeNull();
    expect(subDraft.organization.trialAlreadyClaimed).toBe(false);
    expect(subDraft.readiness.isConfiguredForActivation).toBe(false);
    // DEC-076 : catalogue v2 officiel approuvé (15 000 / 39 000 / 79 000 XOF)
    const catalogByCode = Object.fromEntries(
      subDraft.plansCatalog.map((p: { code: string; priceAmount: number | null; priceApproved: boolean; currency: string }) => [
        p.code,
        { priceAmount: p.priceAmount, priceApproved: p.priceApproved, currency: p.currency },
      ]),
    );
    expect(catalogByCode).toEqual({
      starter: { priceAmount: 15000, priceApproved: true, currency: "XOF" },
      pro: { priceAmount: 39000, priceApproved: true, currency: "XOF" },
      premium: { priceAmount: 79000, priceApproved: true, currency: "XOF" },
    });

    const actEarly = await activatePost(
      req(`/api/v1/restaurants/${r1.id}/activate`, { method: "POST", cookie: ownerA.cookie, body: {} }),
      { params: Promise.resolve({ restaurantId: r1.id }) },
    );
    expect(actEarly.status).toBe(422);

    // Configuration minimale de R1 et R2
    await configureMinimalRestaurant(ownerA.cookie, r1.id);
    await configureMinimalRestaurant(ownerA.cookie, r2.id);

    // PLAN-002 + PLAN-003 (CONCURRENCE) : activation simultanée de R1 et R2 dans la même organisation
    // Grâce au verrou `organizations FOR UPDATE`, STRICTEMENT 1 seul obtient l'essai Pro 14 jours !
    const [act1Res, act2Res] = await Promise.all([
      activatePost(
        req(`/api/v1/restaurants/${r1.id}/activate`, { method: "POST", cookie: ownerA.cookie, body: {} }),
        { params: Promise.resolve({ restaurantId: r1.id }) },
      ),
      activatePost(
        req(`/api/v1/restaurants/${r2.id}/activate`, { method: "POST", cookie: ownerA.cookie, body: {} }),
        { params: Promise.resolve({ restaurantId: r2.id }) },
      ),
    ]);
    expect(act1Res.status).toBe(200);
    expect(act2Res.status).toBe(200);

    const act1 = (await act1Res.json()).data;
    const act2 = (await act2Res.json()).data;
    const results = [act1, act2];
    const winner = results.find((x) => x.trialGranted === true);
    const loser = results.find((x) => x.trialGranted === false);

    expect(winner).toBeDefined();
    expect(loser).toBeDefined();
    expect(winner.reason).toBe("pro_trial_14d_granted");
    expect(winner.subscription.state).toBe("trial");
    expect(winner.subscription.currentPlanCode).toBe("pro");
    const trialDurationMs =
      new Date(winner.subscription.trialEndsAt).getTime() -
      new Date(winner.subscription.trialStartedAt).getTime();
    expect(trialDurationMs).toBe(14 * 24 * 60 * 60 * 1000);

    expect(loser.reason).toBe("organization_trial_already_used_restricted");
    expect(loser.subscription.state).toBe("restricted");
    expect(loser.subscription.paymentStatus).toBe("unpaid");

    const trialRestId: string = winner.restaurantId;
    const trialRestSlug = trialRestId === r1.id ? r1.slug : r2.slug;

    // Double activation interdite -> 409 CONFLICT
    const doubleAct = await activatePost(
      req(`/api/v1/restaurants/${trialRestId}/activate`, { method: "POST", cookie: ownerA.cookie, body: {} }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(doubleAct.status).toBe(409);

    // Inviter Manager A sur le restaurant en essai Pro pour tester RBAC L07
    const rolesRes = await listRoles(
      req(`/api/v1/restaurants/${trialRestId}/roles`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(rolesRes.status).toBe(200);
    const managerRoleId = (
      (await rolesRes.json()).data.roles as Array<{ id: string; code: string }>
    ).find((r) => r.code === "manager")!.id;

    const invRes = await createInvitePost(
      req(`/api/v1/restaurants/${trialRestId}/invitations`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { recipient: managerA.email, roleId: managerRoleId },
      }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(invRes.status).toBe(201);
    const acceptToken = ((await invRes.json()) as { data: { acceptToken: string } }).data.acceptToken;
    const accRes = await acceptInvitePost(
      req(`/api/v1/invitations/${acceptToken}/accept`, { method: "POST", cookie: managerA.cookie, body: {} }),
      { params: Promise.resolve({ token: acceptToken }) },
    );
    expect(accRes.status).toBe(200);

    // RBAC : Manager peut lire /subscription (avec canReadCycles=false), mais 403 sur /subscription/cycles et /activate
    const mgrSub = await getSubscription(
      req(`/api/v1/restaurants/${trialRestId}/subscription`, { cookie: managerA.cookie }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(mgrSub.status).toBe(200);
    expect((await mgrSub.json()).data.permissions.canReadCycles).toBe(false);

    const mgrCycles = await getSubscriptionCycles(
      req(`/api/v1/restaurants/${trialRestId}/subscription/cycles`, { cookie: managerA.cookie }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(mgrCycles.status).toBe(403);

    const mgrActivate = await activatePost(
      req(`/api/v1/restaurants/${trialRestId}/activate`, { method: "POST", cookie: managerA.cookie, body: {} }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(mgrActivate.status).toBe(403);

    // Isolation multi-tenant (Owner B hors Org A -> 404 sur les 3 endpoints)
    const foreignSub = await getSubscription(
      req(`/api/v1/restaurants/${trialRestId}/subscription`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(foreignSub.status).toBe(404);
    const foreignCycles = await getSubscriptionCycles(
      req(`/api/v1/restaurants/${trialRestId}/subscription/cycles`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(foreignCycles.status).toBe(404);
    const foreignAct = await activatePost(
      req(`/api/v1/restaurants/${trialRestId}/activate`, { method: "POST", cookie: ownerB.cookie, body: {} }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(foreignAct.status).toBe(404);

    // Créer une réservation confirmée pendant l'essai Pro (autorisé)
    const createOk = await staffCreateResPost(
      req(`/api/v1/restaurants/${trialRestId}/reservations`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l07-trial-ok-${runId}` },
        body: {
          name: "Awa Kouassi",
          phone: "+2250701122334",
          partySize: 2,
          startsAt: futureSlotIso(2, 18, 0),
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(createOk.status).toBe(201);
    const existingRes = (await createOk.json()).data.reservation as { id: string; version: number };

    // PLAN-004 (DEC-006) : expiration de l'essai Pro -> restricted (bloque nouvelles réservations, gère l'existant)
    const mc = await migratorPool.connect();
    try {
      await mc.query("BEGIN");
      await mc.query("SELECT set_config('app.tenant_id', $1, true)", [trialRestId]);
      await mc.query(
        `UPDATE subscriptions
         SET trial_started_at = now() - interval '15 days',
             trial_ends_at = now() - interval '1 hour'
         WHERE restaurant_id = $1`,
        [trialRestId],
      );
      await mc.query("COMMIT");
    } finally {
      mc.release();
    }

    // Nouvelle réservation staff bloquée -> 422 BUSINESS_RULE
    const blockedStaff = await staffCreateResPost(
      req(`/api/v1/restaurants/${trialRestId}/reservations`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l07-restricted-staff-${runId}` },
        body: {
          name: "Client Bloqué Staff",
          phone: "+2250702233445",
          partySize: 2,
          startsAt: futureSlotIso(2, 20, 0),
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(blockedStaff.status).toBe(422);

    // Nouvelle réservation publique bloquée -> 422 BUSINESS_RULE
    const blockedPublic = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${trialRestSlug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `l07-restricted-pub-${runId}` },
        body: {
          name: "Client Bloqué Public",
          phone: "+2250703344556",
          partySize: 2,
          startsAt: futureSlotIso(2, 20, 0),
          source: "public",
        },
      }),
      { params: Promise.resolve({ slug: trialRestSlug }) },
    );
    expect(blockedPublic.status).toBe(422);

    // L'existant reste 100 % consultable et gérable (check-in + cancel) !
    const listExisting = await listReservations(
      req(`/api/v1/restaurants/${trialRestId}/reservations`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(listExisting.status).toBe(200);
    expect((await listExisting.json()).data.reservations.length).toBe(1);

    const checkInOk = await checkInPost(
      req(`/api/v1/restaurants/${trialRestId}/reservations/${existingRes.id}/check-in`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { expectedVersion: existingRes.version },
      }),
      { params: Promise.resolve({ restaurantId: trialRestId, reservationId: existingRes.id }) },
    );
    expect(checkInOk.status).toBe(200);
    const checkedVersion = (await checkInOk.json()).data.version as number;

    const cancelOk = await cancelPost(
      req(`/api/v1/restaurants/${trialRestId}/reservations/${existingRes.id}/cancel`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { expectedVersion: checkedVersion, reason: "Annulation gérée en mode restreint" },
      }),
      { params: Promise.resolve({ restaurantId: trialRestId, reservationId: existingRes.id }) },
    );
    expect(cancelOk.status).toBe(200);

    // Vérifier que /subscription/cycles journalise trial_expired_restricted
    const cyclesRes = await getSubscriptionCycles(
      req(`/api/v1/restaurants/${trialRestId}/subscription/cycles`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: trialRestId }) },
    );
    expect(cyclesRes.status).toBe(200);
    const cyclesBody = (await cyclesRes.json()).data;
    expect(cyclesBody.events.some((e: { eventType: string }) => e.eventType === "trial_expired_restricted")).toBe(true);
  });

  it("PLAN-005, PLAN-006 (DEC-052 descente impayée en grâce), QUOTA-004 (provisoire sans double comptage + plafond 100), PLAN-007 & cycle futur prépayé (DEC-048)", async () => {
    const ownerC = await signUp(`l07.ownerC.${runId}@example.test`, "Owner C L07", password);
    createdUsers.push(ownerC.id);

    const orgCRes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie: ownerC.cookie,
        body: { name: `Org L07 C ${runId}` },
      }),
    );
    expect(orgCRes.status).toBe(201);
    const orgCId = ((await orgCRes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push(orgCId);

    const r3Res = await createRestaurantPost(
      req(`/api/v1/organizations/${orgCId}/restaurants`, {
        method: "POST",
        cookie: ownerC.cookie,
        body: { name: "Bistrot L07 Grâce", slug: `bistrot-l07-grace-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgCId }) },
    );
    expect(r3Res.status).toBe(201);
    const r3 = ((await r3Res.json()) as { data: { id: string; slug: string } }).data;
    createdRests.push(r3.id);

    const { zoneId } = await configureMinimalRestaurant(ownerC.cookie, r3.id);

    // Activer R3 puis positionner un cycle Pro payé échu depuis 2h AVEC descente programmée vers Starter (DEC-052)
    const actR3 = await activatePost(
      req(`/api/v1/restaurants/${r3.id}/activate`, { method: "POST", cookie: ownerC.cookie, body: {} }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(actR3.status).toBe(200);

    const expiredCycleStart = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    const expiredCycleEnd = new Date(Date.now() - 2 * 60 * 60 * 1000); // Échu depuis 2h (dans fenêtre 72h grâce)
    const expectedNextCycleKey = formatUtcCycleKey(expiredCycleEnd);

    let subId = "";
    let paidCycleId = "";
    const mc = await migratorPool.connect();
    try {
      await mc.query("BEGIN");
      await mc.query("SELECT set_config('app.tenant_id', $1, true)", [r3.id]);
      subId = (
        await mc.query<{ id: string }>(`SELECT id FROM subscriptions WHERE restaurant_id = $1`, [r3.id])
      ).rows[0]!.id;

      paidCycleId = (
        await mc.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
           )
           VALUES ($1, $2, $3, 'pro', $4, $5::timestamptz, $6::timestamptz, 'paid', $5::timestamptz, false)
           RETURNING id`,
          [
            r3.id,
            subId,
            PLAN_VERSION_IDS_V1.pro,
            formatUtcCycleKey(expiredCycleStart),
            expiredCycleStart.toISOString(),
            expiredCycleEnd.toISOString(),
          ],
        )
      ).rows[0]!.id;

      await mc.query(
        `UPDATE subscriptions
         SET state = 'active',
             payment_status = 'paid',
             current_plan_code = 'pro',
             current_plan_version_id = $2,
             scheduled_plan_code = 'starter',
             scheduled_plan_version_id = $3,
             billing_anchor_day = 31,
             current_cycle_id = $4,
             next_prepaid_cycle_id = NULL
         WHERE restaurant_id = $1`,
        [r3.id, PLAN_VERSION_IDS_V1.pro, PLAN_VERSION_IDS_V1.starter, paidCycleId],
      );
      await mc.query("COMMIT");
    } finally {
      mc.release();
    }

    // PLAN-006 (DEC-052) : dès le 1er appel API sensible, la descente impayée Pro -> Starter s'applique EN GRÂCE !
    // 1) Ajout d'une 2e zone active -> 403 FORBIDDEN (Starter = 1 zone max)
    const secondZone = await createZonePost(
      req(`/api/v1/restaurants/${r3.id}/zones`, {
        method: "POST",
        cookie: ownerC.cookie,
        body: { name: "Terrasse Refusée", isActive: true, sortOrder: 1 },
      }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(secondZone.status).toBe(403);

    // 2) Coordonnées plan 2D -> 403 FORBIDDEN (Starter = liste uniquement)
    const table2D = await createTablePost(
      req(`/api/v1/restaurants/${r3.id}/tables`, {
        method: "POST",
        cookie: ownerC.cookie,
        body: {
          zoneId,
          label: "T2D",
          minCapacity: 1,
          maxCapacity: 4,
          isActive: true,
          posX: 120,
          posY: 160,
        },
      }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(table2D.status).toBe(403);

    // 3) Origines widget -> 403 FORBIDDEN (Starter = pas de widget)
    const widgetAttempt = await putWidgetSettings(
      req(`/api/v1/restaurants/${r3.id}/widget-settings`, {
        method: "PUT",
        cookie: ownerC.cookie,
        body: { widgetAllowedOrigins: ["https://restaurant-test.ci"] },
      }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(widgetAttempt.status).toBe(403);

    // 4) 2e siège équipe -> bloqué (Starter = 1 siège max)
    const r3RolesRes = await listRoles(
      req(`/api/v1/restaurants/${r3.id}/roles`, { cookie: ownerC.cookie }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(r3RolesRes.status).toBe(200);
    const receptionistRoleId = (
      (await r3RolesRes.json()).data.roles as Array<{ id: string; code: string }>
    ).find((r) => r.code === "receptionist")!.id;

    const inviteAttempt = await createInvitePost(
      req(`/api/v1/restaurants/${r3.id}/invitations`, {
        method: "POST",
        cookie: ownerC.cookie,
        body: { recipient: `blocked.seat.${runId}@example.test`, roleId: receptionistRoleId },
      }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect([403, 422]).toContain(inviteAttempt.status);

    // Vérifier l'état synchronisé : grace + starter + quotaMode = grace_provisional_next_cycle
    const subGraceRes = await getSubscription(
      req(`/api/v1/restaurants/${r3.id}/subscription`, { cookie: ownerC.cookie }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(subGraceRes.status).toBe(200);
    const subGrace = (await subGraceRes.json()).data;
    expect(subGrace.subscription.state).toBe("grace");
    expect(subGrace.effectiveAccess.effectivePlanCode).toBe("starter");
    expect(subGrace.subscription.scheduledPlanCode).toBeNull();
    expect(subGrace.effectiveAccess.quotaMode).toBe("grace_provisional_next_cycle");
    expect(subGrace.effectiveAccess.quotaCycleKey).toBe(expectedNextCycleKey);

    // QUOTA-004 (DEC-019) : créer 3 réservations pendant la grâce Starter -> imputées provisoirement sur expectedNextCycleKey
    for (let i = 1; i <= 3; i += 1) {
      const bRes = await staffCreateResPost(
        req(`/api/v1/restaurants/${r3.id}/reservations`, {
          method: "POST",
          cookie: ownerC.cookie,
          headers: { "idempotency-key": `l07-grace-q-${i}-${runId}` },
          body: {
            name: `Client Grace ${i}`,
            phone: `+225070550000${i}`,
            partySize: 2,
            startsAt: futureSlotIso(3, 12 + i * 2, 0),
            source: "staff",
          },
        }),
        { params: Promise.resolve({ restaurantId: r3.id }) },
      );
      expect(bRes.status).toBe(201);
    }

    const subAfterGraceBookings = (
      await (
        await getSubscription(
          req(`/api/v1/restaurants/${r3.id}/subscription`, { cookie: ownerC.cookie }),
          { params: Promise.resolve({ restaurantId: r3.id }) },
        )
      ).json()
    ).data;
    expect(subAfterGraceBookings.usage.reservationsUsed).toBe(3);
    expect(subAfterGraceBookings.usage.provisionalGraceUnits).toBe(3);
    expect(subAfterGraceBookings.usage.reservationsRemaining).toBe(97);

    // Régularisation sur le cycle suivant (cycle_key = expectedNextCycleKey) : les 3 unités sont conservées SANS double comptage !
    const nextCycleEnd = new Date(expiredCycleEnd.getTime() + 30 * 24 * 60 * 60 * 1000);
    const mc2 = await migratorPool.connect();
    let activeStarterCycleId = "";
    try {
      await mc2.query("BEGIN");
      await mc2.query("SELECT set_config('app.tenant_id', $1, true)", [r3.id]);

      const provRows = await mc2.query<{ entry_kind: string; cycle_key: string; units: number }>(
        `SELECT entry_kind, cycle_key, units FROM quota_ledger WHERE restaurant_id = $1`,
        [r3.id],
      );
      expect(provRows.rows.length).toBe(3);
      for (const pr of provRows.rows) {
        expect(pr.entry_kind).toBe("grace_provisional");
        expect(pr.cycle_key).toBe(expectedNextCycleKey);
        expect(pr.units).toBe(1);
      }

      activeStarterCycleId = (
        await mc2.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
           )
           VALUES ($1, $2, $3, 'starter', $4, $5::timestamptz, $6::timestamptz, 'paid', now(), false)
           RETURNING id`,
          [
            r3.id,
            subId,
            PLAN_VERSION_IDS_V1.starter,
            expectedNextCycleKey,
            expiredCycleEnd.toISOString(),
            nextCycleEnd.toISOString(),
          ],
        )
      ).rows[0]!.id;

      await mc2.query(
        `UPDATE subscriptions
         SET state = 'active', payment_status = 'paid', current_cycle_id = $2
         WHERE restaurant_id = $1`,
        [r3.id, activeStarterCycleId],
      );
      await mc2.query("COMMIT");
    } finally {
      mc2.release();
    }

    // Après régularisation : exactement 3 utilisées (zéro double comptage), 97 restantes
    const subReg = (
      await (
        await getSubscription(
          req(`/api/v1/restaurants/${r3.id}/subscription`, { cookie: ownerC.cookie }),
          { params: Promise.resolve({ restaurantId: r3.id }) },
        )
      ).json()
    ).data;
    expect(subReg.subscription.state).toBe("active");
    expect(subReg.usage.reservationsUsed).toBe(3);
    expect(subReg.usage.reservationsRemaining).toBe(97);

    // Simule 97 consommations supplémentaires sur ce même cycle (= 100/100) -> la 101e doit échouer 422 STARTER_QUOTA_EXCEEDED
    const mc3 = await migratorPool.connect();
    try {
      await mc3.query("BEGIN");
      await mc3.query("SELECT set_config('app.tenant_id', $1, true)", [r3.id]);
      const anyResId = (
        await mc3.query<{ id: string }>(`SELECT id FROM reservations WHERE restaurant_id = $1 LIMIT 1`, [r3.id])
      ).rows[0]!.id;
      for (let k = 0; k < 97; k += 1) {
        await mc3.query(
          `INSERT INTO quota_ledger (restaurant_id, reservation_id, cycle_key, subscription_cycle_id, entry_kind, units, idempotency_key)
           VALUES ($1, $2, $3, $4, 'consume', 1, $5)`,
          [r3.id, anyResId, expectedNextCycleKey, activeStarterCycleId, `fill:${k}:${runId}`],
        );
      }
      await mc3.query("COMMIT");
    } finally {
      mc3.release();
    }

    const quota101 = await staffCreateResPost(
      req(`/api/v1/restaurants/${r3.id}/reservations`, {
        method: "POST",
        cookie: ownerC.cookie,
        headers: { "idempotency-key": `l07-quota-101-${runId}` },
        body: {
          name: "Client 101 Refusé",
          phone: "+2250705599101",
          partySize: 2,
          startsAt: futureSlotIso(4, 18, 0),
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(quota101.status).toBe(422);
    expect((await quota101.json()).error.code).toBe("STARTER_QUOTA_EXCEEDED");

    // DEC-026 / DEC-048 : cycle futur prépayé Pro activé automatiquement à l'échéance du cycle Starter -> débloque 2e zone !
    const mc4 = await migratorPool.connect();
    try {
      await mc4.query("BEGIN");
      await mc4.query("SELECT set_config('app.tenant_id', $1, true)", [r3.id]);
      const endedAt = new Date(Date.now() - 10 * 60 * 1000);
      const futureEnd = new Date(endedAt.getTime() + 31 * 24 * 60 * 60 * 1000);

      await mc4.query(
        `UPDATE subscription_cycles SET ends_at = $2::timestamptz WHERE restaurant_id = $1 AND id = $3`,
        [r3.id, endedAt.toISOString(), activeStarterCycleId],
      );

      const prepaidId = (
        await mc4.query<{ id: string }>(
          `INSERT INTO subscription_cycles (
             restaurant_id, subscription_id, plan_version_id, plan_code,
             cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
           )
           VALUES ($1, $2, $3, 'pro', $4, $5::timestamptz, $6::timestamptz, 'prepaid_future', now(), true)
           RETURNING id`,
          [
            r3.id,
            subId,
            PLAN_VERSION_IDS_V1.pro,
            formatUtcCycleKey(endedAt),
            endedAt.toISOString(),
            futureEnd.toISOString(),
          ],
        )
      ).rows[0]!.id;

      await mc4.query(
        `UPDATE subscriptions SET next_prepaid_cycle_id = $2 WHERE restaurant_id = $1`,
        [r3.id, prepaidId],
      );
      await mc4.query("COMMIT");
    } finally {
      mc4.release();
    }

    // L'appel POST /zones déclenche inline l'activation du cycle futur prépayé Pro -> 2e zone autorisée (201) !
    const zoneAfterPrepaid = await createZonePost(
      req(`/api/v1/restaurants/${r3.id}/zones`, {
        method: "POST",
        cookie: ownerC.cookie,
        body: { name: "Terrasse Pro Prépayée", isActive: true, sortOrder: 2 },
      }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(zoneAfterPrepaid.status).toBe(201);

    // PLAN-007 (DEC-017) : grâce 72h expirée -> bascule inline en restricted
    const mc5 = await migratorPool.connect();
    try {
      await mc5.query("BEGIN");
      await mc5.query("SELECT set_config('app.tenant_id', $1, true)", [r3.id]);
      const curCycleId = (
        await mc5.query<{ current_cycle_id: string }>(
          `SELECT current_cycle_id FROM subscriptions WHERE restaurant_id = $1`,
          [r3.id],
        )
      ).rows[0]!.current_cycle_id;
      await mc5.query(
        `UPDATE subscription_cycles
         SET starts_at = now() - interval '35 days',
             ends_at = now() - interval '80 hours',
             grace_ends_at = now() - interval '8 hours',
             paid_state = 'grace'
         WHERE restaurant_id = $1 AND id = $2`,
        [r3.id, curCycleId],
      );
      await mc5.query(
        `UPDATE subscriptions SET state = 'grace', payment_status = 'grace' WHERE restaurant_id = $1`,
        [r3.id],
      );
      await mc5.query("COMMIT");
    } finally {
      mc5.release();
    }

    const blockedAfterGrace = await staffCreateResPost(
      req(`/api/v1/restaurants/${r3.id}/reservations`, {
        method: "POST",
        cookie: ownerC.cookie,
        headers: { "idempotency-key": `l07-post-grace-${runId}` },
        body: {
          name: "Client Post Grâce",
          phone: "+2250705599200",
          partySize: 2,
          startsAt: futureSlotIso(5, 19, 0),
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: r3.id }) },
    );
    expect(blockedAfterGrace.status).toBe(422);

    const subPostGrace = (
      await (
        await getSubscription(
          req(`/api/v1/restaurants/${r3.id}/subscription`, { cookie: ownerC.cookie }),
          { params: Promise.resolve({ restaurantId: r3.id }) },
        )
      ).json()
    ).data;
    expect(subPostGrace.subscription.state).toBe("restricted");
    expect(subPostGrace.subscription.paymentStatus).toBe("unpaid");
    expect(subPostGrace.effectiveAccess.canCreateNewReservations).toBe(false);
    expect(subPostGrace.effectiveAccess.canManageExistingReservations).toBe(true);
  });
});
