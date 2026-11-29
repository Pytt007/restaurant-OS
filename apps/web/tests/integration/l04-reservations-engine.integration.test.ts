import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as publicCancelPost } from "../../src/app/api/v1/public/reservations/[reference]/cancel/route";
import { GET as publicGetRes } from "../../src/app/api/v1/public/reservations/[reference]/route";
import { POST as publicRecoveryPost } from "../../src/app/api/v1/public/reservations/recovery-requests/route";
import { POST as publicCreateResPost } from "../../src/app/api/v1/public/restaurants/[slug]/reservations/route";
import { POST as staffCancelPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/cancel/route";
import { POST as checkInPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/check-in/route";
import { POST as completePost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/complete/route";
import { POST as confirmPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/confirm/route";
import { POST as reassignPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/reassign/route";
import { POST as reissueLinkPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/reissue-link/route";
import { POST as rejectPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/reject/route";
import { GET as getReservation, PATCH as patchReservation } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/route";
import { POST as seatPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/seat/route";
import { GET as listReservations, POST as staffCreateResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { POST as createComboPost } from "../../src/app/api/v1/restaurants/[restaurantId]/table-combinations/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { transitionReservationInTransaction } from "../../src/lib/reservation-engine";
import { createPgPool, withTenantTransaction } from "@ros/db";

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
    "cf-connecting-ip": "196.47.128.90",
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

describe("L04 Recette officielle — RES-001..009, QUOTA-001..003, SEC-001, SEC-007..009, idempotence & passage minuit", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const appPool = createPgPool(APP_URL, 25);
  const runId = randomUUID().slice(0, 8);
  const password = "L04ReservationPassword#2026!";

  const createdUsers: string[] = [];
  const createdOrgs: string[] = [];
  const createdRests: string[] = [];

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

  async function setPlan(restaurantId: string, plan: "starter" | "pro" | "premium") {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restaurantId]);
      await c.query(
        `UPDATE restaurants SET current_plan_code = $2, status = 'active', activated_at = COALESCE(activated_at, now()) WHERE id = $1`,
        [restaurantId, plan],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  }

  async function getQuotaBalance(restaurantId: string): Promise<number> {
    return withTenantTransaction(appPool, restaurantId, async (client) => {
      const r = await client.query<{ total: number }>(
        `SELECT COALESCE(SUM(units), 0)::int AS total FROM quota_ledger WHERE restaurant_id = $1`,
        [restaurantId],
      );
      return r.rows[0]?.total ?? 0;
    });
  }

  it("RES-001 (20x concurrence), RES-002 (combinaison partielle), RES-003 (19h-23h), idempotence, passage minuit & SEC-001/007/008/009", async () => {
    const ownerA = await signUp(`l04.ownera.${runId}@example.test`, "Owner A", password);
    const ownerB = await signUp(`l04.ownerb.${runId}@example.test`, "Owner B", password);
    createdUsers.push(ownerA.id, ownerB.id);

    const orgId = (
      (await (
        await createOrgPost(
          req("/api/v1/organizations", {
            method: "POST",
            cookie: ownerA.cookie,
            body: { name: `Org L04 ${runId}` },
          }),
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdOrgs.push(orgId);

    const slug = `l04-maquis-${runId}`;
    const restId = (
      (await (
        await createRestaurantPost(
          req(`/api/v1/organizations/${orgId}/restaurants`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { name: "Maquis Cocody L04", slug, timezone: "Africa/Abidjan" },
          }),
          { params: Promise.resolve({ organizationId: orgId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdRests.push(restId);

    // Starter pour tester aussi l'absence de consommation de quota sur échec RES-001/RES-002
    await setPlan(restId, "starter");

    const zoneId = (
      (await (
        await createZonePost(
          req(`/api/v1/restaurants/${restId}/zones`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { name: "Salle" },
          }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    // 2 tables de 2 places + combinaison explicite T1+T2 = 4 places
    const t1Id = (
      (await (
        await createTablePost(
          req(`/api/v1/restaurants/${restId}/tables`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 2 },
          }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const t2Id = (
      (await (
        await createTablePost(
          req(`/api/v1/restaurants/${restId}/tables`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { zoneId, label: "T02", minCapacity: 1, maxCapacity: 2 },
          }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    await createComboPost(
      req(`/api/v1/restaurants/${restId}/table-combinations`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "T01 + T02", tableIds: [t1Id, t2Id], minCapacity: 3, totalCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );

    const dayObj = new Date(Date.now() + 12 * 24 * 60 * 60 * 1000);
    const localDate = dayObj.toISOString().slice(0, 10);
    const nextLocalDate = new Date(dayObj.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const weekday = dayObj.getUTCDay();

    const schedPut = await putSchedules(
      req(`/api/v1/restaurants/${restId}/schedules`, {
        method: "PUT",
        cookie: ownerA.cookie,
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
            {
              weekday,
              serviceName: "Nocturne",
              localStart: "23:00",
              localEnd: "02:00",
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
    expect(schedPut.status).toBe(200);

    // 1. RES-003 : 21:45 sur Dîner 19:00-23:00 (90min -> 23:15 > 23:00) REFUSÉ (422) ; 21:30 ADMIS (201)
    const lateSlot = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `res003-late-${runId}` },
        body: {
          name: "Client Tardif",
          phone: "+2250701111111",
          partySize: 2,
          startsAt: `${localDate}T21:45:00.000Z`,
          source: "public",
        },
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(lateSlot.status).toBe(422);

    // 2. Passage à minuit : 00:30 (J+1) appartient au service Nocturne 23:00->02:00 -> ADMIS (201)
    const midnightRes = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `midnight-${runId}` },
        body: {
          name: "Client Nocturne",
          phone: "+2250701111112",
          partySize: 2,
          startsAt: `${nextLocalDate}T00:30:00.000Z`,
          source: "public",
        },
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(midnightRes.status).toBe(201);

    // 3. Occupe T01 sur 19:00-20:30, puis teste RES-001 (20 requêtes simultanées sur la DERNIÈRE table T02!)
    const preOccupy = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `pre-t1-${runId}` },
        body: {
          name: "Client Pre T1",
          phone: "+2250702222221",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "public",
        },
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(preOccupy.status).toBe(201);

    // RES-002 : combinaison T1+T2 (4 couverts) alors que T1 est occupée -> 409, 0 allocation partielle, 0 quota consommé
    const balanceBeforeCombo = await getQuotaBalance(restId);
    const comboBlocked = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `res002-combo-${runId}` },
        body: {
          name: "Groupe 4 Bloqué",
          phone: "+2250702222229",
          partySize: 4,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "public",
        },
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(comboBlocked.status).toBe(409);
    expect(await getQuotaBalance(restId)).toBe(balanceBeforeCombo);

    // RES-001 : 20 demandes anonymes simultanées sur la DERNIÈRE table (T02) à 19:00
    const balanceBeforeRace = await getQuotaBalance(restId);
    const raceResponses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        publicCreateResPost(
          req(`/api/v1/public/restaurants/${slug}/reservations`, {
            method: "POST",
            headers: { "idempotency-key": `res001-race-${runId}-${i}` },
            body: {
              name: `Client Race ${i}`,
              phone: `+2250703333${String(i).padStart(3, "0")}`,
              partySize: 2,
              startsAt: `${localDate}T19:00:00.000Z`,
              source: "public",
            },
          }),
          { params: Promise.resolve({ slug }) },
        ),
      ),
    );
    const created201 = raceResponses.filter((r) => r.status === 201);
    const rejected409 = raceResponses.filter((r) => r.status === 409);
    expect(created201).toHaveLength(1);
    expect(rejected409).toHaveLength(19);
    // Exactement +1 unité Starter consommée (0 quota perdu sur les 19 échecs)
    expect(await getQuotaBalance(restId)).toBe(balanceBeforeRace + 1);

    // 4. Idempotence : même clé + même payload => 201 replay sans doublon ; payload différent => 409
    const idemKey = `idem-combo-${runId}`;
    const idemBody = {
      name: "Groupe 4 Libre",
      phone: "+2250704444444",
      partySize: 4,
      startsAt: `${localDate}T20:30:00.000Z`,
      source: "public" as const,
    };
    const firstCombo = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": idemKey },
        body: idemBody,
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(firstCombo.status).toBe(201);
    const firstJson = (await firstCombo.json()) as {
      data: { reservationReference: string; privateToken: string; idempotentReplay: boolean };
    };
    expect(firstJson.data.idempotentReplay).toBe(false);
    const balAfterFirst = await getQuotaBalance(restId);

    const replayCombo = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": idemKey },
        body: idemBody,
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(replayCombo.status).toBe(201);
    const replayJson = (await replayCombo.json()) as {
      data: { reservationReference: string; idempotentReplay: boolean; privateToken?: string };
    };
    expect(replayJson.data.reservationReference).toBe(firstJson.data.reservationReference);
    expect(replayJson.data.idempotentReplay).toBe(true);
    expect(replayJson.data.privateToken).toBeUndefined(); // Jamais stocké en clair en base
    expect(await getQuotaBalance(restId)).toBe(balAfterFirst); // Pas de double comptage

    const diffPayload = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${slug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": idemKey },
        body: { ...idemBody, partySize: 2 },
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(diffPayload.status).toBe(409);

    // 5. Consultation par lien privé + SEC-001 cross-tenant + SEC-007/008/009 récupération double preuve
    const ref = firstJson.data.reservationReference;
    const token1 = firstJson.data.privateToken;

    const getPubOk = await publicGetRes(
      req(`/api/v1/public/reservations/${ref}`, { headers: { "x-reservation-token": token1 } }),
      { params: Promise.resolve({ reference: ref }) },
    );
    expect(getPubOk.status).toBe(200);

    // Récupère l'ID staff de la réservation
    const staffList = (await (
      await listReservations(
        req(`/api/v1/restaurants/${restId}/reservations`, { cookie: ownerA.cookie }),
        { params: Promise.resolve({ restaurantId: restId }) },
      )
    ).json()) as { data: { reservations: Array<{ id: string; publicReference: string; version: number; tableLabels: string[] }> } };
    const targetRes = staffList.data.reservations.find((r) => r.publicReference === ref)!;
    expect(targetRes.tableLabels).toEqual(["T01", "T02"]); // Combinaison allouée

    // SEC-001 : ownerB (autre tenant) refusé 404
    const crossRead = await getReservation(
      req(`/api/v1/restaurants/${restId}/reservations/${targetRes.id}`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: targetRes.id }) },
    );
    expect(crossRead.status).toBe(404);

    // Demande publique de récupération générique (zéro révélation d'existence)
    const recExist = await publicRecoveryPost(
      req(`/api/v1/public/reservations/recovery-requests`, {
        method: "POST",
        body: { restaurantSlug: slug, channel: "phone", contactValue: "+2250704444444" },
      }),
    );
    const recUnknown = await publicRecoveryPost(
      req(`/api/v1/public/reservations/recovery-requests`, {
        method: "POST",
        body: { restaurantSlug: slug, channel: "phone", contactValue: "+2250799999999" },
      }),
    );
    expect(recExist.status).toBe(202);
    expect(recUnknown.status).toBe(202);
    expect(await recExist.json()).toMatchObject({ data: { accepted: true } });
    expect(await recUnknown.json()).toMatchObject({ data: { accepted: true } });

    // SEC-007 : réémission sans preuve secondaire ou avec canal perdu -> 403
    const sec007Denied = await reissueLinkPost(
      req(`/api/v1/restaurants/${restId}/reservations/${targetRes.id}/reissue-link`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `reissue-deny-${runId}` },
        body: {
          expectedVersion: targetRes.version,
          channel: "phone",
          originalChannelAccessible: true,
          channelVerified: true,
          secondaryProofVerified: false,
          secondaryProofSummary: "Aucune preuve",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: targetRes.id }) },
    );
    expect(sec007Denied.status).toBe(403);

    // SEC-008 & SEC-009 : 2 réémissions concurrentes -> 1 seule réussit, ancien token = 410 immédiat, 1 seul actif en base
    const [re1, re2] = await Promise.all([
      reissueLinkPost(
        req(`/api/v1/restaurants/${restId}/reservations/${targetRes.id}/reissue-link`, {
          method: "POST",
          cookie: ownerA.cookie,
          headers: { "idempotency-key": `reissue-race-1-${runId}` },
          body: {
            expectedVersion: targetRes.version,
            channel: "phone",
            originalChannelAccessible: true,
            channelVerified: true,
            secondaryProofVerified: true,
            secondaryProofSummary: "Heure exacte + nombre de couverts confirmés",
          },
        }),
        { params: Promise.resolve({ restaurantId: restId, reservationId: targetRes.id }) },
      ),
      reissueLinkPost(
        req(`/api/v1/restaurants/${restId}/reservations/${targetRes.id}/reissue-link`, {
          method: "POST",
          cookie: ownerA.cookie,
          headers: { "idempotency-key": `reissue-race-2-${runId}` },
          body: {
            expectedVersion: targetRes.version,
            channel: "phone",
            originalChannelAccessible: true,
            channelVerified: true,
            secondaryProofVerified: true,
            secondaryProofSummary: "Heure exacte + nombre de couverts confirmés",
          },
        }),
        { params: Promise.resolve({ restaurantId: restId, reservationId: targetRes.id }) },
      ),
    ]);
    expect([re1.status, re2.status].sort()).toEqual([200, 409]);
    const winnerReissue = re1.status === 200 ? re1 : re2;
    const token2 = ((await winnerReissue.json()) as { data: { privateToken: string } }).data.privateToken;

    // Ancien token immédiatement 410 LINK_EXPIRED (SEC-008)
    const oldTokenCheck = await publicGetRes(
      req(`/api/v1/public/reservations/${ref}`, { headers: { "x-reservation-token": token1 } }),
      { params: Promise.resolve({ reference: ref }) },
    );
    expect(oldTokenCheck.status).toBe(410);

    // Nouveau token valide 200
    const newTokenCheck = await publicGetRes(
      req(`/api/v1/public/reservations/${ref}`, { headers: { "x-reservation-token": token2 } }),
      { params: Promise.resolve({ reference: ref }) },
    );
    expect(newTokenCheck.status).toBe(200);

    // Annulation autonome via nouveau lien privé (QUOTA-003 : libère tables, garde unité Starter consommée!)
    const balBeforeCancel = await getQuotaBalance(restId);
    const pubCancel = await publicCancelPost(
      req(`/api/v1/public/reservations/${ref}/cancel`, {
        method: "POST",
        headers: { "x-reservation-token": token2 },
        body: { reason: "Changement de programme" },
      }),
      { params: Promise.resolve({ reference: ref }) },
    );
    expect(pubCancel.status).toBe(200);
    expect(await getQuotaBalance(restId)).toBe(balBeforeCancel); // QUOTA-003 : unité conservée !
  });

  it("QUOTA-001 (Starter 99/100 concurrence), QUOTA-002 (pending reject/expire), RES-004..009 (seuil T-2h, pending expiry, inline cleanup, expectedVersion & cycle de vie)", async () => {
    const owner = await signUp(`l04.quota.${runId}@example.test`, "Owner Starter", password);
    createdUsers.push(owner.id);

    const orgId = (
      (await (
        await createOrgPost(
          req("/api/v1/organizations", {
            method: "POST",
            cookie: owner.cookie,
            body: { name: `Org Quota ${runId}` },
          }),
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdOrgs.push(orgId);

    const slug = `l04-starter-${runId}`;
    const restId = (
      (await (
        await createRestaurantPost(
          req(`/api/v1/organizations/${orgId}/restaurants`, {
            method: "POST",
            cookie: owner.cookie,
            body: { name: "Starter Café", slug, timezone: "Africa/Abidjan" },
          }),
          { params: Promise.resolve({ organizationId: orgId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdRests.push(restId);
    await setPlan(restId, "starter");

    const zoneId = (
      (await (
        await createZonePost(
          req(`/api/v1/restaurants/${restId}/zones`, {
            method: "POST",
            cookie: owner.cookie,
            body: { name: "Salle Unique" },
          }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const t1Id = (
      (await (
        await createTablePost(
          req(`/api/v1/restaurants/${restId}/tables`, {
            method: "POST",
            cookie: owner.cookie,
            body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4 },
          }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const t2Id = (
      (await (
        await createTablePost(
          req(`/api/v1/restaurants/${restId}/tables`, {
            method: "POST",
            cookie: owner.cookie,
            body: { zoneId, label: "T02", minCapacity: 1, maxCapacity: 4 },
          }),
          { params: Promise.resolve({ restaurantId: restId }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const dayObj = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    const localDate = dayObj.toISOString().slice(0, 10);
    const weekday = dayObj.getUTCDay();

    // Active le mode `manual` (pending TTL 30 min, cutoff 2h)
    await putSchedules(
      req(`/api/v1/restaurants/${restId}/schedules`, {
        method: "PUT",
        cookie: owner.cookie,
        body: {
          timezone: "Africa/Abidjan",
          confirmationMode: "manual",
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

    // 1. Crée une pending -> rejette (QUOTA-002 : solde revient à 0!)
    const p1Res = await staffCreateResPost(
      req(`/api/v1/restaurants/${restId}/reservations`, {
        method: "POST",
        cookie: owner.cookie,
        headers: { "idempotency-key": `p1-${runId}` },
        body: {
          name: "Pending Reject",
          phone: "+2250705555551",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(p1Res.status).toBe(201);
    const p1 = ((await p1Res.json()) as { data: { reservation: { id: string; state: string; version: number } } }).data.reservation;
    expect(p1.state).toBe("pending");
    expect(await getQuotaBalance(restId)).toBe(1);

    const rejRes = await rejectPost(
      req(`/api/v1/restaurants/${restId}/reservations/${p1.id}/reject`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: p1.version, reason: "Complet" },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: p1.id }) },
    );
    expect(rejRes.status).toBe(200);
    expect(await getQuotaBalance(restId)).toBe(0); // QUOTA-002 libéré !

    // 2. RES-007 & RES-008 : pending expiré (simulate expires_at <= now) -> confirmation refusée (422), nouvelle réservation nettoie inline et réussit
    const p2Res = await staffCreateResPost(
      req(`/api/v1/restaurants/${restId}/reservations`, {
        method: "POST",
        cookie: owner.cookie,
        headers: { "idempotency-key": `p2-${runId}` },
        body: {
          name: "Pending Expire",
          phone: "+2250705555552",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    const p2 = ((await p2Res.json()) as { data: { reservation: { id: string; version: number } } }).data.reservation;

    // Recule expires_at dans le passé pour simuler un cron retardé (RES-007 / RES-008)
    const cExp = await migratorPool.connect();
    try {
      await cExp.query("BEGIN");
      await cExp.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      await cExp.query(`UPDATE reservations SET expires_at = now() - interval '1 second' WHERE id = $1`, [p2.id]);
      await cExp.query("COMMIT");
    } finally {
      cExp.release();
    }

    // Confirmation à/après expires_at refusée (422) et la pending est nettoyée en `expired` (quota revient à 0!)
    const confirmExpired = await confirmPost(
      req(`/api/v1/restaurants/${restId}/reservations/${p2.id}/confirm`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: p2.version },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: p2.id }) },
    );
    expect(confirmExpired.status).toBe(422);

    // RES-008 : une nouvelle réservation sur T01 19:00 nettoie inline l'expirée et réussit (201)
    const afterExp = await staffCreateResPost(
      req(`/api/v1/restaurants/${restId}/reservations`, {
        method: "POST",
        cookie: owner.cookie,
        headers: { "idempotency-key": `after-exp-${runId}` },
        body: {
          name: "Client Après Expiry",
          phone: "+2250705555553",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          preferredTableId: t1Id,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(afterExp.status).toBe(201);
    const rActive = ((await afterExp.json()) as { data: { reservation: { id: string; version: number } } }).data.reservation;
    expect(await getQuotaBalance(restId)).toBe(1); // L'expirée a bien libéré son unité !

    // Confirme rActive -> version = 2, quota toujours 1 (zéro double comptage!)
    const confOk = await confirmPost(
      req(`/api/v1/restaurants/${restId}/reservations/${rActive.id}/confirm`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: rActive.version },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: rActive.id }) },
    );
    expect(confOk.status).toBe(200);
    expect(await getQuotaBalance(restId)).toBe(1);

    // 3. RES-009 : modifications concurrentes expectedVersion + préservation ancien hold sur échec réaffectation
    const [mod1, mod2] = await Promise.all([
      patchReservation(
        req(`/api/v1/restaurants/${restId}/reservations/${rActive.id}`, {
          method: "PATCH",
          cookie: owner.cookie,
          body: { expectedVersion: 2, notes: "Note A" },
        }),
        { params: Promise.resolve({ restaurantId: restId, reservationId: rActive.id }) },
      ),
      patchReservation(
        req(`/api/v1/restaurants/${restId}/reservations/${rActive.id}`, {
          method: "PATCH",
          cookie: owner.cookie,
          body: { expectedVersion: 2, notes: "Note B" },
        }),
        { params: Promise.resolve({ restaurantId: restId, reservationId: rActive.id }) },
      ),
    ]);
    expect([mod1.status, mod2.status].sort()).toEqual([200, 409]);

    // Réaffectation vers T02 libre réussit (version 3 -> 4), puis check-in -> seat -> complete
    const reass = await reassignPost(
      req(`/api/v1/restaurants/${restId}/reservations/${rActive.id}/reassign`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: 3, tableId: t2Id },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: rActive.id }) },
    );
    expect(reass.status).toBe(200);

    const ci = await checkInPost(
      req(`/api/v1/restaurants/${restId}/reservations/${rActive.id}/check-in`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: rActive.id }) },
    );
    expect(ci.status).toBe(200);

    const st = await seatPost(
      req(`/api/v1/restaurants/${restId}/reservations/${rActive.id}/seat`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: 5 },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: rActive.id }) },
    );
    expect(st.status).toBe(200);

    const comp = await completePost(
      req(`/api/v1/restaurants/${restId}/reservations/${rActive.id}/complete`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: 6 },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: rActive.id }) },
    );
    expect(comp.status).toBe(200);

    // 4. RES-004 & RES-005 en transaction réelle PostgreSQL (seuil exact 18:00:00.000 vs 18:00:00.001)
    const rCutoffRes = await staffCreateResPost(
      req(`/api/v1/restaurants/${restId}/reservations`, {
        method: "POST",
        cookie: owner.cookie,
        headers: { "idempotency-key": `cutoff-${runId}` },
        body: {
          name: "Client Cutoff",
          phone: "+2250705555559",
          partySize: 2,
          startsAt: `${localDate}T20:00:00.000Z`,
          source: "staff",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(rCutoffRes.status).toBe(201);
    const rCutoff = ((await rCutoffRes.json()) as { data: { reservation: { id: string; version: number } } })
      .data.reservation;

    // On confirme la réservation pour tester le cutoff client sur une réservation confirmée (hors pending TTL)
    const rCutoffConfirm = await confirmPost(
      req(`/api/v1/restaurants/${restId}/reservations/${rCutoff.id}/confirm`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: rCutoff.version },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: rCutoff.id }) },
    );
    expect(rCutoffConfirm.status).toBe(200);

    // À 18:00:00.001 (+1 ms après T-2h) : REFUSÉ pour délai dépassé (RES-005)
    await expect(
      withTenantTransaction(appPool, restId, async (client) =>
        transitionReservationInTransaction(client, {
          restaurantId: restId,
          reservationId: rCutoff.id,
          targetState: "canceled",
          actorUserId: null,
          actorKind: "guest",
          nowUtc: new Date(`${localDate}T18:00:00.001Z`),
        }),
      ),
    ).rejects.toThrow(/délai d'annulation autonome dépassé/i);

    // À 18:00:00.000 (exactement T-2h) : ACCEPTÉ (RES-004)
    const canceledAtCutoff = await withTenantTransaction(appPool, restId, async (client) =>
      transitionReservationInTransaction(client, {
        restaurantId: restId,
        reservationId: rCutoff.id,
        targetState: "canceled",
        actorUserId: null,
        actorKind: "guest",
        nowUtc: new Date(`${localDate}T18:00:00.000Z`),
      }),
    );
    expect(canceledAtCutoff.state).toBe("canceled");

    // 5. QUOTA-001 : Starter à 99/100 + 2 demandes simultanées -> exactement 1 créée (201) et 1 refusée (422), solde <= 100 !
    const currentBal = await getQuotaBalance(restId); // 2 unités actuellement
    const needed = 99 - currentBal;
    const cycleKey = new Date().toISOString().slice(0, 8) + "01";
    const cSeed = await migratorPool.connect();
    try {
      await cSeed.query("BEGIN");
      await cSeed.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      for (let i = 0; i < needed; i += 1) {
        await cSeed.query(
          `INSERT INTO quota_ledger (restaurant_id, reservation_id, cycle_key, entry_kind, units, idempotency_key)
           VALUES ($1, $2, $3, 'consume', 1, $4)`,
          [restId, rActive.id, cycleKey, `seed-quota-${runId}-${i}`],
        );
      }
      await cSeed.query("COMMIT");
    } finally {
      cSeed.release();
    }
    expect(await getQuotaBalance(restId)).toBe(99);

    const [q1, q2] = await Promise.all([
      staffCreateResPost(
        req(`/api/v1/restaurants/${restId}/reservations`, {
          method: "POST",
          cookie: owner.cookie,
          headers: { "idempotency-key": `quota-race-1-${runId}` },
          body: {
            name: "Quota Race 1",
            phone: "+2250706666661",
            partySize: 2,
            startsAt: `${localDate}T21:00:00.000Z`,
            source: "staff",
          },
        }),
        { params: Promise.resolve({ restaurantId: restId }) },
      ),
      staffCreateResPost(
        req(`/api/v1/restaurants/${restId}/reservations`, {
          method: "POST",
          cookie: owner.cookie,
          headers: { "idempotency-key": `quota-race-2-${runId}` },
          body: {
            name: "Quota Race 2",
            phone: "+2250706666662",
            partySize: 2,
            startsAt: `${localDate}T21:00:00.000Z`,
            source: "staff",
          },
        }),
        { params: Promise.resolve({ restaurantId: restId }) },
      ),
    ]);
    expect([q1.status, q2.status].sort()).toEqual([201, 422]);
    expect(await getQuotaBalance(restId)).toBe(100);

    // Vérifie qu'une annulation staff sur la 100e ne redescend pas le quota (QUOTA-003)
    const winnerQ = q1.status === 201 ? q1 : q2;
    const r100 = ((await winnerQ.json()) as { data: { reservation: { id: string; version: number } } }).data.reservation;
    const cancel100 = await staffCancelPost(
      req(`/api/v1/restaurants/${restId}/reservations/${r100.id}/cancel`, {
        method: "POST",
        cookie: owner.cookie,
        body: { expectedVersion: r100.version },
      }),
      { params: Promise.resolve({ restaurantId: restId, reservationId: r100.id }) },
    );
    expect(cancel100.status).toBe(200);
    expect(await getQuotaBalance(restId)).toBe(100);
  });
});
