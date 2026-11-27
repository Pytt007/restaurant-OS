import {
  computeDashboardOverview,
  computeFloorPlanTableStatuses,
  getWeekStartMonday,
  localDateTimeToUtc,
  reservationBelongsToOperationalWindow,
  resolveEffectiveServiceWindows,
  resolveOperationalDateWindow,
  utcToLocalTimeString,
  type DiningTableSpec,
  type OperationalBlockRecord,
  type OperationalReservationRecord,
  type ServiceScheduleRule,
} from "../src/index";
import { describe, expect, it } from "vitest";

const OVERNIGHT_SCHEDULES: ServiceScheduleRule[] = [
  {
    id: "svc-dinner",
    weekday: 5, // Vendredi
    serviceName: "Dîner tardif",
    localStart: "20:00",
    localEnd: "02:00",
    durationMinutes: 90,
    slotStepMinutes: 15,
    isActive: true,
  },
];

const SAMPLE_TABLES: DiningTableSpec[] = [
  { id: "t1", zoneId: "z1", label: "T01", minCapacity: 1, maxCapacity: 2, isActive: true, zoneIsActive: true },
  { id: "t2", zoneId: "z1", label: "T02", minCapacity: 2, maxCapacity: 4, isActive: true, zoneIsActive: true },
  { id: "t3", zoneId: "z1", label: "T03", minCapacity: 2, maxCapacity: 6, isActive: true, zoneIsActive: true },
  { id: "t4", zoneId: "z1", label: "T04", minCapacity: 2, maxCapacity: 4, isActive: false, zoneIsActive: true },
];

describe("Lot 6 — Opérations domaine (fuseaux horaires, passages à minuit, KPIs dashboard, plan 2D)", () => {
  it("rattache une réservation post-minuit (00:30 J+1) au service nocturne du jour J (20:00 -> 02:00)", () => {
    // Vendredi 2026-12-04 (Africa/Abidjan = UTC+0)
    const fridayWindow = resolveOperationalDateWindow({
      localDate: "2026-12-04",
      range: "day",
      timeZone: "Africa/Abidjan",
      schedules: OVERNIGHT_SCHEDULES,
      exceptions: [],
    });
    expect(fridayWindow.crossesMidnight).toBe(true);
    expect(fridayWindow.queryEndUtc.toISOString()).toBe("2026-12-05T02:00:00.000Z");

    const afterMidnightSlot = localDateTimeToUtc("2026-12-05", "00:30", "Africa/Abidjan");
    expect(
      reservationBelongsToOperationalWindow({
        reservation: { startsAtUtc: afterMidnightSlot, serviceId: "svc-dinner" },
        window: fridayWindow,
        timeZone: "Africa/Abidjan",
      }),
    ).toBe(true);

    // Le samedi 2026-12-05 ne doit PAS compter en double la réservation de 00:30 appartenant au dîner du vendredi
    const saturdayWindow = resolveOperationalDateWindow({
      localDate: "2026-12-05",
      range: "day",
      timeZone: "Africa/Abidjan",
      schedules: OVERNIGHT_SCHEDULES,
      exceptions: [],
    });
    const prevOvernight = resolveEffectiveServiceWindows(
      "2026-12-04",
      "Africa/Abidjan",
      OVERNIGHT_SCHEDULES,
      [],
    ).filter((w) => w.crossesMidnight);

    expect(
      reservationBelongsToOperationalWindow({
        reservation: { startsAtUtc: afterMidnightSlot, serviceId: "svc-dinner" },
        window: saturdayWindow,
        timeZone: "Africa/Abidjan",
        prevDayOvernightWindows: prevOvernight,
      }),
    ).toBe(false);
  });

  it("gère un fuseau horaire non-UTC (Europe/Paris UTC+1 en hiver) sans décalage d'heure locale", () => {
    const startUtc = localDateTimeToUtc("2026-12-04", "20:00", "Europe/Paris");
    expect(startUtc.toISOString()).toBe("2026-12-04T19:00:00.000Z");
    expect(utcToLocalTimeString(startUtc, "Europe/Paris")).toBe("20:00");
    expect(getWeekStartMonday("2026-12-06")).toBe("2026-11-30"); // Dimanche -> lundi de la même semaine
  });

  it("calcule exactement les KPIs officiels V4.2 du dashboard et la capacité active", () => {
    const fridayWindow = resolveOperationalDateWindow({
      localDate: "2026-12-04",
      range: "day",
      timeZone: "Africa/Abidjan",
      schedules: OVERNIGHT_SCHEDULES,
      exceptions: [],
    });

    const records: OperationalReservationRecord[] = [
      {
        id: "r1",
        publicReference: "ROS-AAA11111",
        customerName: "Awa",
        partySize: 4,
        serviceId: "svc-dinner",
        serviceName: "Dîner tardif",
        startsAtUtc: new Date("2026-12-04T20:00:00.000Z"),
        endsAtUtc: new Date("2026-12-04T21:30:00.000Z"),
        state: "confirmed",
        source: "public",
        expiresAtUtc: null,
        version: 1,
        tableIds: ["t2"],
        tableLabels: ["T02"],
      },
      {
        id: "r2",
        publicReference: "ROS-BBB22222",
        customerName: "Koffi",
        partySize: 2,
        serviceId: "svc-dinner",
        serviceName: "Dîner tardif",
        startsAtUtc: new Date("2026-12-04T20:30:00.000Z"),
        endsAtUtc: new Date("2026-12-04T22:00:00.000Z"),
        state: "pending",
        source: "widget",
        expiresAtUtc: new Date("2026-12-04T19:30:00.000Z"),
        version: 1,
        tableIds: ["t1"],
        tableLabels: ["T01"],
      },
      {
        id: "r3",
        publicReference: "ROS-CCC33333",
        customerName: "Moussa",
        partySize: 6,
        serviceId: "svc-dinner",
        serviceName: "Dîner tardif",
        startsAtUtc: new Date("2026-12-05T00:15:00.000Z"),
        endsAtUtc: new Date("2026-12-05T01:45:00.000Z"),
        state: "canceled",
        expiresAtUtc: null,
        version: 2,
        tableIds: [],
        tableLabels: [],
      },
    ];

    const overview = computeDashboardOverview({
      reservations: records,
      tables: SAMPLE_TABLES,
      window: fridayWindow,
      timeZone: "Africa/Abidjan",
      nowUtc: new Date("2026-12-04T18:00:00.000Z"),
    });

    // Actives/prévues = r1 (confirmed) + r2 (pending) ; r3 annulée comptée dans canceledCount
    expect(overview.kpis.reservationsTotal).toBe(2);
    expect(overview.kpis.confirmedCount).toBe(1);
    expect(overview.kpis.pendingCount).toBe(1);
    expect(overview.kpis.canceledCount).toBe(1);
    expect(overview.kpis.expectedCovers).toBe(6); // 4 + 2 (annulée exclue)
    // Capacité active = T01(2) + T02(4) + T03(6) = 12 (T04 inactive exclue)
    expect(overview.occupancy.totalActiveCapacity).toBe(12);
    expect(overview.occupancy.assignedCovers).toBe(6);
    expect(overview.occupancy.ratioPercent).toBe(50);
    expect(overview.sourceBreakdown).toEqual({ public: 1, widget: 1, staff: 0, imported: 0 });
    expect(overview.nextPendingExpiresAt).toBe("2026-12-04T19:30:00.000Z");
    expect(overview.upcomingReservationIds).toEqual(["r1", "r2"]);
    expect(overview.timeline.some((b) => b.label === "20:00" && b.coversCount === 6 && b.isPeak)).toBe(
      true,
    );
  });

  it("évalue les statuts exacts du plan de salle 2D selon [début, fin) semi-ouvert (adjacent non chevauchant)", () => {
    const reservations: OperationalReservationRecord[] = [
      {
        id: "r1",
        publicReference: "ROS-11111111",
        customerName: "Awa",
        partySize: 4,
        serviceId: "svc-dinner",
        serviceName: "Dîner",
        startsAtUtc: new Date("2026-12-04T20:00:00.000Z"),
        endsAtUtc: new Date("2026-12-04T21:30:00.000Z"),
        state: "seated",
        expiresAtUtc: null,
        version: 3,
        tableIds: ["t2"],
        tableLabels: ["T02"],
      },
      {
        id: "r2",
        publicReference: "ROS-22222222",
        customerName: "Koffi",
        partySize: 2,
        serviceId: "svc-dinner",
        serviceName: "Dîner",
        startsAtUtc: new Date("2026-12-04T20:00:00.000Z"),
        endsAtUtc: new Date("2026-12-04T21:30:00.000Z"),
        state: "pending",
        expiresAtUtc: new Date("2026-12-04T19:30:00.000Z"),
        version: 1,
        tableIds: ["t1"],
        tableLabels: ["T01"],
      },
    ];
    const blocks: OperationalBlockRecord[] = [
      {
        id: "b1",
        tableId: "t3",
        startsAtUtc: new Date("2026-12-04T20:00:00.000Z"),
        endsAtUtc: new Date("2026-12-04T21:00:00.000Z"),
        reason: "VIP",
        blockKind: "manual",
      },
    ];

    const at2030 = computeFloorPlanTableStatuses({
      tables: SAMPLE_TABLES,
      reservations,
      occupancyBlocks: blocks,
      windowStartUtc: new Date("2026-12-04T20:30:00.000Z"),
      windowEndUtc: new Date("2026-12-04T20:45:00.000Z"),
    });
    expect(Object.fromEntries(at2030.map((s) => [s.tableId, s.status]))).toEqual({
      t1: "pending",
      t2: "occupied",
      t3: "blocked",
      t4: "inactive",
    });

    // Créneau adjacent [21:30, 21:45) : les réservations finissant à 21:30 sont libérées (DEC-064)
    const at2130 = computeFloorPlanTableStatuses({
      tables: SAMPLE_TABLES,
      reservations,
      occupancyBlocks: blocks,
      windowStartUtc: new Date("2026-12-04T21:30:00.000Z"),
      windowEndUtc: new Date("2026-12-04T21:45:00.000Z"),
    });
    expect(Object.fromEntries(at2130.map((s) => [s.tableId, s.status]))).toEqual({
      t1: "free",
      t2: "free",
      t3: "free",
      t4: "inactive",
    });
  });
});
