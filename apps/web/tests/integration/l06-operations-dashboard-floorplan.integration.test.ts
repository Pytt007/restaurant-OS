import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as acceptInvitePost } from "../../src/app/api/v1/invitations/[token]/accept/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { GET as getDashboard } from "../../src/app/api/v1/restaurants/[restaurantId]/dashboard/route";
import { POST as createInvitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/route";
import { POST as createBlockPost } from "../../src/app/api/v1/restaurants/[restaurantId]/occupancy-blocks/route";
import { POST as checkInPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/check-in/route";
import { POST as confirmPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/confirm/route";
import { POST as reassignPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/reassign/route";
import { GET as getReservationDetail } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/route";
import { POST as seatPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/seat/route";
import {
  GET as listReservations,
  POST as staffCreateResPost,
} from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { POST as createRolePost } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import {
  GET as listTables,
  POST as createTablePost,
} from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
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
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.96",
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

describe("L06 Intégration PG16 — Dashboard, Calendrier, Réservations opérationnelles, Plan 2D, Concurrence & RBAC/RLS", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const runId = randomUUID().slice(0, 8);
  const password = "L06OperationsPassword#2026!";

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
        await c.query(`DELETE FROM invitations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE restaurant_id = $1)`, [rid]);
        await c.query(`DELETE FROM roles WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [rid]);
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
        await c.query("COMMIT");
      }
      for (const oid of createdOrgs) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.user_id', $1, true)", [createdUsers[0] ?? ""]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [oid]);
        await c.query("COMMIT");
      }
      for (const uid of createdUsers) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await c.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
        await c.query("COMMIT");
      }
    } finally {
      c.release();
      await migratorPool.end();
    }
  });

  it("valide dashboard KPIs réels, passage minuit, filtres réservations, plan 2D, concurrence réaffectation, Starter vs Pro/Premium et isolation RBAC/RLS", async () => {
    // 1. Seed Owner A (Premium restaurant A + Starter restaurant S) et Owner B (isolation)
    const ownerA = await signUp(`owner.a.l06.${runId}@example.test`, "Owner A L06", password);
    const ownerB = await signUp(`owner.b.l06.${runId}@example.test`, "Owner B L06", password);
    const dashOnlyUser = await signUp(`dashonly.l06.${runId}@example.test`, "Dash Only", password);
    const noDashUser = await signUp(`nodash.l06.${runId}@example.test`, "No Dash", password);
    createdUsers.push(ownerA.id, ownerB.id, dashOnlyUser.id, noDashUser.id);

    const orgA = (
      (await (
        await createOrgPost(
          req("/api/v1/organizations", {
            method: "POST",
            cookie: ownerA.cookie,
            body: { name: `Org A L06 ${runId}` },
          }),
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdOrgs.push(orgA);

    // Restaurant A : Premium avec fuseau Europe/Paris et service traversant minuit
    const restA = (
      (await (
        await createRestaurantPost(
          req(`/api/v1/organizations/${orgA}/restaurants`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: {
              name: `Atelier Minuit ${runId}`,
              slug: `atelier-minuit-${runId}`,
              timezone: "Europe/Paris",
            },
          }),
          { params: Promise.resolve({ organizationId: orgA }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdRests.push(restA);

    // Passe Restaurant A en Premium sous contexte RLS tenant pour tester les rôles personnalisés RBAC + PII minimization
    const mc1 = await migratorPool.connect();
    try {
      await mc1.query("BEGIN");
      await mc1.query("SELECT set_config('app.tenant_id', $1, true)", [restA]);
      const upA = await mc1.query(
        `UPDATE restaurants SET current_plan_code = 'premium' WHERE id = $1`,
        [restA],
      );
      expect(upA.rowCount).toBe(1);
      await mc1.query("COMMIT");
    } finally {
      mc1.release();
    }

    // Restaurant S : Starter (1 zone max, plan 2D interdit)
    const restStarter = (
      (await (
        await createRestaurantPost(
          req(`/api/v1/organizations/${orgA}/restaurants`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: {
              name: `Bistrot Starter ${runId}`,
              slug: `bistrot-starter-${runId}`,
              timezone: "Africa/Abidjan",
            },
          }),
          { params: Promise.resolve({ organizationId: orgA }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;
    createdRests.push(restStarter);
    const mc2 = await migratorPool.connect();
    try {
      await mc2.query("BEGIN");
      await mc2.query("SELECT set_config('app.tenant_id', $1, true)", [restStarter]);
      const upS = await mc2.query(
        `UPDATE restaurants SET current_plan_code = 'starter' WHERE id = $1`,
        [restStarter],
      );
      expect(upS.rowCount).toBe(1);
      await mc2.query("COMMIT");
    } finally {
      mc2.release();
    }

    // 2. Configure zones + 3 tables avec coordonnées 2D sur Restaurant A
    const zMain = (
      (await (
        await createZonePost(
          req(`/api/v1/restaurants/${restA}/zones`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { name: "Salle principale" },
          }),
          { params: Promise.resolve({ restaurantId: restA }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const zTerrasse = (
      (await (
        await createZonePost(
          req(`/api/v1/restaurants/${restA}/zones`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { name: "Terrasse", sortOrder: 2 },
          }),
          { params: Promise.resolve({ restaurantId: restA }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const t1 = (
      (await (
        await createTablePost(
          req(`/api/v1/restaurants/${restA}/tables`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { zoneId: zMain, label: "T01", minCapacity: 1, maxCapacity: 4, posX: 12, posY: 20 },
          }),
          { params: Promise.resolve({ restaurantId: restA }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const t2 = (
      (await (
        await createTablePost(
          req(`/api/v1/restaurants/${restA}/tables`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { zoneId: zMain, label: "T02", minCapacity: 1, maxCapacity: 4, posX: 44, posY: 20 },
          }),
          { params: Promise.resolve({ restaurantId: restA }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const t3 = (
      (await (
        await createTablePost(
          req(`/api/v1/restaurants/${restA}/tables`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { zoneId: zTerrasse, label: "T03", minCapacity: 1, maxCapacity: 4, posX: 70, posY: 50 },
          }),
          { params: Promise.resolve({ restaurantId: restA }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    // Starter zone + table sans 2D + vérifie refus 403 si coordonnées 2D envoyées sur Starter
    const zStarter = (
      (await (
        await createZonePost(
          req(`/api/v1/restaurants/${restStarter}/zones`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { name: "Salle unique" },
          }),
          { params: Promise.resolve({ restaurantId: restStarter }) },
        )
      ).json()) as { data: { id: string } }
    ).data.id;

    const starter2dDenied = await createTablePost(
      req(`/api/v1/restaurants/${restStarter}/tables`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { zoneId: zStarter, label: "S01", minCapacity: 1, maxCapacity: 4, posX: 10, posY: 10 },
      }),
      { params: Promise.resolve({ restaurantId: restStarter }) },
    );
    expect(starter2dDenied.status).toBe(403);

    const starterTableOk = await createTablePost(
      req(`/api/v1/restaurants/${restStarter}/tables`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { zoneId: zStarter, label: "S01", minCapacity: 1, maxCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restStarter }) },
    );
    expect(starterTableOk.status).toBe(201);

    const starterFloorRes = await listTables(
      req(`/api/v1/restaurants/${restStarter}/tables?includeOccupancy=true`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restStarter }) },
    );
    expect(starterFloorRes.status).toBe(200);
    const starterFloorJson = (await starterFloorRes.json()) as {
      data: { entitlements: { floorPlan2D: boolean }; tables: Array<{ layout2d: unknown }> };
    };
    expect(starterFloorJson.data.entitlements.floorPlan2D).toBe(false);
    expect(starterFloorJson.data.tables[0]?.layout2d).toBeNull();

    // 3. Horaires avec service traversant minuit (20:00 -> 02:00 Europe/Paris) sur J+3
    const targetDayDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const targetDate = targetDayDate.toISOString().slice(0, 10);
    const nextDate = new Date(targetDayDate.getTime() + 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const targetWeekday = new Date(`${targetDate}T12:00:00Z`).getUTCDay();

    const schedPut = await putSchedules(
      req(`/api/v1/restaurants/${restA}/schedules`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          timezone: "Europe/Paris",
          confirmationMode: "auto",
          pendingTtlMinutes: 60,
          selfCancelCutoffHours: 2,
          services: [
            {
              weekday: targetWeekday,
              serviceName: "Dîner Nocturne",
              localStart: "20:00",
              localEnd: "02:00",
              durationMinutes: 90,
              slotStepMinutes: 15,
              isActive: true,
            },
          ],
          exceptions: [],
        },
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(schedPut.status).toBe(200);
    const nightServiceId = (
      (await schedPut.json()) as { data: { services: Array<{ id: string }> } }
    ).data.services[0]!.id;

    // 4. Crée 1 réservation confirmée à 20:00 Europe/Paris (19:00 UTC en novembre) sur T01
    //    et 1 réservation confirmée après minuit à 00:30 Europe/Paris J+1 (23:30 UTC J) sur T02
    const r1Res = await staffCreateResPost(
      req(`/api/v1/restaurants/${restA}/reservations`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l06-r1-${runId}` },
        body: {
          name: "Awa Koné",
          phone: "+2250701112233",
          partySize: 2,
          startsAt: `${targetDate}T19:00:00.000Z`, // 20:00 Europe/Paris (UTC+1)
          source: "staff",
          preferredTableId: t1,
        },
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(r1Res.status).toBe(201);
    const r1 = ((await r1Res.json()) as { data: { reservation: { id: string; publicReference: string; version: number } } }).data.reservation;

    const rMidnightRes = await staffCreateResPost(
      req(`/api/v1/restaurants/${restA}/reservations`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l06-rmid-${runId}` },
        body: {
          name: "Moussa Diallo",
          phone: "+2250704445566",
          partySize: 4,
          startsAt: `${targetDate}T23:30:00.000Z`, // 00:30 J+1 Europe/Paris (service nocturne de targetDate !)
          source: "staff",
          preferredTableId: t2,
        },
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(rMidnightRes.status).toBe(201);
    const rMidnight = ((await rMidnightRes.json()) as { data: { reservation: { id: string; version: number } } }).data.reservation;

    // Passe en mode manuel pour créer 1 demande pending sur T02 à 20:00 Europe/Paris
    await putSchedules(
      req(`/api/v1/restaurants/${restA}/schedules`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          timezone: "Europe/Paris",
          confirmationMode: "manual",
          pendingTtlMinutes: 60,
          selfCancelCutoffHours: 2,
          services: [
            {
              id: nightServiceId,
              weekday: targetWeekday,
              serviceName: "Dîner Nocturne",
              localStart: "20:00",
              localEnd: "02:00",
              durationMinutes: 90,
              slotStepMinutes: 15,
              isActive: true,
            },
          ],
          exceptions: [],
        },
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );

    const rPendingRes = await staffCreateResPost(
      req(`/api/v1/restaurants/${restA}/reservations`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `l06-rpend-${runId}` },
        body: {
          name: "Fatou Bamba",
          phone: "+2250707778899",
          partySize: 3,
          startsAt: `${targetDate}T19:00:00.000Z`, // 20:00 Europe/Paris -> allouée sur T02
          source: "staff",
          preferredTableId: t2,
        },
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(rPendingRes.status).toBe(201);
    const rPending = ((await rPendingRes.json()) as { data: { reservation: { id: string; version: number } } }).data.reservation;

    // 5. Dashboard opérationnel sur targetDate : doit inclure la résa post-minuit (00:30 J+1) et NE PAS la recompter le lendemain
    const dashTargetRes = await getDashboard(
      req(`/api/v1/restaurants/${restA}/dashboard?date=${targetDate}&range=day`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(dashTargetRes.status).toBe(200);
    const dashTarget = ((await dashTargetRes.json()) as {
      data: {
        period: { crossesMidnight: boolean };
        kpis: { reservationsTotal: number; confirmedCount: number; pendingCount: number; expectedCovers: number };
        occupancy: { assignedCovers: number; totalActiveCapacity: number };
        upcomingArrivals: Array<{ customerName: string; localStartTime: string }>;
      };
    }).data;

    expect(dashTarget.period.crossesMidnight).toBe(true);
    expect(dashTarget.kpis.reservationsTotal).toBe(3);
    expect(dashTarget.kpis.confirmedCount).toBe(2);
    expect(dashTarget.kpis.pendingCount).toBe(1);
    expect(dashTarget.kpis.expectedCovers).toBe(9); // 2 + 4 + 3
    expect(dashTarget.occupancy.totalActiveCapacity).toBe(12); // T01(4)+T02(4)+T03(4)
    expect(dashTarget.upcomingArrivals.some((u) => u.customerName === "Moussa Diallo" && u.localStartTime === "00:30")).toBe(true);

    // Le lendemain `nextDate` ne doit PAS inclure Moussa Diallo (00:30 appartient au service nocturne de targetDate)
    const dashNextRes = await getDashboard(
      req(`/api/v1/restaurants/${restA}/dashboard?date=${nextDate}&range=day`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(dashNextRes.status).toBe(200);
    const dashNext = ((await dashNextRes.json()) as {
      data: { kpis: { reservationsTotal: number } };
    }).data;
    expect(dashNext.kpis.reservationsTotal).toBe(0);

    // 6. Filtres de liste réservations (search, state, zoneId, date) + détail & historique
    const searchRes = await listReservations(
      req(`/api/v1/restaurants/${restA}/reservations?date=${targetDate}&search=Fatou&state=pending`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      data: { reservations: Array<{ id: string; customer: { name: string }; zoneIds: string[] }> };
    };
    expect(searchJson.data.reservations).toHaveLength(1);
    expect(searchJson.data.reservations[0]?.id).toBe(rPending.id);
    expect(searchJson.data.reservations[0]?.zoneIds).toContain(zMain);

    const detailRes = await getReservationDetail(
      req(`/api/v1/restaurants/${restA}/reservations/${r1.id}`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restA, reservationId: r1.id }) },
    );
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      data: { reservation: { id: string }; events: Array<{ eventType: string }> };
    };
    expect(detailJson.data.events.some((e) => e.eventType === "reservation_created_confirmed")).toBe(
      true,
    );

    // 7. Plan de salle 2D occupation réelle à 20:00 Europe/Paris : T01 occupied, T02 pending, T03 free (puis blocked)
    const floorBeforeBlock = await listTables(
      req(
        `/api/v1/restaurants/${restA}/tables?includeOccupancy=true&date=${targetDate}&time=20:00`,
        { cookie: ownerA.cookie },
      ),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(floorBeforeBlock.status).toBe(200);
    const floorJson = (await floorBeforeBlock.json()) as {
      data: {
        entitlements: { floorPlan2D: boolean };
        occupancy: { tableStatuses: Record<string, { status: string; reservation: { customerName: string } | null }> };
      };
    };
    expect(floorJson.data.entitlements.floorPlan2D).toBe(true);
    expect(floorJson.data.occupancy.tableStatuses[t1]?.status).toBe("occupied");
    expect(floorJson.data.occupancy.tableStatuses[t1]?.reservation?.customerName).toBe("Awa Koné");
    expect(floorJson.data.occupancy.tableStatuses[t2]?.status).toBe("pending");
    expect(floorJson.data.occupancy.tableStatuses[t3]?.status).toBe("free");

    // 8. Concurrence de réaffectation vers T03 : r1 et rPending tentent simultanément de prendre T03 à 20:00 -> 1 seul réussit (200), l'autre échoue (409) sans perdre son hold !
    const [re1, re2] = await Promise.all([
      reassignPost(
        req(`/api/v1/restaurants/${restA}/reservations/${r1.id}/reassign`, {
          method: "POST",
          cookie: ownerA.cookie,
          body: { expectedVersion: r1.version, tableId: t3 },
        }),
        { params: Promise.resolve({ restaurantId: restA, reservationId: r1.id }) },
      ),
      reassignPost(
        req(`/api/v1/restaurants/${restA}/reservations/${rPending.id}/reassign`, {
          method: "POST",
          cookie: ownerA.cookie,
          body: { expectedVersion: rPending.version, tableId: t3 },
        }),
        { params: Promise.resolve({ restaurantId: restA, reservationId: rPending.id }) },
      ),
    ]);

    const statuses = [re1.status, re2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    // Conflit de version optimiste (stale version=1 sur la gagnante désormais v2) -> 409 CONFLICT
    const winnerId = re1.status === 200 ? r1.id : rPending.id;
    const staleReassign = await reassignPost(
      req(`/api/v1/restaurants/${restA}/reservations/${winnerId}/reassign`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { expectedVersion: 1, tableId: t1 },
      }),
      { params: Promise.resolve({ restaurantId: restA, reservationId: winnerId }) },
    );
    expect(staleReassign.status).toBe(409);

    // Placement contrôlé sur check-in -> seat (rMidnight)
    const ciRes = await checkInPost(
      req(`/api/v1/restaurants/${restA}/reservations/${rMidnight.id}/check-in`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { expectedVersion: rMidnight.version },
      }),
      { params: Promise.resolve({ restaurantId: restA, reservationId: rMidnight.id }) },
    );
    expect(ciRes.status).toBe(200);
    const ciJson = (await ciRes.json()) as { data: { version: number } };

    const seatRes = await seatPost(
      req(`/api/v1/restaurants/${restA}/reservations/${rMidnight.id}/seat`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { expectedVersion: ciJson.data.version, tableId: t3 },
      }),
      { params: Promise.resolve({ restaurantId: restA, reservationId: rMidnight.id }) },
    );
    expect(seatRes.status).toBe(200);
    const seatJson = (await seatRes.json()) as { data: { state: string; tableIds: string[] } };
    expect(seatJson.data.state).toBe("seated");
    expect(seatJson.data.tableIds).toEqual([t3]);

    // 9. Isolation multi-tenant (Tenant B -> Tenant A) : 404 sans fuite
    const idorDash = await getDashboard(
      req(`/api/v1/restaurants/${restA}/dashboard?date=${targetDate}`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(idorDash.status).toBe(404);

    const idorFloor = await listTables(
      req(`/api/v1/restaurants/${restA}/tables?includeOccupancy=true&date=${targetDate}`, {
        cookie: ownerB.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(idorFloor.status).toBe(404);

    // 10. RBAC & minimisation PII (rôles personnalisés Premium) :
    //     - Role A : `dashboard:read` + `table:read` SANS `reservation:read` => agrégats OK, ZERO PII client exposée !
    //     - Role B : `table:read` SANS `dashboard:read` => 403 FORBIDDEN sur `/dashboard` !
    const roleDashOnlyRes = await createRolePost(
      req(`/api/v1/restaurants/${restA}/roles`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          code: "analyste_sans_pii",
          label: "Analyste sans PII",
          permissions: ["dashboard:read", "table:read"],
        },
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(roleDashOnlyRes.status).toBe(201);
    const roleDashOnlyId = ((await roleDashOnlyRes.json()) as { data: { id: string } }).data.id;

    const roleNoDashRes = await createRolePost(
      req(`/api/v1/restaurants/${restA}/roles`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          code: "salle_seule",
          label: "Salle seule",
          permissions: ["table:read"],
        },
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(roleNoDashRes.status).toBe(201);
    const roleNoDashId = ((await roleNoDashRes.json()) as { data: { id: string } }).data.id;

    const inv1 = (
      (await (
        await createInvitePost(
          req(`/api/v1/restaurants/${restA}/invitations`, {
            method: "POST",
            cookie: ownerA.cookie,
            headers: { "idempotency-key": `l06-inv1-${runId}` },
            body: { recipient: dashOnlyUser.email, roleId: roleDashOnlyId },
          }),
          { params: Promise.resolve({ restaurantId: restA }) },
        )
      ).json()) as { data: { acceptToken: string } }
    ).data.acceptToken;

    const acc1 = await acceptInvitePost(
      req(`/api/v1/invitations/${inv1}/accept`, {
        method: "POST",
        cookie: dashOnlyUser.cookie,
        headers: { "idempotency-key": `l06-acc1-${runId}` },
        body: {},
      }),
      { params: Promise.resolve({ token: inv1 }) },
    );
    expect(acc1.status).toBe(200);

    const inv2 = (
      (await (
        await createInvitePost(
          req(`/api/v1/restaurants/${restA}/invitations`, {
            method: "POST",
            cookie: ownerA.cookie,
            headers: { "idempotency-key": `l06-inv2-${runId}` },
            body: { recipient: noDashUser.email, roleId: roleNoDashId },
          }),
          { params: Promise.resolve({ restaurantId: restA }) },
        )
      ).json()) as { data: { acceptToken: string } }
    ).data.acceptToken;

    const acc2 = await acceptInvitePost(
      req(`/api/v1/invitations/${inv2}/accept`, {
        method: "POST",
        cookie: noDashUser.cookie,
        headers: { "idempotency-key": `l06-acc2-${runId}` },
        body: {},
      }),
      { params: Promise.resolve({ token: inv2 }) },
    );
    expect(acc2.status).toBe(200);

    // Vérifie minimisation PII sur /dashboard et /tables pour dashOnlyUser (sans reservation:read)
    const dashNoPiiRes = await getDashboard(
      req(`/api/v1/restaurants/${restA}/dashboard?date=${targetDate}`, {
        cookie: dashOnlyUser.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(dashNoPiiRes.status).toBe(200);
    const dashNoPiiText = await dashNoPiiRes.text();
    expect(dashNoPiiText).not.toContain("Awa Koné");
    expect(dashNoPiiText).not.toContain("Moussa Diallo");
    expect(dashNoPiiText).not.toContain("+225");
    const dashNoPiiJson = JSON.parse(dashNoPiiText) as {
      data: { canReadReservations: boolean; upcomingArrivals: unknown[]; kpis: { reservationsTotal: number } };
    };
    expect(dashNoPiiJson.data.canReadReservations).toBe(false);
    expect(dashNoPiiJson.data.upcomingArrivals).toEqual([]);
    expect(dashNoPiiJson.data.kpis.reservationsTotal).toBe(3);

    const floorNoPiiRes = await listTables(
      req(
        `/api/v1/restaurants/${restA}/tables?includeOccupancy=true&date=${targetDate}&time=20:00`,
        { cookie: dashOnlyUser.cookie },
      ),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(floorNoPiiRes.status).toBe(200);
    const floorNoPiiText = await floorNoPiiRes.text();
    expect(floorNoPiiText).not.toContain("Awa Koné");
    expect(floorNoPiiText).not.toContain("Fatou Bamba");

    // Vérifie 403 FORBIDDEN sur /dashboard pour noDashUser (sans dashboard:read)
    const forbiddenDash = await getDashboard(
      req(`/api/v1/restaurants/${restA}/dashboard?date=${targetDate}`, {
        cookie: noDashUser.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(forbiddenDash.status).toBe(403);

    // Vérifie blocage manuel reflété dans le plan 2D (`blocked`) + confirmation pending restante si encore pending
    const blkRes = await createBlockPost(
      req(`/api/v1/restaurants/${restA}/occupancy-blocks`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          tableId: t1,
          startsAt: `${targetDate}T21:30:00.000Z`,
          endsAt: `${targetDate}T22:30:00.000Z`,
          reason: "Maintenance éclairage",
        },
      }),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    expect(blkRes.status).toBe(201);

    const floorBlocked = await listTables(
      req(
        `/api/v1/restaurants/${restA}/tables?includeOccupancy=true&date=${targetDate}&time=22:45`,
        { cookie: ownerA.cookie },
      ),
      { params: Promise.resolve({ restaurantId: restA }) },
    );
    const floorBlockedJson = (await floorBlocked.json()) as {
      data: { occupancy: { tableStatuses: Record<string, { status: string }> } };
    };
    expect(floorBlockedJson.data.occupancy.tableStatuses[t1]?.status).toBe("blocked");

    // Confirme rPending (si sa version a bougé à 2 lors de la course, récupère sa version courante)
    const latestPendingRes = await getReservationDetail(
      req(`/api/v1/restaurants/${restA}/reservations/${rPending.id}`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restA, reservationId: rPending.id }) },
    );
    const latestPendingVer = (
      (await latestPendingRes.json()) as { data: { reservation: { version: number } } }
    ).data.reservation.version;
    const confRes = await confirmPost(
      req(`/api/v1/restaurants/${restA}/reservations/${rPending.id}/confirm`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { expectedVersion: latestPendingVer },
      }),
      { params: Promise.resolve({ restaurantId: restA, reservationId: rPending.id }) },
    );
    expect(confRes.status).toBe(200);
  });
});
