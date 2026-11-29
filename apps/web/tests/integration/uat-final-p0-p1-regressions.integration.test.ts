import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as acceptHeaderPost } from "../../src/app/api/v1/invitations/accept/route";
import { POST as previewInvitePost } from "../../src/app/api/v1/invitations/preview/route";
import { GET as meGet } from "../../src/app/api/v1/me/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import {
  GET as publicAvailabilityGet,
  OPTIONS as publicAvailabilityOptions,
} from "../../src/app/api/v1/public/restaurants/[slug]/availability/route";
import {
  OPTIONS as publicResOptions,
  POST as publicResPost,
} from "../../src/app/api/v1/public/restaurants/[slug]/reservations/route";
import { GET as publicProfileGet } from "../../src/app/api/v1/public/restaurants/[slug]/route";
import { GET as widgetPolicyGet } from "../../src/app/api/v1/public/restaurants/[slug]/widget-policy/route";
import { POST as activatePost } from "../../src/app/api/v1/restaurants/[restaurantId]/activate/route";
import { GET as staffAvailabilityGet } from "../../src/app/api/v1/restaurants/[restaurantId]/availability/route";
import { POST as revokeInvitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/[invitationId]/revoke/route";
import { POST as createInvitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/route";
import { GET as membersGet } from "../../src/app/api/v1/restaurants/[restaurantId]/members/route";
import { GET as transferCurrentGet } from "../../src/app/api/v1/restaurants/[restaurantId]/ownership-transfers/current/route";
import { POST as completeResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/complete/route";
import { POST as noShowResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/no-show/route";
import { POST as staffCreateResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { GET as rolesGet } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { GET as subscriptionCyclesGet } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/cycles/route";
import { GET as subscriptionGet } from "../../src/app/api/v1/restaurants/[restaurantId]/subscription/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { getLocalEmailSimulator } from "../../src/lib/email-provider";
import { processDueNotificationOutbox } from "../../src/lib/notification-engine";
import {
  ReservationEngineError,
  createReservationInTransaction,
  hashRequestPayload,
  transitionReservationInTransaction,
} from "../../src/lib/reservation-engine";
import { SYSTEM_ROLE_IDS, createPgPool, withTenantTransaction } from "@ros/db";
import type { LocalEmailProviderPort } from "@ros/providers";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

function extractCookies(response: Response): string {
  const anyHeaders = response.headers as unknown as { getSetCookie?: () => string[] };
  const raw = anyHeaders.getSetCookie
    ? anyHeaders.getSetCookie()
    : [response.headers.get("set-cookie")].filter((v): v is string => Boolean(v));
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function makeReq(
  pathname: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.95",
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

describe("Correctifs Recette Finale UAT — Régressions PG16 (P0-1, P0-2, P1-3, P1-7, P2-7)", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 4);
  const appPool = createPgPool(APP_URL, 10);
  const runId = randomUUID().slice(0, 8);
  const password = "UatFinalFixesPassword#2026!";

  const createdUsers: string[] = [];
  const createdRests: string[] = [];

  beforeAll(() => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.APP_URL = "http://localhost:3000";
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.APP_ENV = "test";
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      for (const rid of createdRests) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await c.query(`DELETE FROM notification_attempts WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reminder_intents WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM notification_outbox WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM schedule_exceptions WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM invitations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
        await c.query("COMMIT");
      }
      for (const uid of createdUsers) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', '', true)");
        await c.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await c.query(`DELETE FROM user_active_contexts WHERE user_id = $1`, [uid]);
        await c.query(`DELETE FROM security_events WHERE user_id = $1`, [uid]);
        await c.query(`DELETE FROM memberships WHERE user_id = $1`, [uid]);
        await c.query(`DELETE FROM organizations WHERE created_by_user_id = $1`, [uid]);
        await c.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
        await c.query("COMMIT");
      }
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  async function signUp(email: string, name: string) {
    const res = await authPost(
      makeReq("/api/auth/sign-up/email", {
        method: "POST",
        body: { email, password, name },
      }),
    );
    expect(res.status).toBe(200);
    const userId = ((await res.json()) as { user: { id: string } }).user.id;
    createdUsers.push(userId);
    return { id: userId, email, cookie: extractCookies(res) };
  }

  async function setRestaurantStatus(
    restaurantId: string,
    status: "draft" | "active" | "suspended" | "closed",
  ) {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restaurantId]);
      await c.query(`UPDATE restaurants SET status = $2 WHERE id = $1`, [restaurantId, status]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  }

  it("P0-1 : bloque public & widget en draft/suspended/closed sans contournement API tout en préservant la préparation interne en draft", async () => {
    const owner = await signUp(`p01.owner.${runId}@example.test`, "Owner P0-1");

    const orgId = (
      (await (
        await createOrgPost(
          makeReq("/api/v1/organizations", {
            method: "POST",
            cookie: owner.cookie,
            body: { name: `Org P0-1 ${runId}` },
          }),
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const slug = `p01-draft-${runId}`;
    const restId = (
      (await (
        await createRestPost(
          makeReq(`/api/v1/organizations/${orgId}/restaurants`, {
            method: "POST",
            cookie: owner.cookie,
            body: { name: "Maquis Brouillon", slug, timezone: "Africa/Abidjan" },
          }),
          { params: Promise.resolve({ organizationId: orgId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdRests.push(restId);

    const targetDay = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
    const localDate = targetDay.toISOString().slice(0, 10);
    const weekday = targetDay.getUTCDay();

    // Préparation interne en statut draft : zones, tables, horaires, dispo staff & réservation interne autorisés
    const zRes = await createZonePost(
      makeReq(`/api/v1/restaurants/${restId}/zones`, {
        method: "POST",
        cookie: owner.cookie,
        body: { name: "Salle Principale" },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(zRes.status).toBe(201);
    const zoneId = ((await zRes.json()) as { data: { id: string } }).data.id;

    const tRes = await createTablePost(
      makeReq(`/api/v1/restaurants/${restId}/tables`, {
        method: "POST",
        cookie: owner.cookie,
        body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(tRes.status).toBe(201);

    const sRes = await putSchedules(
      makeReq(`/api/v1/restaurants/${restId}/schedules`, {
        method: "PUT",
        cookie: owner.cookie,
        body: {
          timezone: "Africa/Abidjan",
          confirmationMode: "auto",
          pendingTtlMinutes: 30,
          selfCancelCutoffHours: 2,
          services: [
            {
              weekday,
              serviceName: "Dîner",
              localStart: "19:00",
              localEnd: "23:00",
              durationMinutes: 90,
              slotStepMinutes: 15,
              isActive: true,
            },
          ],
          exceptions: [],
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(sRes.status).toBe(200);

    const staffAvail = await staffAvailabilityGet(
      makeReq(`/api/v1/restaurants/${restId}/availability?date=${localDate}&partySize=2`, {
        cookie: owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(staffAvail.status).toBe(200);

    const staffDraftBooking = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${restId}/reservations`, {
        method: "POST",
        cookie: owner.cookie,
        headers: { "idempotency-key": `p01-staff-draft-${runId}` },
        body: {
          name: "Test Interne Draft",
          phone: "+2250701111111",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(staffDraftBooking.status).toBe(201);

    // En statut draft : TOUS les endpoints publics & widget sont bloqués (0 fuite, 0 contournement)
    for (const status of ["draft"] as const) {
      expect(status).toBe("draft");
      expect(
        (await publicProfileGet(makeReq(`/api/v1/public/restaurants/${slug}`), {
          params: Promise.resolve({ slug }),
        })).status,
      ).toBe(404);
      expect(
        (await publicAvailabilityGet(
          makeReq(`/api/v1/public/restaurants/${slug}/availability?date=${localDate}&partySize=2`),
          { params: Promise.resolve({ slug }) },
        )).status,
      ).toBe(404);
      expect(
        (await publicAvailabilityOptions(
          makeReq(`/api/v1/public/restaurants/${slug}/availability`, {
            method: "OPTIONS",
            headers: { origin: "https://site-externe.ci" },
          }),
          { params: Promise.resolve({ slug }) },
        )).status,
      ).toBe(404);
      expect(
        (await widgetPolicyGet(makeReq(`/api/v1/public/restaurants/${slug}/widget-policy`), {
          params: Promise.resolve({ slug }),
        })).status,
      ).toBe(404);
      expect(
        (await publicResOptions(
          makeReq(`/api/v1/public/restaurants/${slug}/reservations`, {
            method: "OPTIONS",
            headers: { origin: "https://site-externe.ci" },
          }),
          { params: Promise.resolve({ slug }) },
        )).status,
      ).toBe(404);
      expect(
        (await publicResPost(
          makeReq(`/api/v1/public/restaurants/${slug}/reservations`, {
            method: "POST",
            headers: { "idempotency-key": `p01-pub-draft-${runId}` },
            body: {
              name: "Client Draft",
              phone: "+2250702222222",
              partySize: 2,
              startsAt: `${localDate}T21:00:00.000Z`,
              source: "public",
            },
          }),
          { params: Promise.resolve({ slug }) },
        )).status,
      ).toBe(404);

      // Défense en profondeur moteur transactionnel : appel direct createReservationInTransaction
      for (const directSource of ["public", "widget"] as const) {
        await expect(
          withTenantTransaction(appPool, restId, (client) =>
            createReservationInTransaction(client, {
              restaurantId: restId,
              actorUserId: null,
              actorKind: "guest",
              actorScope: `direct:${directSource}`,
              idempotencyKey: `direct-draft-${directSource}-${runId}`,
              requestHash: hashRequestPayload({ directSource }),
              startsAtUtc: new Date(`${localDate}T21:00:00.000Z`),
              partySize: 2,
              source: directSource,
              customer: { name: "Bypass Attempt", phone: "+2250703333333" },
            }),
          ),
        ).rejects.toSatisfy(
          (err: unknown) => err instanceof ReservationEngineError && err.status === 403,
        );
      }
    }

    // Activation officielle -> statut `active` : endpoints publics ouverts
    const actRes = await activatePost(
      makeReq(`/api/v1/restaurants/${restId}/activate`, {
        method: "POST",
        cookie: owner.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(actRes.status).toBe(200);

    expect(
      (await publicProfileGet(makeReq(`/api/v1/public/restaurants/${slug}`), {
        params: Promise.resolve({ slug }),
      })).status,
    ).toBe(200);
    expect(
      (await publicAvailabilityGet(
        makeReq(`/api/v1/public/restaurants/${slug}/availability?date=${localDate}&partySize=2`),
        { params: Promise.resolve({ slug }) },
      )).status,
    ).toBe(200);
    expect(
      (await widgetPolicyGet(makeReq(`/api/v1/public/restaurants/${slug}/widget-policy`), {
        params: Promise.resolve({ slug }),
      })).status,
    ).toBe(200);
    expect(
      (await publicResPost(
        makeReq(`/api/v1/public/restaurants/${slug}/reservations`, {
          method: "POST",
          headers: { "idempotency-key": `p01-pub-active-${runId}` },
          body: {
            name: "Client Actif",
            phone: "+2250704444444",
            partySize: 2,
            startsAt: `${localDate}T21:00:00.000Z`,
            source: "public",
          },
        }),
        { params: Promise.resolve({ slug }) },
      )).status,
    ).toBe(201);

    // Statuts `suspended` et `closed` : public, widget ET nouvelles réservations staff bloqués
    for (const blockedStatus of ["suspended", "closed"] as const) {
      await setRestaurantStatus(restId, blockedStatus);

      expect(
        (await publicProfileGet(makeReq(`/api/v1/public/restaurants/${slug}`), {
          params: Promise.resolve({ slug }),
        })).status,
      ).toBe(404);
      expect(
        (await publicAvailabilityGet(
          makeReq(`/api/v1/public/restaurants/${slug}/availability?date=${localDate}&partySize=2`),
          { params: Promise.resolve({ slug }) },
        )).status,
      ).toBe(404);
      expect(
        (await widgetPolicyGet(makeReq(`/api/v1/public/restaurants/${slug}/widget-policy`), {
          params: Promise.resolve({ slug }),
        })).status,
      ).toBe(404);
      expect(
        (await publicResPost(
          makeReq(`/api/v1/public/restaurants/${slug}/reservations`, {
            method: "POST",
            headers: { "idempotency-key": `p01-pub-${blockedStatus}-${runId}` },
            body: {
              name: "Client Bloqué",
              phone: "+2250705555555",
              partySize: 2,
              startsAt: `${localDate}T21:00:00.000Z`,
              source: "public",
            },
          }),
          { params: Promise.resolve({ slug }) },
        )).status,
      ).toBe(404);

      const staffBlocked = await staffCreateResPost(
        makeReq(`/api/v1/restaurants/${restId}/reservations`, {
          method: "POST",
          cookie: owner.cookie,
          headers: { "idempotency-key": `p01-staff-${blockedStatus}-${runId}` },
          body: {
            name: "Staff Bloqué",
            phone: "+2250705555556",
            partySize: 2,
            startsAt: `${localDate}T21:00:00.000Z`,
            source: "staff",
          },
        }),
        { params: Promise.resolve({ restaurantId: restId }) },
      );
      expect(staffBlocked.status).toBe(403);
    }
  });

  it("P0-2 & P2-7 : parcours invitation dédié (preview/accept par en-tête, expiré/révoqué/utilisé, bascule contexte, quota siège) + RBAC /me & /subscription", async () => {
    const owner = await signUp(`p02.owner.${runId}@example.test`, "Owner P0-2");
    const recep = await signUp(`p02.recep.${runId}@example.test`, "Réceptionniste P0-2");
    const manager = await signUp(`p02.mgr.${runId}@example.test`, "Manager P0-2");
    const thirdUser = await signUp(`p02.third.${runId}@example.test`, "Tiers P0-2");

    const orgId = (
      (await (
        await createOrgPost(
          makeReq("/api/v1/organizations", {
            method: "POST",
            cookie: owner.cookie,
            body: { name: `Org P0-2 ${runId}` },
          }),
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const restId = (
      (await (
        await createRestPost(
          makeReq(`/api/v1/organizations/${orgId}/restaurants`, {
            method: "POST",
            cookie: owner.cookie,
            body: { name: "La Perle Cocody", slug: `p02-perle-${runId}`, timezone: "Africa/Abidjan" },
          }),
          { params: Promise.resolve({ organizationId: orgId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdRests.push(restId);

    // 1. Invitation réceptionniste
    const invRecepRes = await createInvitePost(
      makeReq(`/api/v1/restaurants/${restId}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: recep.email, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(invRecepRes.status).toBe(201);
    const recepToken = ((await invRecepRes.json()) as { data: { acceptToken: string } }).data
      .acceptToken;

    // Preview anonyme via X-Invitation-Token : statut valide, destinataire masqué, jamais le jeton brut
    const prevAnonRes = await previewInvitePost(
      makeReq("/api/v1/invitations/preview", {
        method: "POST",
        headers: { "x-invitation-token": recepToken },
      }),
    );
    expect(prevAnonRes.status).toBe(200);
    expect(prevAnonRes.headers.get("cache-control")).toBe("no-store");
    const prevAnonText = await prevAnonRes.text();
    expect(prevAnonText).not.toContain(recepToken);
    expect(prevAnonText).not.toContain(recep.email);
    const prevAnon = JSON.parse(prevAnonText) as {
      data: { status: string; restaurantName: string; roleLabel: string; recipientMasked: string };
    };
    expect(prevAnon.data.status).toBe("valid");
    expect(prevAnon.data.restaurantName).toBe("La Perle Cocody");
    expect(prevAnon.data.recipientMasked).toContain("***@");

    // Mauvais compte connecté -> 403 FORBIDDEN
    const wrongAccept = await acceptHeaderPost(
      makeReq("/api/v1/invitations/accept", {
        method: "POST",
        cookie: thirdUser.cookie,
        headers: { "x-invitation-token": recepToken },
      }),
    );
    expect(wrongAccept.status).toBe(403);

    // Acceptation par la réceptionniste SANS créer son propre restaurant -> 200 + bascule contexte actif
    const okAccept = await acceptHeaderPost(
      makeReq("/api/v1/invitations/accept", {
        method: "POST",
        cookie: recep.cookie,
        headers: { "x-invitation-token": recepToken },
      }),
    );
    expect(okAccept.status).toBe(200);
    const okAcceptJson = (await okAccept.json()) as {
      data: { restaurantId: string; restaurantName: string; roleCode: string; status: string };
    };
    expect(okAcceptJson.data.restaurantId).toBe(restId);
    expect(okAcceptJson.data.restaurantName).toBe("La Perle Cocody");
    expect(okAcceptJson.data.roleCode).toBe("receptionist");

    // Rejeu du jeton déjà utilisé -> preview=already_used, accept=410 LINK_EXPIRED
    const prevUsed = (await (
      await previewInvitePost(
        makeReq("/api/v1/invitations/preview", {
          method: "POST",
          headers: { "x-invitation-token": recepToken },
        }),
      )
    ).json()) as { data: { status: string } };
    expect(prevUsed.data.status).toBe("already_used");

    const replayAccept = await acceptHeaderPost(
      makeReq("/api/v1/invitations/accept", {
        method: "POST",
        cookie: recep.cookie,
        headers: { "x-invitation-token": recepToken },
      }),
    );
    expect(replayAccept.status).toBe(410);

    // Invitation révoquée -> preview=revoked, accept=410
    const invRevokeCreate = await createInvitePost(
      makeReq(`/api/v1/restaurants/${restId}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: `revoked.${runId}@example.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(invRevokeCreate.status).toBe(201);
    const revokedData = ((await invRevokeCreate.json()) as {
      data: { id: string; acceptToken: string };
    }).data;

    expect(
      (
        await revokeInvitePost(
          makeReq(`/api/v1/restaurants/${restId}/invitations/${revokedData.id}/revoke`, {
            method: "POST",
            cookie: owner.cookie,
          }),
          { params: Promise.resolve({ restaurantId: restId, invitationId: revokedData.id }) },
        )
      ).status,
    ).toBe(200);

    const prevRevoked = (await (
      await previewInvitePost(
        makeReq("/api/v1/invitations/preview", {
          method: "POST",
          headers: { "x-invitation-token": revokedData.acceptToken },
        }),
      )
    ).json()) as { data: { status: string } };
    expect(prevRevoked.data.status).toBe("revoked");

    // Invitation expirée -> preview=expired, accept=410
    const invExpCreate = await createInvitePost(
      makeReq(`/api/v1/restaurants/${restId}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: thirdUser.email, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(invExpCreate.status).toBe(201);
    const expData = ((await invExpCreate.json()) as {
      data: { id: string; acceptToken: string };
    }).data;

    const cExp = await migratorPool.connect();
    try {
      await cExp.query("BEGIN");
      await cExp.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      await cExp.query(
        `UPDATE invitations SET expires_at = now() - interval '1 hour' WHERE id = $1`,
        [expData.id],
      );
      await cExp.query("COMMIT");
    } finally {
      cExp.release();
    }

    const prevExpired = (await (
      await previewInvitePost(
        makeReq("/api/v1/invitations/preview", {
          method: "POST",
          headers: { "x-invitation-token": expData.acceptToken },
        }),
      )
    ).json()) as { data: { status: string } };
    expect(prevExpired.data.status).toBe("expired");

    const accExpired = await acceptHeaderPost(
      makeReq("/api/v1/invitations/accept", {
        method: "POST",
        cookie: thirdUser.cookie,
        headers: { "x-invitation-token": expData.acceptToken },
      }),
    );
    expect(accExpired.status).toBe(410);

    // Jeton invalide -> preview=invalid, accept=410
    const prevInvalid = (await (
      await previewInvitePost(
        makeReq("/api/v1/invitations/preview", {
          method: "POST",
          headers: { "x-invitation-token": "f".repeat(64) },
        }),
      )
    ).json()) as { data: { status: string } };
    expect(prevInvalid.data.status).toBe("invalid");

    // Respect du quota sièges à l'acceptation même après descente Pro -> Starter (2 sièges déjà actifs : owner + recep)
    const invMgrRes = await createInvitePost(
      makeReq(`/api/v1/restaurants/${restId}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: manager.email, roleId: SYSTEM_ROLE_IDS.manager },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(invMgrRes.status).toBe(201);
    const mgrToken = ((await invMgrRes.json()) as { data: { acceptToken: string } }).data
      .acceptToken;

    const cDown = await migratorPool.connect();
    try {
      await cDown.query("BEGIN");
      await cDown.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      await cDown.query(`UPDATE restaurants SET current_plan_code = 'starter' WHERE id = $1`, [
        restId,
      ]);
      await cDown.query("COMMIT");
    } finally {
      cDown.release();
    }

    const blockedBySeats = await acceptHeaderPost(
      makeReq("/api/v1/invitations/accept", {
        method: "POST",
        cookie: manager.cookie,
        headers: { "x-invitation-token": mgrToken },
      }),
    );
    expect(blockedBySeats.status).toBe(422);

    // Repasse en Pro -> le manager peut accepter
    const cPro = await migratorPool.connect();
    try {
      await cPro.query("BEGIN");
      await cPro.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      await cPro.query(`UPDATE restaurants SET current_plan_code = 'pro' WHERE id = $1`, [restId]);
      await cPro.query("COMMIT");
    } finally {
      cPro.release();
    }

    const okMgrAccept = await acceptHeaderPost(
      makeReq("/api/v1/invitations/accept", {
        method: "POST",
        cookie: manager.cookie,
        headers: { "x-invitation-token": mgrToken },
      }),
    );
    expect(okMgrAccept.status).toBe(200);

    // P2-7 : Vérification permissions effectives dans /api/v1/me & contrôle serveur strict
    const recepMe = ((await (await meGet(makeReq("/api/v1/me", { cookie: recep.cookie }))).json()) as {
      data: {
        activeRestaurantId: string;
        restaurants: Array<{ id: string; permissions: string[]; isPrimaryOwner: boolean }>;
      };
    }).data;
    expect(recepMe.activeRestaurantId).toBe(restId);
    const recepPerms = recepMe.restaurants[0]!.permissions;
    expect(recepPerms).toContain("reservation:read");
    expect(recepPerms).not.toContain("member:read");
    expect(recepPerms).not.toContain("role:read");
    expect(recepPerms).not.toContain("billing:change");

    // Contrôles serveur stricts pour la réceptionniste -> 403 sur toutes les pages admin
    expect(
      (
        await subscriptionGet(
          makeReq(`/api/v1/restaurants/${restId}/subscription`, { cookie: recep.cookie }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await membersGet(makeReq(`/api/v1/restaurants/${restId}/members`, { cookie: recep.cookie }), {
          params: Promise.resolve({ restaurantId: restId }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await rolesGet(makeReq(`/api/v1/restaurants/${restId}/roles`, { cookie: recep.cookie }), {
          params: Promise.resolve({ restaurantId: restId }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await transferCurrentGet(
          makeReq(`/api/v1/restaurants/${restId}/ownership-transfers/current`, {
            cookie: recep.cookie,
          }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).status,
    ).toBe(403);

    // Manager conserve lecture /subscription (canChangeBilling=false) mais 403 sur /subscription/cycles
    const mgrSubRes = await subscriptionGet(
      makeReq(`/api/v1/restaurants/${restId}/subscription`, { cookie: manager.cookie }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(mgrSubRes.status).toBe(200);
    expect(
      ((await mgrSubRes.json()) as { data: { permissions: { canChangeBilling: boolean } } }).data
        .permissions.canChangeBilling,
    ).toBe(false);
    expect(
      (
        await subscriptionCyclesGet(
          makeReq(`/api/v1/restaurants/${restId}/subscription/cycles`, { cookie: manager.cookie }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).status,
    ).toBe(403);
  });

  it("P1-3 & P1-7 : fenêtres de services chevauchantes + annulation des rappels sur completed/no_show & résistance aux courses concurrentes", async () => {
    const owner = await signUp(`p13.owner.${runId}@example.test`, "Owner P1-3/P1-7");

    const orgId = (
      (await (
        await createOrgPost(
          makeReq("/api/v1/organizations", {
            method: "POST",
            cookie: owner.cookie,
            body: { name: `Org P13 ${runId}` },
          }),
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const slug = `p13-overlap-${runId}`;
    const restId = (
      (await (
        await createRestPost(
          makeReq(`/api/v1/organizations/${orgId}/restaurants`, {
            method: "POST",
            cookie: owner.cookie,
            body: { name: "Lounge Abidjan", slug, timezone: "Africa/Abidjan" },
          }),
          { params: Promise.resolve({ organizationId: orgId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdRests.push(restId);

    const zRes = await createZonePost(
      makeReq(`/api/v1/restaurants/${restId}/zones`, {
        method: "POST",
        cookie: owner.cookie,
        body: { name: "Terrasse" },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    const zoneId = ((await zRes.json()) as { data: { id: string } }).data.id;

    // 1 seule table pour vérifier l'anti-surbooking sur les fenêtres chevauchantes
    await createTablePost(
      makeReq(`/api/v1/restaurants/${restId}/tables`, {
        method: "POST",
        cookie: owner.cookie,
        body: { zoneId, label: "L01", minCapacity: 1, maxCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );

    const targetDay = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    const localDate = targetDay.toISOString().slice(0, 10);
    const weekday = targetDay.getUTCDay();

    const schedRes = await putSchedules(
      makeReq(`/api/v1/restaurants/${restId}/schedules`, {
        method: "PUT",
        cookie: owner.cookie,
        body: {
          timezone: "Africa/Abidjan",
          confirmationMode: "auto",
          pendingTtlMinutes: 30,
          selfCancelCutoffHours: 2,
          services: [
            {
              weekday,
              serviceName: "Dîner",
              localStart: "18:30",
              localEnd: "23:00",
              durationMinutes: 120,
              slotStepMinutes: 15,
              isActive: true,
            },
            {
              weekday,
              serviceName: "Soirée Lounge",
              localStart: "22:00",
              localEnd: "01:00",
              durationMinutes: 90,
              slotStepMinutes: 15,
              isActive: true,
            },
          ],
          exceptions: [],
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(schedRes.status).toBe(200);

    // Active l'établissement
    expect(
      (
        await activatePost(
          makeReq(`/api/v1/restaurants/${restId}/activate`, {
            method: "POST",
            cookie: owner.cookie,
            body: {},
          }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).status,
    ).toBe(200);

    // P1-3 : Réservation publique à 22:00 -> doit choisir Soirée Lounge (90 min) au lieu d'échouer RES-003 sur Dîner (120 min)
    const overlapBook = await publicResPost(
      makeReq(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `p13-overlap-ok-${runId}` },
        body: {
          name: "Awa Lounge",
          phone: "+2250708091011",
          email: `awa.lounge.${runId}@example.test`,
          partySize: 2,
          startsAt: `${localDate}T22:00:00.000Z`,
          source: "public",
        },
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(overlapBook.status).toBe(201);
    const overlapJson = (await overlapBook.json()) as {
      data: { serviceName: string; durationMinutes: number };
    };
    expect(overlapJson.data.serviceName).toBe("Soirée Lounge");
    expect(overlapJson.data.durationMinutes).toBe(90);

    // Anti-surbooking préservé sur la même table unique au même créneau -> 409
    const overlapConflict = await publicResPost(
      makeReq(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `p13-overlap-conflict-${runId}` },
        body: {
          name: "Second Client",
          phone: "+2250708091012",
          partySize: 2,
          startsAt: `${localDate}T22:00:00.000Z`,
          source: "public",
        },
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(overlapConflict.status).toBe(409);

    // Ajoute 2 tables supplémentaires pour les 3 scénarios P1-7
    await createTablePost(
      makeReq(`/api/v1/restaurants/${restId}/tables`, {
        method: "POST",
        cookie: owner.cookie,
        body: { zoneId, label: "L02", minCapacity: 1, maxCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    await createTablePost(
      makeReq(`/api/v1/restaurants/${restId}/tables`, {
        method: "POST",
        cookie: owner.cookie,
        body: { zoneId, label: "L03", minCapacity: 1, maxCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );

    // P1-7a : Réservation confirmée -> rappel planifié -> passage `completed` annule rappel & outbox
    const resCompleteCreate = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${restId}/reservations`, {
        method: "POST",
        cookie: owner.cookie,
        headers: { "idempotency-key": `p17-complete-${runId}` },
        body: {
          name: "Client Complete",
          email: `complete.${runId}@example.test`,
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(resCompleteCreate.status).toBe(201);
    const resComplete = ((await resCompleteCreate.json()) as {
      data: { reservation: { id: string; version: number } };
    }).data.reservation;

    expect(
      (
        await completeResPost(
          makeReq(`/api/v1/restaurants/${restId}/reservations/${resComplete.id}/complete`, {
            method: "POST",
            cookie: owner.cookie,
            body: { expectedVersion: resComplete.version },
          }),
          { params: Promise.resolve({ restaurantId: restId, reservationId: resComplete.id }) },
        )
      ).status,
    ).toBe(200);

    const completeCheck = await withTenantTransaction(appPool, restId, async (client) => {
      const ri = await client.query<{ state: string; last_error_code: string | null }>(
        `SELECT state, last_error_code FROM reminder_intents WHERE restaurant_id = $1 AND reservation_id = $2`,
        [restId, resComplete.id],
      );
      const ob = await client.query<{ state: string; last_error_code: string | null }>(
        `SELECT state, last_error_code FROM notification_outbox WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'`,
        [restId, resComplete.id],
      );
      return { ri: ri.rows[0], ob: ob.rows[0] };
    });
    expect(completeCheck.ri?.state).toBe("canceled");
    expect(completeCheck.ri?.last_error_code).toBe("reservation_completed");
    expect(completeCheck.ob?.state).toBe("canceled");

    // P1-7b : Réservation confirmée -> rappel planifié -> passage `no_show` annule rappel & outbox
    const resNoShowCreate = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${restId}/reservations`, {
        method: "POST",
        cookie: owner.cookie,
        headers: { "idempotency-key": `p17-noshow-${runId}` },
        body: {
          name: "Client NoShow",
          email: `noshow.${runId}@example.test`,
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(resNoShowCreate.status).toBe(201);
    const resNoShow = ((await resNoShowCreate.json()) as {
      data: { reservation: { id: string; version: number } };
    }).data.reservation;

    expect(
      (
        await noShowResPost(
          makeReq(`/api/v1/restaurants/${restId}/reservations/${resNoShow.id}/no-show`, {
            method: "POST",
            cookie: owner.cookie,
            body: { expectedVersion: resNoShow.version },
          }),
          { params: Promise.resolve({ restaurantId: restId, reservationId: resNoShow.id }) },
        )
      ).status,
    ).toBe(200);

    const noShowCheck = await withTenantTransaction(appPool, restId, async (client) => {
      const ri = await client.query<{ state: string; last_error_code: string | null }>(
        `SELECT state, last_error_code FROM reminder_intents WHERE restaurant_id = $1 AND reservation_id = $2`,
        [restId, resNoShow.id],
      );
      const ob = await client.query<{ state: string }>(
        `SELECT state FROM notification_outbox WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'`,
        [restId, resNoShow.id],
      );
      return { ri: ri.rows[0], ob: ob.rows[0] };
    });
    expect(noShowCheck.ri?.state).toBe("canceled");
    expect(noShowCheck.ri?.last_error_code).toBe("reservation_no_show");
    expect(noShowCheck.ob?.state).toBe("canceled");

    // P1-7c : Course concurrente : transition `no_show` survient PENDANT l'appel fournisseur en vol
    // (worker a déjà leasé le rappel et reçoit failed_confirmed) -> le rappel NE DOIT PAS redevenir `retry_scheduled` ni `scheduled` !
    const resRaceCreate = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${restId}/reservations`, {
        method: "POST",
        cookie: owner.cookie,
        headers: { "idempotency-key": `p17-race-${runId}` },
        body: {
          name: "Client Race",
          email: `race.${runId}@example.test`,
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(resRaceCreate.status).toBe(201);
    const resRace = ((await resRaceCreate.json()) as {
      data: { reservation: { id: string; version: number } };
    }).data.reservation;

    const reminderOutboxId = await withTenantTransaction(appPool, restId, async (client) => {
      const row = await client.query<{ id: string }>(
        `SELECT id FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'
         LIMIT 1`,
        [restId, resRace.id],
      );
      return row.rows[0]!.id;
    });

    const baseProvider = getLocalEmailSimulator();
    const raceProvider: LocalEmailProviderPort = {
      providerName: "local_email_simulator",
      isSimulator: true,
      send: (msg) => baseProvider.send(msg),
      async sendNotification() {
        // Simule la transition concurrente no_show exactement pendant l'appel réseau au fournisseur !
        await withTenantTransaction(
          appPool,
          restId,
          (client) =>
            transitionReservationInTransaction(client, {
              restaurantId: restId,
              reservationId: resRace.id,
              actorUserId: owner.id,
              actorKind: "staff",
              expectedVersion: resRace.version,
              targetState: "no_show",
            }),
          { userId: owner.id },
        );
        return {
          providerRef: `race-ref-${runId}`,
          deliveryOutcome: "failed_confirmed",
          status: "failed",
          errorCode: "SIMULATED_TRANSIENT_FAILURE",
        };
      },
      async fetchMessageStatus(providerRef: string) {
        return { providerRef, status: "failed_confirmed" };
      },
    };

    // Horloge simulée exactement à T-24h (avant service_start) pour rendre le rappel exigible
    const dueNow = new Date(new Date(`${localDate}T19:00:00.000Z`).getTime() - 23 * 60 * 60 * 1000);
    await processDueNotificationOutbox(appPool, {
      restaurantId: restId,
      outboxId: reminderOutboxId,
      nowUtc: dueNow,
      emailProvider: raceProvider,
    });

    const raceAfter = await withTenantTransaction(appPool, restId, async (client) => {
      const ri = await client.query<{ state: string }>(
        `SELECT state FROM reminder_intents WHERE restaurant_id = $1 AND reservation_id = $2`,
        [restId, resRace.id],
      );
      const ob = await client.query<{ state: string }>(
        `SELECT state FROM notification_outbox WHERE id = $1 AND restaurant_id = $2`,
        [reminderOutboxId, restId],
      );
      return { ri: ri.rows[0], ob: ob.rows[0] };
    });
    expect(raceAfter.ob?.state).toBe("canceled");
    expect(raceAfter.ri?.state).toBe("canceled");
  });
});
