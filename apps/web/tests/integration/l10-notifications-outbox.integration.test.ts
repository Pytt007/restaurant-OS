import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as activatePost } from "../../src/app/api/v1/restaurants/[restaurantId]/activate/route";
import { POST as processNotificationsPost } from "../../src/app/api/v1/restaurants/[restaurantId]/notifications/process/route";
import { POST as scheduleReminderPost } from "../../src/app/api/v1/restaurants/[restaurantId]/notifications/reminders/[reservationId]/schedule/route";
import { GET as getNotifications } from "../../src/app/api/v1/restaurants/[restaurantId]/notifications/route";
import { POST as cancelReservationPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/cancel/route";
import { POST as createReservationPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { getLocalEmailSimulator } from "../../src/lib/email-provider";
import { SYSTEM_ROLE_IDS, createPgPool, withTenantTransaction } from "@ros/db";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l10";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l10";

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
    "cf-connecting-ip": "196.47.128.110",
    origin: "http://localhost:3000",
    ...(options.headers ?? {}),
  });
  if (options.cookie) headers.set("cookie", options.cookie);
  const bodyStr = options.body !== undefined ? JSON.stringify(options.body) : undefined;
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

/**
 * Calcule un créneau futur aligné à 19:00 UTC (Africa/Abidjan = UTC+0) exactement à +N jours.
 */
function futureDinnerSlotIso(daysAhead: number, hourUtc = 19, minuteUtc = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hourUtc, minuteUtc, 0, 0);
  return d.toISOString();
}

describe("Lot 10 (L10) — Intégration API, Outbox, Rappels uniques (NOTIF-001..007), Concurrence & RBAC/RLS", () => {
  const runId = randomUUID().slice(0, 8);
  const password = "L10IntegrationPassword#2026!";

  let migratorPool: ReturnType<typeof createPgPool>;
  let appPool: ReturnType<typeof createPgPool>;

  const createdUsers: string[] = [];
  let orgAId = "";
  let orgBId = "";
  let restAId = "";
  let restBId = "";
  let ownerACookie = "";
  let ownerBCookie = "";
  let receptionistCookie = "";

  beforeAll(async () => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.APP_ENV = "test";
    process.env.EMAIL_PROVIDER_MODE = "local_email_simulator";
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.APP_URL = "http://localhost:3000";

    migratorPool = createPgPool(MIGRATOR_URL, 5);
    appPool = createPgPool(APP_URL, 5);
    getLocalEmailSimulator().reset();

    const ownerA = await signUp(`l10-owner-a-${runId}@ros.test`, "Owner A L10", password);
    const ownerB = await signUp(`l10-owner-b-${runId}@ros.test`, "Owner B L10", password);
    const recep = await signUp(`l10-recep-${runId}@ros.test`, "Réceptionniste L10", password);
    createdUsers.push(ownerA.id, ownerB.id, recep.id);
    ownerACookie = ownerA.cookie;
    ownerBCookie = ownerB.cookie;
    receptionistCookie = recep.cookie;

    // Org & Restaurant A (ouvert tous les jours 00:00..23:30 pour tester T+30h, T+8h, T+1h sans contrainte de jour)
    const orgARes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie: ownerACookie,
        body: { name: `Org L10 A ${runId}` },
      }),
    );
    expect(orgARes.status).toBe(201);
    orgAId = ((await orgARes.json()) as { data: { id: string } }).data.id;

    const restARes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgAId}/restaurants`, {
        method: "POST",
        cookie: ownerACookie,
        body: { name: "Maquis L10 A", slug: `maquis-l10-a-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgAId }) },
    );
    expect(restARes.status).toBe(201);
    restAId = ((await restARes.json()) as { data: { id: string } }).data.id;

    const allDaysServices = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      serviceName: "Service Continu",
      localStart: "00:00",
      localEnd: "23:45",
      durationMinutes: 90,
      slotStepMinutes: 15,
      isActive: true,
    }));
    const schedRes = await putSchedules(
      req(`/api/v1/restaurants/${restAId}/schedules`, {
        method: "PUT",
        cookie: ownerACookie,
        body: { services: allDaysServices },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(schedRes.status).toBe(200);

    const zoneRes = await createZonePost(
      req(`/api/v1/restaurants/${restAId}/zones`, {
        method: "POST",
        cookie: ownerACookie,
        body: { name: "Salle L10", isActive: true, sortOrder: 0 },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    const zoneId = ((await zoneRes.json()) as { data: { id: string } }).data.id;

    for (let i = 1; i <= 6; i += 1) {
      const tRes = await createTablePost(
        req(`/api/v1/restaurants/${restAId}/tables`, {
          method: "POST",
          cookie: ownerACookie,
          body: { zoneId, label: `T${i}`, minCapacity: 1, maxCapacity: 6, isActive: true },
        }),
        { params: Promise.resolve({ restaurantId: restAId }) },
      );
      expect(tRes.status).toBe(201);
    }

    const actRes = await activatePost(
      req(`/api/v1/restaurants/${restAId}/activate`, {
        method: "POST",
        cookie: ownerACookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(actRes.status).toBe(200);

    // Ajoute la réceptionniste (détient dashboard:read mais PAS schedule:write)
    const client = await migratorPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
      await client.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
         VALUES ($1, $2, $3, 'receptionist', 'active')`,
        [restAId, recep.id, SYSTEM_ROLE_IDS.receptionist],
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }

    // Org & Restaurant B (isolation inter-tenant)
    const orgBRes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie: ownerBCookie,
        body: { name: `Org L10 B ${runId}` },
      }),
    );
    orgBId = ((await orgBRes.json()) as { data: { id: string } }).data.id;
    const restBRes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgBId}/restaurants`, {
        method: "POST",
        cookie: ownerBCookie,
        body: { name: "Maquis L10 B", slug: `maquis-l10-b-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgBId }) },
    );
    restBId = ((await restBRes.json()) as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    getLocalEmailSimulator().reset();
    const client = await migratorPool.connect();
    try {
      for (const restId of [restAId, restBId]) {
        if (!restId) continue;
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
        await client.query(`DELETE FROM notification_attempts WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reminder_intents WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM notification_outbox WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [restId]);
        await client.query(
          `UPDATE subscriptions SET current_cycle_id = NULL, next_prepaid_cycle_id = NULL WHERE restaurant_id = $1`,
          [restId],
        );
        await client.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
        await client.query("COMMIT");
      }
      for (const [orgId, uid] of [
        [orgAId, createdUsers[0]],
        [orgBId, createdUsers[1]],
      ] as const) {
        if (!orgId || !uid) continue;
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [uid]);
        await client.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
        await client.query("COMMIT");
      }
      if (createdUsers.length > 0) {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await client.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await client.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUsers]);
        await client.query("COMMIT");
      }
    } finally {
      client.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  async function createTestReservation(params: {
    startsAt: string;
    email: string;
    name: string;
  }) {
    const res = await createReservationPost(
      req(`/api/v1/restaurants/${restAId}/reservations`, {
        method: "POST",
        cookie: ownerACookie,
        headers: { "idempotency-key": `l10-res-${randomUUID()}` },
        body: {
          startsAt: params.startsAt,
          partySize: 2,
          name: params.name,
          email: params.email,
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      data: { reservation: { id: string; publicReference: string; version: number; startsAt: string }; privateToken?: string };
    };
    return json.data;
  }

  it("NOTIF-001..003 & DEC-033 : rappel unique T-24h (>=24h), T-2h (>=2h et <24h), aucun (<2h) + idempotence stricte & zéro secret en base", async () => {
    // 1. NOTIF-001 : réservation à +3 jours (~72h >= 24h) => rappel automatique T-24h créé à la confirmation
    const created30h = await createTestReservation({
      startsAt: futureDinnerSlotIso(3, 19, 0),
      email: "notif001@ros.test",
      name: "Client NOTIF-001",
    });

    // Rejeu explicite de schedule => idempotentReplay = true (UNIQUE(reservation_id))
    const replay = await scheduleReminderPost(
      req(`/api/v1/restaurants/${restAId}/notifications/reminders/${created30h.reservation.id}/schedule`, {
        method: "POST",
        cookie: ownerACookie,
        body: { channel: "email" },
      }),
      { params: Promise.resolve({ restaurantId: restAId, reservationId: created30h.reservation.id }) },
    );
    expect(replay.status).toBe(200);
    const replayData = ((await replay.json()) as { data: { scheduled: boolean; idempotentReplay: boolean; reminder: { reminderKind: string; dueAt: string } } }).data;
    expect(replayData.scheduled).toBe(true);
    expect(replayData.idempotentReplay).toBe(true);
    expect(replayData.reminder.reminderKind).toBe("t_minus_24h");
    expect(
      new Date(created30h.reservation.startsAt).getTime() - new Date(replayData.reminder.dueAt).getTime(),
    ).toBe(24 * 60 * 60 * 1000);

    // Vérifie qu'aucun jeton brut n'a fuité dans notification_outbox.payload_redacted
    const leaked = await withTenantTransaction(appPool, restAId, async (client) => {
      const r = await client.query<{ payload_redacted: unknown }>(
        `SELECT payload_redacted FROM notification_outbox WHERE restaurant_id = $1 AND entity_id = $2`,
        [restAId, created30h.reservation.id],
      );
      return JSON.stringify(r.rows);
    });
    if (created30h.privateToken) {
      expect(leaked).not.toContain(created30h.privateToken);
    }

    // 2. NOTIF-002 : réservation créée sans rappel puis planifiée à T+8h => T-2h uniquement
    const slot8h = futureDinnerSlotIso(4, 20, 0);
    const created8h = await createTestReservation({
      startsAt: slot8h,
      email: "notif002@ros.test",
      name: "Client NOTIF-002",
    });
    // Supprime l'intention auto (via migrator sous contexte tenant FORCE RLS) pour tester explicitement T+8h via API
    const mClient = await migratorPool.connect();
    try {
      await mClient.query("BEGIN");
      await mClient.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
      await mClient.query(`DELETE FROM reminder_intents WHERE restaurant_id = $1 AND reservation_id = $2`, [
        restAId,
        created8h.reservation.id,
      ]);
      await mClient.query(
        `DELETE FROM notification_outbox WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'`,
        [restAId, created8h.reservation.id],
      );
      await mClient.query("COMMIT");
    } finally {
      mClient.release();
    }
    const nowMinus8h = new Date(new Date(slot8h).getTime() - 8 * 60 * 60 * 1000).toISOString();
    const resT2h = await scheduleReminderPost(
      req(`/api/v1/restaurants/${restAId}/notifications/reminders/${created8h.reservation.id}/schedule`, {
        method: "POST",
        cookie: ownerACookie,
        body: { channel: "email", nowOverrideIso: nowMinus8h },
      }),
      { params: Promise.resolve({ restaurantId: restAId, reservationId: created8h.reservation.id }) },
    );
    expect(resT2h.status).toBe(201);
    const dataT2h = ((await resT2h.json()) as { data: { scheduled: boolean; reminder: { reminderKind: string; dueAt: string } } }).data;
    expect(dataT2h.scheduled).toBe(true);
    expect(dataT2h.reminder.reminderKind).toBe("t_minus_2h");
    expect(new Date(slot8h).getTime() - new Date(dataT2h.reminder.dueAt).getTime()).toBe(
      2 * 60 * 60 * 1000,
    );

    // 3. NOTIF-003 : réservation à T+1h (< 2h) => aucun rappel programmé
    const slot1h = futureDinnerSlotIso(5, 20, 0);
    const created1h = await createTestReservation({
      startsAt: slot1h,
      email: "notif003@ros.test",
      name: "Client NOTIF-003",
    });
    const mClient2 = await migratorPool.connect();
    try {
      await mClient2.query("BEGIN");
      await mClient2.query(`SELECT set_config('app.tenant_id', $1, true)`, [restAId]);
      await mClient2.query(`DELETE FROM reminder_intents WHERE restaurant_id = $1 AND reservation_id = $2`, [
        restAId,
        created1h.reservation.id,
      ]);
      await mClient2.query(
        `DELETE FROM notification_outbox WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'`,
        [restAId, created1h.reservation.id],
      );
      await mClient2.query("COMMIT");
    } finally {
      mClient2.release();
    }
    const nowMinus1h = new Date(new Date(slot1h).getTime() - 60 * 60 * 1000).toISOString();
    const resNone = await scheduleReminderPost(
      req(`/api/v1/restaurants/${restAId}/notifications/reminders/${created1h.reservation.id}/schedule`, {
        method: "POST",
        cookie: ownerACookie,
        body: { channel: "email", nowOverrideIso: nowMinus1h },
      }),
      { params: Promise.resolve({ restaurantId: restAId, reservationId: created1h.reservation.id }) },
    );
    expect(resNone.status).toBe(200);
    const dataNone = ((await resNone.json()) as { data: { scheduled: boolean; reason: string; reminder: null } }).data;
    expect(dataNone.scheduled).toBe(false);
    expect(dataNone.reason).toBe("too_close_to_service");
    expect(dataNone.reminder).toBeNull();
  });

  it("DEC-071 : refuse WhatsApp par défaut (422) sans aucun fallback payant automatique", async () => {
    const created = await createTestReservation({
      startsAt: futureDinnerSlotIso(6, 19, 0),
      email: "dec071@ros.test",
      name: "Client DEC-071",
    });

    const waRes = await scheduleReminderPost(
      req(`/api/v1/restaurants/${restAId}/notifications/reminders/${created.reservation.id}/schedule`, {
        method: "POST",
        cookie: ownerACookie,
        body: { channel: "whatsapp" },
      }),
      { params: Promise.resolve({ restaurantId: restAId, reservationId: created.reservation.id }) },
    );
    expect(waRes.status).toBe(422);
  });

  it("NOTIF-004 (DEC-054, DEC-055, DEC-072) : 3 échecs confirmés (+5min, +15min après retry 1) => max 3 tentatives puis arrêt définitif", async () => {
    const slot = futureDinnerSlotIso(7, 19, 0);
    const created = await createTestReservation({
      startsAt: slot,
      email: "notif004@ros.test",
      name: "Client NOTIF-004",
    });

    // Trouve l'outbox du rappel unique
    const reminderOutbox = await withTenantTransaction(appPool, restAId, async (client) => {
      const r = await client.query<{ id: string; due_at: Date }>(
        `SELECT id, due_at FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'
         LIMIT 1`,
        [restAId, created.reservation.id],
      );
      return r.rows[0]!;
    });

    const t0 = new Date(reminderOutbox.due_at);
    // Tentative 1 -> failed_confirmed => retry 1 à +5min
    const p1 = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          outboxId: reminderOutbox.id,
          nowOverrideIso: t0.toISOString(),
          simulateOutcome: "failed_confirmed",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(p1.status).toBe(200);
    const j1 = (await p1.json()) as { data: { results: Array<{ action: string; attempts: number }> } };
    expect(j1.data.results[0]).toMatchObject({ action: "retry_scheduled", attempts: 1 });

    // À +4min => PAS encore due (0 traité)
    const pTooEarly = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          outboxId: reminderOutbox.id,
          nowOverrideIso: new Date(t0.getTime() + 4 * 60_000).toISOString(),
          simulateOutcome: "failed_confirmed",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(((await pTooEarly.json()) as { data: { processedCount: number } }).data.processedCount).toBe(0);

    // Tentative 2 à +5min -> failed_confirmed => retry 2 à +15min APRÈS retry 1 (+20min total)
    const t1 = new Date(t0.getTime() + 5 * 60_000);
    const p2 = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          outboxId: reminderOutbox.id,
          nowOverrideIso: t1.toISOString(),
          simulateOutcome: "failed_confirmed",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(((await p2.json()) as { data: { results: Array<{ action: string; attempts: number }> } }).data.results[0]).toMatchObject({
      action: "retry_scheduled",
      attempts: 2,
    });

    // Tentative 3 à +15min après retry 1 -> failed_confirmed => failed_exhausted (STOP à 3)
    const t2 = new Date(t1.getTime() + 15 * 60_000);
    const p3 = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          outboxId: reminderOutbox.id,
          nowOverrideIso: t2.toISOString(),
          simulateOutcome: "failed_confirmed",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(((await p3.json()) as { data: { results: Array<{ action: string; attempts: number }> } }).data.results[0]).toMatchObject({
      action: "failed_exhausted",
      attempts: 3,
    });

    // 4e exécution => 0 traité (jamais de 4e tentative)
    const p4 = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          outboxId: reminderOutbox.id,
          nowOverrideIso: new Date(t2.getTime() + 60 * 60_000).toISOString(),
          simulateOutcome: "delivered",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(((await p4.json()) as { data: { processedCount: number } }).data.processedCount).toBe(0);
  });

  it("NOTIF-005 (DEC-056) : timeout fournisseur incertain => uncertain_reconcile, JAMAIS de retry aveugle, puis rapprochement serveur", async () => {
    const created = await createTestReservation({
      startsAt: futureDinnerSlotIso(8, 19, 0),
      email: "notif005@ros.test",
      name: "Client NOTIF-005",
    });

    const reminderOutbox = await withTenantTransaction(appPool, restAId, async (client) => {
      const r = await client.query<{ id: string; due_at: Date }>(
        `SELECT id, due_at FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'
         LIMIT 1`,
        [restAId, created.reservation.id],
      );
      return r.rows[0]!;
    });

    // Tentative 1 -> uncertain_timeout
    const p1 = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          outboxId: reminderOutbox.id,
          nowOverrideIso: new Date(reminderOutbox.due_at).toISOString(),
          simulateOutcome: "uncertain_timeout",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(((await p1.json()) as { data: { results: Array<{ action: string; attempts: number }> } }).data.results[0]).toMatchObject({
      action: "uncertain_reconcile",
      attempts: 1,
    });

    // Appel en mode `process_due` seul : ne doit JAMAIS retenter aveuglément une tâche uncertain_reconcile !
    const blindTry = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          mode: "process_due",
          outboxId: reminderOutbox.id,
          nowOverrideIso: new Date(new Date(reminderOutbox.due_at).getTime() + 10 * 60_000).toISOString(),
          simulateOutcome: "delivered",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(((await blindTry.json()) as { data: { processedCount: number } }).data.processedCount).toBe(0);

    // Rapprochement serveur où le fournisseur reste incertain => pas de retry aveugle, attempts reste à 1
    const recStillUncertain = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          mode: "reconcile_uncertain",
          outboxId: reminderOutbox.id,
          nowOverrideIso: new Date(new Date(reminderOutbox.due_at).getTime() + 12 * 60_000).toISOString(),
          reconcileOutcome: "uncertain",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(
      ((await recStillUncertain.json()) as { data: { results: Array<{ action: string; attempts: number }> } }).data.results[0],
    ).toMatchObject({
      action: "reconciled_still_uncertain",
      attempts: 1,
    });

    // Rapprochement serveur confirmant `delivered` => terminé sans 2e envoi (attempts toujours = 1)
    const recDelivered = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          mode: "reconcile_uncertain",
          outboxId: reminderOutbox.id,
          nowOverrideIso: new Date(new Date(reminderOutbox.due_at).getTime() + 15 * 60_000).toISOString(),
          reconcileOutcome: "delivered",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(
      ((await recDelivered.json()) as { data: { results: Array<{ action: string; attempts: number }> } }).data.results[0],
    ).toMatchObject({
      action: "reconciled_delivered",
      attempts: 1,
    });
  });

  it("NOTIF-006 : annulation de réservation stoppe immédiatement le rappel (0 tentative)", async () => {
    const created = await createTestReservation({
      startsAt: futureDinnerSlotIso(9, 19, 0),
      email: "notif006@ros.test",
      name: "Client NOTIF-006",
    });

    const cancelRes = await cancelReservationPost(
      req(`/api/v1/restaurants/${restAId}/reservations/${created.reservation.id}/cancel`, {
        method: "POST",
        cookie: ownerACookie,
        body: { expectedVersion: created.reservation.version, reason: "Test NOTIF-006" },
      }),
      { params: Promise.resolve({ restaurantId: restAId, reservationId: created.reservation.id }) },
    );
    expect(cancelRes.status).toBe(200);

    const stateCheck = await withTenantTransaction(appPool, restAId, async (client) => {
      const rem = await client.query<{ state: string; attempts: number }>(
        `SELECT state, attempts FROM reminder_intents WHERE restaurant_id = $1 AND reservation_id = $2`,
        [restAId, created.reservation.id],
      );
      const ob = await client.query<{ state: string; attempts: number }>(
        `SELECT state, attempts FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_reminder'`,
        [restAId, created.reservation.id],
      );
      return { rem: rem.rows[0], ob: ob.rows[0] };
    });

    expect(stateCheck.rem).toMatchObject({ state: "canceled", attempts: 0 });
    expect(stateCheck.ob).toMatchObject({ state: "canceled", attempts: 0 });
  });

  it("NOTIF-007 : indisponibilité fournisseur journalise un incident technique tout en conservant intacte la réservation métier", async () => {
    const created = await createTestReservation({
      startsAt: futureDinnerSlotIso(10, 19, 0),
      email: "notif007@ros.test",
      name: "Client NOTIF-007",
    });

    const confirmOutbox = await withTenantTransaction(appPool, restAId, async (client) => {
      const r = await client.query<{ id: string }>(
        `SELECT id FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_confirmed'
         LIMIT 1`,
        [restAId, created.reservation.id],
      );
      return r.rows[0]!;
    });

    const pDown = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: ownerACookie,
        body: {
          outboxId: confirmOutbox.id,
          simulateOutcome: "provider_unavailable",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(pDown.status).toBe(200);
    const pJson = (await pDown.json()) as {
      data: { results: Array<{ action: string; errorCode: string }> };
    };
    expect(pJson.data.results[0]).toMatchObject({
      action: "provider_unavailable_incident",
      errorCode: "EMAIL_PROVIDER_UNAVAILABLE",
    });

    // La réservation reste strictement `confirmed` en base !
    const resState = await withTenantTransaction(appPool, restAId, async (client) => {
      const r = await client.query<{ state: string }>(
        `SELECT state FROM reservations WHERE restaurant_id = $1 AND id = $2`,
        [restAId, created.reservation.id],
      );
      return r.rows[0]?.state;
    });
    expect(resState).toBe("confirmed");
  });

  it("concurrence FOR UPDATE SKIP LOCKED : deux workers parallèles ne traitent jamais la même tâche outbox deux fois", async () => {
    const created = await createTestReservation({
      startsAt: futureDinnerSlotIso(11, 19, 0),
      email: "concurrency@ros.test",
      name: "Client Concurrence",
    });

    const confirmOutbox = await withTenantTransaction(appPool, restAId, async (client) => {
      const r = await client.query<{ id: string }>(
        `SELECT id FROM notification_outbox
         WHERE restaurant_id = $1 AND entity_id = $2 AND event_type = 'reservation_confirmed'
         LIMIT 1`,
        [restAId, created.reservation.id],
      );
      return r.rows[0]!;
    });

    const [r1, r2] = await Promise.all([
      processNotificationsPost(
        req(`/api/v1/restaurants/${restAId}/notifications/process`, {
          method: "POST",
          cookie: ownerACookie,
          body: { outboxId: confirmOutbox.id, simulateOutcome: "delivered" },
        }),
        { params: Promise.resolve({ restaurantId: restAId }) },
      ),
      processNotificationsPost(
        req(`/api/v1/restaurants/${restAId}/notifications/process`, {
          method: "POST",
          cookie: ownerACookie,
          body: { outboxId: confirmOutbox.id, simulateOutcome: "delivered" },
        }),
        { params: Promise.resolve({ restaurantId: restAId }) },
      ),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const totalProcessed =
      ((await r1.json()) as { data: { processedCount: number } }).data.processedCount +
      ((await r2.json()) as { data: { processedCount: number } }).data.processedCount;
    expect(totalProcessed).toBe(1);
  });

  it("RBAC, isolation cross-tenant RLS et garde fail-closed 503 hors APP_ENV=local|test", async () => {
    // 1. Non authentifié -> 401
    const unauth = await getNotifications(
      req(`/api/v1/restaurants/${restAId}/notifications`),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(unauth.status).toBe(401);

    // 2. Réceptionniste peut lire GET /notifications (dashboard:read) mais PAS déclencher POST /process (403)
    const recepGet = await getNotifications(
      req(`/api/v1/restaurants/${restAId}/notifications`, { cookie: receptionistCookie }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(recepGet.status).toBe(200);

    const recepProcess = await processNotificationsPost(
      req(`/api/v1/restaurants/${restAId}/notifications/process`, {
        method: "POST",
        cookie: receptionistCookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(recepProcess.status).toBe(403);

    // 3. Cross-tenant Owner B sur Restaurant A -> 404 (RLS)
    const crossTenant = await getNotifications(
      req(`/api/v1/restaurants/${restAId}/notifications`, { cookie: ownerBCookie }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(crossTenant.status).toBe(404);

    // 4. Fail-closed 503 si APP_ENV=production
    const prevEnv = process.env.APP_ENV;
    const prevSecret = process.env.BETTER_AUTH_SECRET;
    process.env.APP_ENV = "production";
    process.env.BETTER_AUTH_SECRET = "local-only-synthetic-secret-minimum-32-chars-0000";
    try {
      const blocked = await processNotificationsPost(
        req(`/api/v1/restaurants/${restAId}/notifications/process`, {
          method: "POST",
          cookie: ownerACookie,
          body: {},
        }),
        { params: Promise.resolve({ restaurantId: restAId }) },
      );
      expect(blocked.status).toBe(503);
    } finally {
      process.env.APP_ENV = prevEnv;
      if (prevSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
      else process.env.BETTER_AUTH_SECRET = prevSecret;
    }
  });
});
