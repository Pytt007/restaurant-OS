import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as acceptHeaderPost } from "../../src/app/api/v1/invitations/accept/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { GET as publicManageGet } from "../../src/app/api/v1/public/reservations/[reference]/route";
import { POST as activatePost } from "../../src/app/api/v1/restaurants/[restaurantId]/activate/route";
import { GET as auditEventsGet } from "../../src/app/api/v1/restaurants/[restaurantId]/audit/route";
import { GET as staffAvailabilityGet } from "../../src/app/api/v1/restaurants/[restaurantId]/availability/route";
import { POST as createInvitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/route";
import { POST as cancelResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/cancel/route";
import { POST as checkInResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/check-in/route";
import { POST as completeResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/complete/route";
import { POST as noShowResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/no-show/route";
import { POST as reassignResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/reassign/route";
import { POST as rescheduleResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/reschedule/route";
import {
  GET as getResDetail,
  PATCH as patchRes,
} from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/route";
import { POST as seatResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/seat/route";
import { POST as staffCreateResPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { POST as createRolePost } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { PATCH as patchTable } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/[tableId]/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { getLocalEmailSimulator } from "../../src/lib/email-provider";
import { processDueNotificationOutbox } from "../../src/lib/notification-engine";
import { SYSTEM_ROLE_IDS, createPgPool, withTenantTransaction } from "@ros/db";
import type { LocalEmailSimulator } from "@ros/providers";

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
    "cf-connecting-ip": "196.47.128.99",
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

function futureDateIso(daysAhead: number, hourUtc: number, minuteUtc = 0): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  d.setUTCHours(hourUtc, minuteUtc, 0, 0);
  return d.toISOString();
}

interface ReservationJsonSummary {
  id: string;
  publicReference: string;
  version: number;
  startsAt: string;
  endsAt: string;
  partySize: number;
  state: string;
  tableIds: string[];
  tableLabels: string[];
}

describe("Finalisation UAT — Replanification atomique /reschedule, verrouillage PATCH & régressions P2/P3", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 4);
  const appPool = createPgPool(APP_URL, 10);
  const runId = randomUUID().slice(0, 8);
  const password = "RescheduleUatPassword#2026!";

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
        await c.query(`DELETE FROM roles WHERE restaurant_id = $1`, [rid]);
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
    const json = (await res.json()) as { user: { id: string } };
    createdUsers.push(json.user.id);
    return { userId: json.user.id, cookie: extractCookies(res) };
  }

  async function setupActiveRestaurant(options: {
    tag: string;
    planCode: "starter" | "pro" | "premium";
    tableCount?: number;
    confirmationMode?: "auto" | "manual";
  }) {
    const owner = await signUp(`owner-${options.tag}-${runId}@reschedule.test`, `Owner ${options.tag}`);

    const orgRes = await createOrgPost(
      makeReq("/api/v1/organizations", {
        method: "POST",
        cookie: owner.cookie,
        body: { name: `Org ${options.tag} ${runId}` },
      }),
    );
    expect(orgRes.status).toBe(201);
    const orgId = ((await orgRes.json()) as { data: { id: string } }).data.id;

    const restRes = await createRestPost(
      makeReq(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie: owner.cookie,
        body: {
          name: `Resto ${options.tag}`,
          slug: `resto-${options.tag}-${runId}`,
          timezone: "Africa/Abidjan",
        },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    expect(restRes.status).toBe(201);
    const restId = ((await restRes.json()) as { data: { id: string } }).data.id;
    createdRests.push(restId);

    const zRes = await createZonePost(
      makeReq(`/api/v1/restaurants/${restId}/zones`, {
        method: "POST",
        cookie: owner.cookie,
        body: { name: "Salle principale" },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(zRes.status).toBe(201);
    const zoneId = ((await zRes.json()) as { data: { id: string } }).data.id;

    const tableIds: string[] = [];
    const count = options.tableCount ?? 2;
    for (let i = 1; i <= count; i++) {
      const tRes = await createTablePost(
        makeReq(`/api/v1/restaurants/${restId}/tables`, {
          method: "POST",
          cookie: owner.cookie,
          body: {
            zoneId,
            label: `T0${i}`,
            minCapacity: 1,
            maxCapacity: 4,
            isActive: true,
          },
        }),
        { params: Promise.resolve({ restaurantId: restId }) },
      );
      expect(tRes.status).toBe(201);
      tableIds.push(((await tRes.json()) as { data: { id: string } }).data.id);
    }

    const schedRes = await putSchedules(
      makeReq(`/api/v1/restaurants/${restId}/schedules`, {
        method: "PUT",
        cookie: owner.cookie,
        body: {
          timezone: "Africa/Abidjan",
          confirmationMode: options.confirmationMode ?? "auto",
          pendingTtlMinutes: 30,
          selfCancelCutoffHours: 2,
          services: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
            weekday,
            serviceName: "Service Continu",
            localStart: "08:00",
            localEnd: "23:30",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          })),
          exceptions: [],
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(schedRes.status).toBe(200);

    const actRes = await activatePost(
      makeReq(`/api/v1/restaurants/${restId}/activate`, {
        method: "POST",
        cookie: owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(actRes.status).toBe(200);

    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      await c.query(`UPDATE restaurants SET current_plan_code = $2 WHERE id = $1`, [
        restId,
        options.planCode,
      ]);
      await c.query(
        `UPDATE subscriptions
         SET current_plan_code = $2, state = 'active', updated_at = now()
         WHERE restaurant_id = $1`,
        [restId, options.planCode],
      );
      await c.query(
        `UPDATE subscription_cycles
         SET plan_code = $2, paid_state = 'paid', updated_at = now()
         WHERE restaurant_id = $1`,
        [restId, options.planCode],
      );
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }

    return { owner, orgId, restId, zoneId, tableIds };
  }

  it("1-2-6-9-11. Replanification complète, conservation ID/réf/lien privé, rappels, notification locale, verrou PATCH & garde même table", async () => {
    const sim = getLocalEmailSimulator() as LocalEmailSimulator;
    sim.reset();

    const env = await setupActiveRestaurant({
      tag: "premium-full",
      planCode: "premium",
      tableCount: 2,
    });

    const initialStart = futureDateIso(4, 18, 0);
    const rescheduledStart = futureDateIso(6, 20, 0);
    const blockedSlotStart = futureDateIso(5, 19, 0);

    // Création réservation principale (avec email pour vérifier rappels + notification locale)
    const createRes = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": `create-main-${runId}` },
        body: {
          name: "Awa Koné",
          phone: "+2250701020304",
          email: `awa-${runId}@client.test`,
          partySize: 2,
          startsAt: initialStart,
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId }) },
    );
    expect(createRes.status).toBe(201);
    const createPayload = (
      (await createRes.json()) as {
        data: {
          reservation: ReservationJsonSummary;
          privateToken: string;
        };
      }
    ).data;
    const created = createPayload.reservation;
    const privateToken = createPayload.privateToken;
    expect(privateToken).toBeTruthy();

    // Vérifie que PATCH /reservations/[id] bloque toute tentative de contournement via startsAt (422)
    const bypassPatchRes = await patchRes(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}`, {
        method: "PATCH",
        cookie: env.owner.cookie,
        body: {
          expectedVersion: created.version,
          startsAt: rescheduledStart,
          notes: "Tentative contournement",
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(bypassPatchRes.status).toBe(422);
    const bypassJson = (await bypassPatchRes.json()) as { error: { code: string } };
    expect(bypassJson.error.code).toBe("BUSINESS_RULE");

    // P2 #11 : réaffectation vers la même table doit être refusée (422)
    const sameTableRes = await reassignResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}/reassign`, {
        method: "POST",
        cookie: env.owner.cookie,
        body: {
          expectedVersion: created.version,
          tableId: created.tableIds[0],
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(sameTableRes.status).toBe(422);

    // P2 #2 : édition d'une table existante via PATCH /tables/[tableId]
    const editTableRes = await patchTable(
      makeReq(`/api/v1/restaurants/${env.restId}/tables/${env.tableIds[1]}`, {
        method: "PATCH",
        cookie: env.owner.cookie,
        body: { label: "T02-VIP", minCapacity: 2, maxCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, tableId: env.tableIds[1]! }) },
    );
    expect(editTableRes.status).toBe(200);

    // Remplit totalement le créneau blockedSlotStart (2 tables occupées) pour tester le report vers un créneau complet
    for (let i = 0; i < 2; i++) {
      const fill = await staffCreateResPost(
        makeReq(`/api/v1/restaurants/${env.restId}/reservations`, {
          method: "POST",
          cookie: env.owner.cookie,
          headers: { "Idempotency-Key": `fill-${i}-${runId}` },
          body: {
            name: `Client Bloc ${i}`,
            phone: `+225070102031${i}`,
            partySize: 2,
            startsAt: blockedSlotStart,
          },
        }),
        { params: Promise.resolve({ restaurantId: env.restId }) },
      );
      expect(fill.status).toBe(201);
    }

    // Scénario 2 : Report vers un créneau complet -> 409 et conservation intégrale de la réservation initiale
    const fullRes = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}/reschedule`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": `reschedule-full-${runId}` },
        body: {
          expectedVersion: created.version,
          startsAt: blockedSlotStart,
          reason: "Test créneau complet",
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(fullRes.status).toBe(409);

    const afterFailDetail = await getResDetail(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}`, {
        cookie: env.owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(afterFailDetail.status).toBe(200);
    const afterFailData = (
      (await afterFailDetail.json()) as { data: { reservation: ReservationJsonSummary } }
    ).data.reservation;
    expect(afterFailData.startsAt).toBe(initialStart);
    expect(afterFailData.version).toBe(created.version);
    expect(afterFailData.tableIds).toEqual(created.tableIds);

    // Availability staff avec excludeReservationId
    const availRes = await staffAvailabilityGet(
      makeReq(
        `/api/v1/restaurants/${env.restId}/availability?date=${rescheduledStart.slice(0, 10)}&partySize=2&excludeReservationId=${created.id}`,
        { cookie: env.owner.cookie },
      ),
      { params: Promise.resolve({ restaurantId: env.restId }) },
    );
    expect(availRes.status).toBe(200);

    // Capture l'ancien rappel programmé avant replanification
    const oldOutbox = await withTenantTransaction(appPool, env.restId, async (client) => {
      const r = await client.query<{ id: string; state: string }>(
        `SELECT id, state FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'`,
        [env.restId, created.id],
      );
      return r.rows;
    });
    expect(oldOutbox.length).toBeGreaterThanOrEqual(1);
    const oldReminderId = oldOutbox[0]!.id;

    // Scénario 1 : Report réussi vers un créneau disponible (autre jour, autre table)
    const idemKey = `reschedule-ok-${runId}`;
    const okRes = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}/reschedule`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": idemKey },
        body: {
          expectedVersion: created.version,
          startsAt: rescheduledStart,
          partySize: 3,
          preferredTableId: env.tableIds[1]!,
          reason: "Client décalé au surlendemain",
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(okRes.status).toBe(200);
    const okPayload = (
      (await okRes.json()) as {
        data: {
          reservation: ReservationJsonSummary;
          previousStartsAt: string;
          idempotentReplay: boolean;
        };
      }
    ).data;
    expect(okPayload.reservation.id).toBe(created.id);
    expect(okPayload.reservation.publicReference).toBe(created.publicReference);
    expect(okPayload.reservation.startsAt).toBe(rescheduledStart);
    expect(okPayload.reservation.partySize).toBe(3);
    expect(okPayload.reservation.tableIds).toEqual([env.tableIds[1]]);
    expect(okPayload.reservation.version).toBe(created.version + 1);
    expect(okPayload.previousStartsAt).toBe(initialStart);
    expect(okPayload.idempotentReplay).toBe(false);

    // Rejeu idempotent exact -> 200 idempotentReplay: true
    const replayRes = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}/reschedule`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": idemKey },
        body: {
          expectedVersion: created.version,
          startsAt: rescheduledStart,
          partySize: 3,
          preferredTableId: env.tableIds[1]!,
          reason: "Client décalé au surlendemain",
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(replayRes.status).toBe(200);
    expect(((await replayRes.json()) as { data: { idempotentReplay: boolean } }).data.idempotentReplay).toBe(
      true,
    );

    // Conflit d'idempotence (même clé, payload différent) -> 409
    const idemConflictRes = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}/reschedule`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": idemKey },
        body: {
          expectedVersion: created.version,
          startsAt: futureDateIso(7, 19, 0),
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(idemConflictRes.status).toBe(409);

    // Conflit expectedVersion obsolète -> 409
    const staleVersionRes = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}/reschedule`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": `stale-${runId}` },
        body: {
          expectedVersion: created.version,
          startsAt: futureDateIso(7, 19, 0),
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(staleVersionRes.status).toBe(409);

    // Lien privé client conservé et reflète le nouvel horaire + expires_at actualisé
    const manageRes = await publicManageGet(
      makeReq(`/api/v1/public/reservations/${created.publicReference}`, {
        headers: { "x-reservation-token": privateToken },
      }),
      { params: Promise.resolve({ reference: created.publicReference }) },
    );
    expect(manageRes.status).toBe(200);
    const manageJson = (await manageRes.json()) as {
      data: { reservationReference: string; startsAt: string; partySize: number };
    };
    expect(manageJson.data.reservationReference).toBe(created.publicReference);
    expect(manageJson.data.startsAt).toBe(rescheduledStart);
    expect(manageJson.data.partySize).toBe(3);

    // Synchronisation rappels + notification locale reservation_modified
    const notifCheck = await withTenantTransaction(appPool, env.restId, async (client) => {
      const oldR = await client.query<{ state: string }>(
        `SELECT state FROM notification_outbox WHERE id = $1`,
        [oldReminderId],
      );
      const newReminders = await client.query<{ id: string; state: string }>(
        `SELECT id, state FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder' AND state = 'pending'`,
        [env.restId, created.id],
      );
      const modNotifs = await client.query<{ id: string; state: string }>(
        `SELECT id, state FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_modified'`,
        [env.restId, created.id],
      );
      const tokenRow = await client.query<{ expires_at: Date }>(
        `SELECT expires_at FROM reservation_access_tokens WHERE reservation_id = $1`,
        [created.id],
      );
      return {
        oldStatus: oldR.rows[0]?.state,
        newReminders: newReminders.rows,
        modNotifs: modNotifs.rows,
        tokenExpiresAt: tokenRow.rows[0]?.expires_at,
      };
    });
    expect(notifCheck.oldStatus).toBe("canceled");
    expect(notifCheck.newReminders.length).toBe(1);
    expect(notifCheck.modNotifs.length).toBe(1);
    expect(notifCheck.tokenExpiresAt?.getTime()).toBe(
      new Date(rescheduledStart).getTime() + 24 * 60 * 60 * 1000,
    );

    // Traitement outbox local -> vérifie envoi de l'e-mail local reservation_modified
    await processDueNotificationOutbox(appPool, { restaurantId: env.restId, limit: 20 });
    const sentMessages = sim
      .getRecordedMessages()
      .filter((m) => m.to === `awa-${runId}@client.test`);
    expect(sentMessages.some((m) => m.subject.includes("Nouvel horaire"))).toBe(true);

    // Audit Premium (P2 #6) : vérifie événement reservation_rescheduled avec diff avant/après
    const auditRes = await auditEventsGet(
      makeReq(`/api/v1/restaurants/${env.restId}/audit?family=reservation`, {
        cookie: env.owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: env.restId }) },
    );
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as {
      data: { events: Array<{ action: string; diffRedacted: Record<string, unknown> }> };
    };
    const reschedAudit = auditJson.data.events.find((e) => e.action === "reservation_rescheduled");
    expect(reschedAudit).toBeDefined();
    expect(reschedAudit?.diffRedacted.before).toBeDefined();
    expect(reschedAudit?.diffRedacted.after).toBeDefined();
  });

  it("3. Report entre deux jours et entre deux cycles Starter : zéro consommation supplémentaire du quota", async () => {
    const env = await setupActiveRestaurant({
      tag: "starter-quota",
      planCode: "starter",
      tableCount: 1,
    });

    const initialStart = futureDateIso(3, 19, 0);
    // J+38 : traverse le cycle mensuel suivant
    const nextCycleStart = futureDateIso(38, 20, 0);

    const createRes = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": `starter-create-${runId}` },
        body: {
          name: "Jean Kouassi",
          phone: "+2250702030405",
          partySize: 2,
          startsAt: initialStart,
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId }) },
    );
    expect(createRes.status).toBe(201);
    const created = (
      (await createRes.json()) as { data: { reservation: ReservationJsonSummary } }
    ).data.reservation;

    const beforeQuota = await withTenantTransaction(appPool, env.restId, async (client) => {
      const r = await client.query<{ cycle_key: string; units: number }>(
        `SELECT cycle_key, units FROM quota_ledger WHERE restaurant_id = $1`,
        [env.restId],
      );
      return r.rows;
    });
    expect(beforeQuota.length).toBe(1);
    expect(beforeQuota[0]!.units).toBe(1);

    const reschedRes = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations/${created.id}/reschedule`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": `starter-resched-${runId}` },
        body: {
          expectedVersion: created.version,
          startsAt: nextCycleStart,
          reason: "Report au mois prochain",
        },
      }),
      { params: Promise.resolve({ restaurantId: env.restId, reservationId: created.id }) },
    );
    expect(reschedRes.status).toBe(200);

    const afterQuota = await withTenantTransaction(appPool, env.restId, async (client) => {
      const r = await client.query<{ cycle_key: string; units: number }>(
        `SELECT cycle_key, units FROM quota_ledger WHERE restaurant_id = $1`,
        [env.restId],
      );
      return r.rows;
    });
    expect(afterQuota).toEqual(beforeQuota);
  });

  it("4. Tentatives concurrentes sur la même table : 1 succès, 1 conflit, zéro surbooking", async () => {
    const env = await setupActiveRestaurant({
      tag: "concurrent-resched",
      planCode: "pro",
      tableCount: 1,
    });

    const slotA = futureDateIso(8, 12, 0);
    const slotB = futureDateIso(8, 15, 0);
    const contestedTarget = futureDateIso(9, 19, 30);

    const r1 = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": `conc-1-${runId}` },
        body: { name: "Client 1", phone: "+2250703010101", partySize: 2, startsAt: slotA },
      }),
      { params: Promise.resolve({ restaurantId: env.restId }) },
    );
    const r2 = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${env.restId}/reservations`, {
        method: "POST",
        cookie: env.owner.cookie,
        headers: { "Idempotency-Key": `conc-2-${runId}` },
        body: { name: "Client 2", phone: "+2250703010102", partySize: 2, startsAt: slotB },
      }),
      { params: Promise.resolve({ restaurantId: env.restId }) },
    );
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const d1 = ((await r1.json()) as { data: { reservation: ReservationJsonSummary } }).data
      .reservation;
    const d2 = ((await r2.json()) as { data: { reservation: ReservationJsonSummary } }).data
      .reservation;

    const [resp1, resp2] = await Promise.all([
      rescheduleResPost(
        makeReq(`/api/v1/restaurants/${env.restId}/reservations/${d1.id}/reschedule`, {
          method: "POST",
          cookie: env.owner.cookie,
          headers: { "Idempotency-Key": `race-1-${runId}` },
          body: { expectedVersion: d1.version, startsAt: contestedTarget },
        }),
        { params: Promise.resolve({ restaurantId: env.restId, reservationId: d1.id }) },
      ),
      rescheduleResPost(
        makeReq(`/api/v1/restaurants/${env.restId}/reservations/${d2.id}/reschedule`, {
          method: "POST",
          cookie: env.owner.cookie,
          headers: { "Idempotency-Key": `race-2-${runId}` },
          body: { expectedVersion: d2.version, startsAt: contestedTarget },
        }),
        { params: Promise.resolve({ restaurantId: env.restId, reservationId: d2.id }) },
      ),
    ]);

    const statuses = [resp1.status, resp2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
  });

  it("5-7-8. États non éligibles (canceled, checked_in, seated, completed, no_show), isolation inter-tenants & permissions Manager/Réceptionniste/Suspendu", async () => {
    const envA = await setupActiveRestaurant({
      tag: "states-perm-a",
      planCode: "premium",
      tableCount: 2,
    });
    const envB = await setupActiveRestaurant({
      tag: "isolation-b",
      planCode: "pro",
      tableCount: 1,
    });

    const base1 = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations`, {
        method: "POST",
        cookie: envA.owner.cookie,
        headers: { "Idempotency-Key": `st1-${runId}` },
        body: {
          name: "Client Cycle",
          phone: "+2250704010101",
          partySize: 2,
          startsAt: futureDateIso(4, 12, 0),
        },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId }) },
    );
    expect(base1.status).toBe(201);
    const res1 = ((await base1.json()) as { data: { reservation: ReservationJsonSummary } }).data
      .reservation;

    // Isolation multi-tenant : propriétaire B tente de replanifier une réservation de A -> 404
    const crossTenantRes = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/reschedule`, {
        method: "POST",
        cookie: envB.owner.cookie,
        headers: { "Idempotency-Key": `cross-${runId}` },
        body: { expectedVersion: res1.version, startsAt: futureDateIso(5, 13, 0) },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
    );
    expect(crossTenantRes.status).toBe(404);

    // Permissions : rôle personnalisé lecture seule (sans reservation:update) -> 403 ; Réceptionniste & Manager (avec reservation:update) -> 200
    const roRoleRes = await createRolePost(
      makeReq(`/api/v1/restaurants/${envA.restId}/roles`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: {
          code: `lecteur_${runId}`,
          label: "Lecteur Réservations",
          permissions: ["dashboard:read", "reservation:read"],
        },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId }) },
    );
    expect(roRoleRes.status).toBe(201);
    const roRoleId = ((await roRoleRes.json()) as { data: { id: string } }).data.id;

    const roUser = await signUp(`ro-${runId}@reschedule.test`, "Lecteur Seul");
    const invRo = await createInvitePost(
      makeReq(`/api/v1/restaurants/${envA.restId}/invitations`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: { recipient: `ro-${runId}@reschedule.test`, roleId: roRoleId },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId }) },
    );
    expect(invRo.status).toBe(201);
    const roToken = ((await invRo.json()) as { data: { acceptToken: string } }).data.acceptToken;
    expect(
      (
        await acceptHeaderPost(
          makeReq("/api/v1/invitations/accept", {
            method: "POST",
            cookie: roUser.cookie,
            headers: { "x-invitation-token": roToken },
          }),
        )
      ).status,
    ).toBe(200);

    const roAttempt = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/reschedule`, {
        method: "POST",
        cookie: roUser.cookie,
        headers: { "Idempotency-Key": `ro-forb-${runId}` },
        body: { expectedVersion: res1.version, startsAt: futureDateIso(5, 13, 0) },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
    );
    expect(roAttempt.status).toBe(403);

    const recepUser = await signUp(`recep-${runId}@reschedule.test`, "Réceptionniste");
    const invRecep = await createInvitePost(
      makeReq(`/api/v1/restaurants/${envA.restId}/invitations`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: { recipient: `recep-${runId}@reschedule.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId }) },
    );
    expect(invRecep.status).toBe(201);
    const recepToken = ((await invRecep.json()) as { data: { acceptToken: string } }).data
      .acceptToken;
    expect(
      (
        await acceptHeaderPost(
          makeReq("/api/v1/invitations/accept", {
            method: "POST",
            cookie: recepUser.cookie,
            headers: { "x-invitation-token": recepToken },
          }),
        )
      ).status,
    ).toBe(200);

    const recepAttempt = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/reschedule`, {
        method: "POST",
        cookie: recepUser.cookie,
        headers: { "Idempotency-Key": `recep-ok-${runId}` },
        body: { expectedVersion: res1.version, startsAt: futureDateIso(4, 13, 0) },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
    );
    expect(recepAttempt.status).toBe(200);
    const vAfterRecep = (
      (await recepAttempt.json()) as { data: { reservation: ReservationJsonSummary } }
    ).data.reservation.version;

    const mgrUser = await signUp(`mgr-${runId}@reschedule.test`, "Manager");
    const invMgr = await createInvitePost(
      makeReq(`/api/v1/restaurants/${envA.restId}/invitations`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: { recipient: `mgr-${runId}@reschedule.test`, roleId: SYSTEM_ROLE_IDS.manager },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId }) },
    );
    expect(invMgr.status).toBe(201);
    const mgrToken = ((await invMgr.json()) as { data: { acceptToken: string } }).data.acceptToken;
    expect(
      (
        await acceptHeaderPost(
          makeReq("/api/v1/invitations/accept", {
            method: "POST",
            cookie: mgrUser.cookie,
            headers: { "x-invitation-token": mgrToken },
          }),
        )
      ).status,
    ).toBe(200);

    const mgrAttempt = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/reschedule`, {
        method: "POST",
        cookie: mgrUser.cookie,
        headers: { "Idempotency-Key": `mgr-ok-${runId}` },
        body: { expectedVersion: vAfterRecep, startsAt: futureDateIso(4, 14, 0) },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
    );
    expect(mgrAttempt.status).toBe(200);
    const vAfterMgr = (
      (await mgrAttempt.json()) as { data: { reservation: ReservationJsonSummary } }
    ).data.reservation.version;

    // Transition checked_in -> reschedule refusé 422
    const ci = await checkInResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/check-in`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: { expectedVersion: vAfterMgr },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
    );
    expect(ci.status).toBe(200);
    const vCheckedIn = ((await ci.json()) as { data: { version: number } }).data.version;
    expect(
      (
        await rescheduleResPost(
          makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/reschedule`, {
            method: "POST",
            cookie: envA.owner.cookie,
            headers: { "Idempotency-Key": `ci-422-${runId}` },
            body: { expectedVersion: vCheckedIn, startsAt: futureDateIso(5, 13, 0) },
          }),
          { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
        )
      ).status,
    ).toBe(422);

    // Transition seated -> reschedule refusé 422
    const seat = await seatResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/seat`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: { expectedVersion: vCheckedIn },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
    );
    expect(seat.status).toBe(200);
    const vSeated = ((await seat.json()) as { data: { version: number } }).data.version;
    expect(
      (
        await rescheduleResPost(
          makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/reschedule`, {
            method: "POST",
            cookie: envA.owner.cookie,
            headers: { "Idempotency-Key": `seat-422-${runId}` },
            body: { expectedVersion: vSeated, startsAt: futureDateIso(5, 13, 0) },
          }),
          { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
        )
      ).status,
    ).toBe(422);

    // Transition completed -> reschedule refusé 422
    const comp = await completeResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/complete`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: { expectedVersion: vSeated },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
    );
    expect(comp.status).toBe(200);
    const vCompleted = ((await comp.json()) as { data: { version: number } }).data.version;
    expect(
      (
        await rescheduleResPost(
          makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res1.id}/reschedule`, {
            method: "POST",
            cookie: envA.owner.cookie,
            headers: { "Idempotency-Key": `comp-422-${runId}` },
            body: { expectedVersion: vCompleted, startsAt: futureDateIso(5, 13, 0) },
          }),
          { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res1.id }) },
        )
      ).status,
    ).toBe(422);

    // Réservation annulée -> reschedule refusé 422
    const base2 = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations`, {
        method: "POST",
        cookie: envA.owner.cookie,
        headers: { "Idempotency-Key": `st2-${runId}` },
        body: {
          name: "Client Annulé",
          phone: "+2250704010102",
          partySize: 2,
          startsAt: futureDateIso(4, 15, 0),
        },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId }) },
    );
    const res2 = ((await base2.json()) as { data: { reservation: ReservationJsonSummary } }).data
      .reservation;
    const canc = await cancelResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res2.id}/cancel`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: { expectedVersion: res2.version, reason: "Annulation test" },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res2.id }) },
    );
    const vCanceled = ((await canc.json()) as { data: { version: number } }).data.version;
    expect(
      (
        await rescheduleResPost(
          makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res2.id}/reschedule`, {
            method: "POST",
            cookie: envA.owner.cookie,
            headers: { "Idempotency-Key": `canc-422-${runId}` },
            body: { expectedVersion: vCanceled, startsAt: futureDateIso(5, 15, 0) },
          }),
          { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res2.id }) },
        )
      ).status,
    ).toBe(422);

    // Réservation no_show -> reschedule refusé 422
    const base3 = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations`, {
        method: "POST",
        cookie: envA.owner.cookie,
        headers: { "Idempotency-Key": `st3-${runId}` },
        body: {
          name: "Client NoShow",
          phone: "+2250704010103",
          partySize: 2,
          startsAt: futureDateIso(4, 18, 0),
        },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId }) },
    );
    const res3 = ((await base3.json()) as { data: { reservation: ReservationJsonSummary } }).data
      .reservation;
    const ns = await noShowResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res3.id}/no-show`, {
        method: "POST",
        cookie: envA.owner.cookie,
        body: { expectedVersion: res3.version },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res3.id }) },
    );
    const vNoShow = ((await ns.json()) as { data: { version: number } }).data.version;
    expect(
      (
        await rescheduleResPost(
          makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res3.id}/reschedule`, {
            method: "POST",
            cookie: envA.owner.cookie,
            headers: { "Idempotency-Key": `ns-422-${runId}` },
            body: { expectedVersion: vNoShow, startsAt: futureDateIso(5, 18, 0) },
          }),
          { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res3.id }) },
        )
      ).status,
    ).toBe(422);

    // Établissement suspendu -> reschedule refusé 403
    const base4 = await staffCreateResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations`, {
        method: "POST",
        cookie: envA.owner.cookie,
        headers: { "Idempotency-Key": `st4-${runId}` },
        body: {
          name: "Client Suspendu",
          phone: "+2250704010104",
          partySize: 2,
          startsAt: futureDateIso(6, 12, 0),
        },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId }) },
    );
    const res4 = ((await base4.json()) as { data: { reservation: ReservationJsonSummary } }).data
      .reservation;

    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [envA.restId]);
      await c.query(`UPDATE restaurants SET status = 'suspended' WHERE id = $1`, [envA.restId]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    const suspRes = await rescheduleResPost(
      makeReq(`/api/v1/restaurants/${envA.restId}/reservations/${res4.id}/reschedule`, {
        method: "POST",
        cookie: envA.owner.cookie,
        headers: { "Idempotency-Key": `susp-403-${runId}` },
        body: { expectedVersion: res4.version, startsAt: futureDateIso(7, 12, 0) },
      }),
      { params: Promise.resolve({ restaurantId: envA.restId, reservationId: res4.id }) },
    );
    expect(suspRes.status).toBe(403);
  });
});
