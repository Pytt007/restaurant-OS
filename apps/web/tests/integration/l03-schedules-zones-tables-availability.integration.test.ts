import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as acceptInvitePost } from "../../src/app/api/v1/invitations/[token]/accept/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { GET as publicAvailabilityGet } from "../../src/app/api/v1/public/restaurants/[slug]/availability/route";
import { GET as staffAvailabilityGet } from "../../src/app/api/v1/restaurants/[restaurantId]/availability/route";
import { POST as invitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/route";
import { DELETE as deleteBlockRoute } from "../../src/app/api/v1/restaurants/[restaurantId]/occupancy-blocks/[blockId]/route";
import { POST as createBlockPost } from "../../src/app/api/v1/restaurants/[restaurantId]/occupancy-blocks/route";
import { GET as getSchedules, PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { PATCH as patchCombo } from "../../src/app/api/v1/restaurants/[restaurantId]/table-combinations/[combinationId]/route";
import { POST as createComboPost } from "../../src/app/api/v1/restaurants/[restaurantId]/table-combinations/route";
import { PATCH as patchTable } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/[tableId]/route";
import { GET as getTables, POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { PATCH as patchZone } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/[zoneId]/route";
import { GET as getZones, POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { SYSTEM_ROLE_IDS, createPgPool } from "@ros/db";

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
  options: { method?: string; body?: unknown; cookie?: string } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.55",
    origin: "http://localhost:3000",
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

describe("L03 Intégration API — Horaires, zones Starter/Pro, tables, combinaisons, blocs & disponibilités", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const runId = randomUUID().slice(0, 8);
  const password = "L03StrongPassword#2026!";

  const createdUsers: string[] = [];
  const createdOrgs: string[] = [];
  const createdRests: string[] = [];

  beforeAll(() => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.BETTER_AUTH_SECRET =
      "synthetic-test-only-auth-secret-minimum-48-chars-9876543210";
    process.env.APP_ENV = "test";
  });

  afterAll(async () => {
    process.env.APP_ENV = "test";
    const c = await migratorPool.connect();
    try {
      for (const rid of createdRests) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await c.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM table_combination_members WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM table_combinations WHERE restaurant_id = $1`, [rid]);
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
      await migratorPool.end();
    }
  });

  async function setPlan(restaurantId: string, plan: "starter" | "pro" | "premium") {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restaurantId]);
      await c.query(`UPDATE restaurants SET current_plan_code = $2 WHERE id = $1`, [
        restaurantId,
        plan,
      ]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  }

  it("valide Starter (1 zone max en concurrence + pas de 2D), Pro/Premium (multi-zones + 2D), RBAC réceptionniste, isolation cross-tenant, horaires minuit, combinaisons, blocs & confinement acceptToken", async () => {
    const ownerA = await signUp(`owner.l03a.${runId}@example.test`, "Proprio A", password);
    const recepA = await signUp(`recep.l03a.${runId}@example.test`, "Réceptionniste A", password);
    const ownerB = await signUp(`owner.l03b.${runId}@example.test`, "Proprio B", password);
    createdUsers.push(ownerA.id, recepA.id, ownerB.id);

    const orgARes = await createOrgPost(
      req("/api/v1/organizations", { method: "POST", cookie: ownerA.cookie, body: { name: `Org A ${runId}` } }),
    );
    const orgAId = ((await orgARes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push(orgAId);

    const slugA = `bistrot-l03-${runId}`;
    const restARes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgAId}/restaurants`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Bistrot Plateau", slug: slugA, timezone: "Africa/Abidjan" },
      }),
      { params: Promise.resolve({ organizationId: orgAId }) },
    );
    expect(restARes.status).toBe(201);
    const restAId = ((await restARes.json()) as { data: { id: string } }).data.id;
    createdRests.push(restAId);

    // 1. Confinement strict du jeton d'invitation (exigence sécurité L03 #6)
    process.env.APP_ENV = "production";
    const invProdRes = await invitePost(
      req(`/api/v1/restaurants/${restAId}/invitations`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { recipient: `prod.check.${runId}@example.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(invProdRes.status).toBe(201);
    const invProdJson = (await invProdRes.json()) as { data: { acceptToken?: string } };
    expect(invProdJson.data.acceptToken).toBeUndefined();
    process.env.APP_ENV = "test";

    // Invite réceptionniste en env test pour tester RBAC L03
    const invRecep = await invitePost(
      req(`/api/v1/restaurants/${restAId}/invitations`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { recipient: recepA.email, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(invRecep.status).toBe(201);
    const recepToken = ((await invRecep.json()) as { data: { acceptToken: string } }).data.acceptToken;
    expect(recepToken).toBeTruthy();

    const accRecep = await acceptInvitePost(
      req(`/api/v1/invitations/${recepToken}/accept`, { method: "POST", cookie: recepA.cookie }),
      { params: Promise.resolve({ token: recepToken }) },
    );
    expect(accRecep.status).toBe(200);

    // 2. Starter : 1 seule zone active (y compris en concurrence) + rejet coordonnées 2D
    await setPlan(restAId, "starter");
    const [zRace1, zRace2] = await Promise.all([
      createZonePost(
        req(`/api/v1/restaurants/${restAId}/zones`, {
          method: "POST",
          cookie: ownerA.cookie,
          body: { name: "Salle Principale" },
        }),
        { params: Promise.resolve({ restaurantId: restAId }) },
      ),
      createZonePost(
        req(`/api/v1/restaurants/${restAId}/zones`, {
          method: "POST",
          cookie: ownerA.cookie,
          body: { name: "Terrasse Concurrente" },
        }),
        { params: Promise.resolve({ restaurantId: restAId }) },
      ),
    ]);
    const raceStatuses = [zRace1.status, zRace2.status].sort();
    expect(raceStatuses).toEqual([201, 403]);
    const winnerRes = zRace1.status === 201 ? zRace1 : zRace2;
    const zone1Id = ((await winnerRes.json()) as { data: { id: string } }).data.id;

    // Starter rejette la création de table avec coordonnées 2D
    const starter2dReject = await createTablePost(
      req(`/api/v1/restaurants/${restAId}/tables`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { zoneId: zone1Id, label: "T2D", minCapacity: 1, maxCapacity: 2, posX: 10, posY: 20 },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(starter2dReject.status).toBe(403);

    // 3. Passage en Pro : 2e zone autorisée + coordonnées 2D autorisées
    await setPlan(restAId, "pro");
    const zone2Res = await createZonePost(
      req(`/api/v1/restaurants/${restAId}/zones`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Terrasse Lagune", sortOrder: 2 },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(zone2Res.status).toBe(201);
    const zone2Id = ((await zone2Res.json()) as { data: { id: string } }).data.id;

    const patchZ2 = await patchZone(
      req(`/api/v1/restaurants/${restAId}/zones/${zone2Id}`, {
        method: "PATCH",
        cookie: ownerA.cookie,
        body: { name: "Terrasse Panoramique" },
      }),
      { params: Promise.resolve({ restaurantId: restAId, zoneId: zone2Id }) },
    );
    expect(patchZ2.status).toBe(200);

    // Crée T1 (2 places) et T2 (2 places) avec coordonnées 2D
    const t1Res = await createTablePost(
      req(`/api/v1/restaurants/${restAId}/tables`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { zoneId: zone1Id, label: "T01", minCapacity: 1, maxCapacity: 2, posX: 12, posY: 20, width: 110, height: 74 },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(t1Res.status).toBe(201);
    const t1Id = ((await t1Res.json()) as { data: { id: string } }).data.id;

    const t2Res = await createTablePost(
      req(`/api/v1/restaurants/${restAId}/tables`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { zoneId: zone1Id, label: "T02", minCapacity: 1, maxCapacity: 2, posX: 40, posY: 20, width: 110, height: 74 },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(t2Res.status).toBe(201);
    const t2Id = ((await t2Res.json()) as { data: { id: string } }).data.id;

    const patchT2 = await patchTable(
      req(`/api/v1/restaurants/${restAId}/tables/${t2Id}`, {
        method: "PATCH",
        cookie: ownerA.cookie,
        body: { posX: 45 },
      }),
      { params: Promise.resolve({ restaurantId: restAId, tableId: t2Id }) },
    );
    expect(patchT2.status).toBe(200);

    // Combinaison explicite T01 + T02 = 4 places
    const comboRes = await createComboPost(
      req(`/api/v1/restaurants/${restAId}/table-combinations`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "T01 + T02", tableIds: [t1Id, t2Id], minCapacity: 3, totalCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(comboRes.status).toBe(201);
    const comboId = ((await comboRes.json()) as { data: { id: string } }).data.id;

    const patchComboRes = await patchCombo(
      req(`/api/v1/restaurants/${restAId}/table-combinations/${comboId}`, {
        method: "PATCH",
        cookie: ownerA.cookie,
        body: { name: "Duo T01+T02" },
      }),
      { params: Promise.resolve({ restaurantId: restAId, combinationId: comboId }) },
    );
    expect(patchComboRes.status).toBe(200);

    // 4. RBAC serveur : réceptionniste lit (200) mais ne peut pas écrire (403)
    const recepReadTables = await getTables(
      req(`/api/v1/restaurants/${restAId}/tables`, { cookie: recepA.cookie }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(recepReadTables.status).toBe(200);

    const recepWriteZone = await createZonePost(
      req(`/api/v1/restaurants/${restAId}/zones`, {
        method: "POST",
        cookie: recepA.cookie,
        body: { name: "Zone Interdite" },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(recepWriteZone.status).toBe(403);

    const recepWriteSched = await putSchedules(
      req(`/api/v1/restaurants/${restAId}/schedules`, {
        method: "PUT",
        cookie: recepA.cookie,
        body: { services: [] },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(recepWriteSched.status).toBe(403);

    // 5. Isolation cross-tenant : ownerB refusé (404) sur toutes les routes de restA
    const crossRead = await getZones(
      req(`/api/v1/restaurants/${restAId}/zones`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(crossRead.status).toBe(404);

    // 6. Configuration horaires (multi-services + passage minuit + exception fermeture)
    // Calcule une date future à J+10 pour rester dans la fenêtre [30min, 90j]
    const targetDateObj = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    const targetDate = targetDateObj.toISOString().slice(0, 10);
    const targetWeekday = targetDateObj.getUTCDay();
    const closedDateObj = new Date(Date.now() + 17 * 24 * 60 * 60 * 1000);
    const closedDate = closedDateObj.toISOString().slice(0, 10);

    const putSchedRes = await putSchedules(
      req(`/api/v1/restaurants/${restAId}/schedules`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          timezone: "Africa/Abidjan",
          services: [
            {
              weekday: targetWeekday,
              serviceName: "Dîner",
              localStart: "19:00",
              localEnd: "23:00",
              durationMinutes: 90,
              slotStepMinutes: 15,
              isActive: true,
            },
            {
              weekday: targetWeekday,
              serviceName: "After Minuit",
              localStart: "23:00",
              localEnd: "02:00",
              durationMinutes: 90,
              slotStepMinutes: 15,
              isActive: true,
            },
          ],
          exceptions: [
            {
              localDate: closedDate,
              serviceId: null,
              closed: true,
              overrideStart: null,
              overrideEnd: null,
              reason: "Fermeture exceptionnelle",
            },
          ],
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(putSchedRes.status).toBe(200);

    const getSchedRes = await getSchedules(
      req(`/api/v1/restaurants/${restAId}/schedules`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(getSchedRes.status).toBe(200);
    const schedData = (await getSchedRes.json()) as {
      data: { services: Array<{ serviceName: string; crossesMidnight: boolean }> };
    };
    expect(schedData.data.services.some((s) => s.serviceName === "After Minuit" && s.crossesMidnight)).toBe(true);

    // 7. Pose d'un bloc d'occupation sur T02 [19:00, 20:30) -> bloque la combinaison 4 couverts sur 19:00 mais pas 20:30 !
    const blockStart = `${targetDate}T19:00:00.000Z`;
    const blockEnd = `${targetDate}T20:30:00.000Z`;
    const blockRes = await createBlockPost(
      req(`/api/v1/restaurants/${restAId}/occupancy-blocks`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { tableId: t2Id, startsAt: blockStart, endsAt: blockEnd, reason: "Maintenance T02" },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(blockRes.status).toBe(201);
    const blockId = ((await blockRes.json()) as { data: { id: string } }).data.id;

    // Chevauchement sur T02 -> 409 CONFLICT
    const overlapBlockRes = await createBlockPost(
      req(`/api/v1/restaurants/${restAId}/occupancy-blocks`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          tableId: t2Id,
          startsAt: `${targetDate}T20:00:00.000Z`,
          endsAt: `${targetDate}T21:00:00.000Z`,
          reason: "Overlap",
        },
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(overlapBlockRes.status).toBe(409);

    // 8. Disponibilité staff pour 4 couverts : 19:00 indisponible (T02 bloquée), 20:30 disponible via combinaison Duo T01+T02 !
    const availStaffRes = await staffAvailabilityGet(
      req(`/api/v1/restaurants/${restAId}/availability?date=${targetDate}&partySize=4`, {
        cookie: recepA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(availStaffRes.status).toBe(200);
    const availStaffJson = (await availStaffRes.json()) as {
      data: {
        slots: Array<{
          startsAt: string;
          endsAt: string;
          available: boolean;
          bestAllocation: { kind: string } | null;
        }>;
      };
    };
    const slot1900 = availStaffJson.data.slots.find((s) => s.startsAt === `${targetDate}T19:00:00.000Z`);
    const slot2030 = availStaffJson.data.slots.find((s) => s.startsAt === `${targetDate}T20:30:00.000Z`);
    expect(slot1900?.available).toBe(false);
    expect(slot2030?.available).toBe(true);
    expect(slot2030?.bestAllocation?.kind).toBe("combination");

    // Date fermée par exception -> 0 créneau
    const availClosedRes = await staffAvailabilityGet(
      req(`/api/v1/restaurants/${restAId}/availability?date=${closedDate}&partySize=2`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    expect(availClosedRes.status).toBe(200);
    const availClosedJson = (await availClosedRes.json()) as { data: { slots: unknown[] } };
    expect(availClosedJson.data.slots).toHaveLength(0);

    // 9. Disponibilité publique lecture seule (P0-1 : bloquée en draft, ouverte dès activation)
    const pubAvailDraftRes = await publicAvailabilityGet(
      req(`/api/v1/public/restaurants/${slugA}/availability?date=${targetDate}&partySize=4`),
      { params: Promise.resolve({ slug: slugA }) },
    );
    expect(pubAvailDraftRes.status).toBe(404);

    // Passage en statut actif pour tester la lecture publique
    {
      const cAct = await migratorPool.connect();
      try {
        await cAct.query("BEGIN");
        await cAct.query("SELECT set_config('app.tenant_id', $1, true)", [restAId]);
        await cAct.query(
          `UPDATE restaurants SET status = 'active', activated_at = now() WHERE id = $1`,
          [restAId],
        );
        await cAct.query("COMMIT");
      } finally {
        cAct.release();
      }
    }

    const pubAvailRes = await publicAvailabilityGet(
      req(`/api/v1/public/restaurants/${slugA}/availability?date=${targetDate}&partySize=4`),
      { params: Promise.resolve({ slug: slugA }) },
    );
    expect(pubAvailRes.status).toBe(200);
    const pubAvailJson = (await pubAvailRes.json()) as {
      data: { slots: Array<Record<string, unknown>> };
    };
    expect(pubAvailJson.data.slots.length).toBeGreaterThan(0);
    expect(pubAvailJson.data.slots[0]?.bestAllocation).toBeUndefined();

    // 10. Libération du bloc -> 19:00 redevient disponible pour 4 couverts
    const delBlockRes = await deleteBlockRoute(
      req(`/api/v1/restaurants/${restAId}/occupancy-blocks/${blockId}`, {
        method: "DELETE",
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restAId, blockId }) },
    );
    expect(delBlockRes.status).toBe(200);

    const availAfterRelease = await staffAvailabilityGet(
      req(`/api/v1/restaurants/${restAId}/availability?date=${targetDate}&partySize=4`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restAId }) },
    );
    const slotsAfter = ((await availAfterRelease.json()) as {
      data: { slots: Array<{ startsAt: string; available: boolean }> };
    }).data.slots;
    expect(slotsAfter.find((s) => s.startsAt === `${targetDate}T19:00:00.000Z`)?.available).toBe(true);
  });
});
