import { describe, expect, it } from "vitest";
import {
  AVAILABILITY_POLICY_V42,
  canAddActiveZone,
  canUseFloorPlan2D,
  computeAvailabilitySlots,
  evaluateTableAllocations,
  intervalsOverlap,
  isOvernightService,
  isValidIanaTimeZone,
  localDateTimeToUtc,
  resolveEffectiveServiceWindows,
  type DiningTableSpec,
  type ScheduleExceptionRule,
  type ServiceScheduleRule,
  type TableCombinationSpec,
} from "../src/availability";

const BASE_TABLES: DiningTableSpec[] = [
  { id: "t1", zoneId: "z1", label: "T01", minCapacity: 1, maxCapacity: 2, isActive: true, zoneIsActive: true },
  { id: "t2", zoneId: "z1", label: "T02", minCapacity: 1, maxCapacity: 2, isActive: true, zoneIsActive: true },
  { id: "t3", zoneId: "z1", label: "T03", minCapacity: 2, maxCapacity: 4, isActive: true, zoneIsActive: true },
  { id: "t4", zoneId: "z2", label: "T04", minCapacity: 4, maxCapacity: 6, isActive: true, zoneIsActive: true },
];

const BASE_COMBOS: TableCombinationSpec[] = [
  {
    id: "c1",
    name: "T01 + T02",
    minCapacity: 3,
    totalCapacity: 4,
    isActive: true,
    memberTableIds: ["t1", "t2"],
  },
  {
    id: "c2",
    name: "T03 + T04",
    minCapacity: 6,
    totalCapacity: 10,
    isActive: true,
    memberTableIds: ["t3", "t4"],
  },
];

describe("L03 @ros/domain — Horaires, fuseaux IANA, combinaisons & moteur de disponibilité", () => {
  it("préserve strictement les constantes V4.2 (DEC-062) et les limites de formules", () => {
    expect(AVAILABILITY_POLICY_V42.slotStepMinutes).toBe(15);
    expect(AVAILABILITY_POLICY_V42.defaultDurationMinutes).toBe(90);
    expect(AVAILABILITY_POLICY_V42.allowedDurationsMinutes).toEqual([60, 90, 120, 150, 180]);
    expect(AVAILABILITY_POLICY_V42.bookingHorizonDays).toBe(90);
    expect(AVAILABILITY_POLICY_V42.minNoticeMinutes).toBe(30);
    expect(AVAILABILITY_POLICY_V42.defaultTimeZone).toBe("Africa/Abidjan");

    expect(canAddActiveZone("starter", 0)).toBe(true);
    expect(canAddActiveZone("starter", 1)).toBe(false);
    expect(canAddActiveZone("pro", 5)).toBe(true);
    expect(canAddActiveZone("premium", 12)).toBe(true);
    expect(canUseFloorPlan2D("starter")).toBe(false);
    expect(canUseFloorPlan2D("pro")).toBe(true);
    expect(canUseFloorPlan2D("premium")).toBe(true);
  });

  it("gère les fuseaux horaires IANA (Africa/Abidjan UTC+0 et Europe/Paris été/hiver)", () => {
    expect(isValidIanaTimeZone("Africa/Abidjan")).toBe(true);
    expect(isValidIanaTimeZone("Europe/Paris")).toBe(true);
    expect(isValidIanaTimeZone("Mars/Olympus")).toBe(false);

    // Abidjan est UTC+0 toute l'année
    expect(localDateTimeToUtc("2026-12-01", "19:00", "Africa/Abidjan").toISOString()).toBe(
      "2026-12-01T19:00:00.000Z",
    );
    // Paris été (UTC+2) vs hiver (UTC+1)
    expect(localDateTimeToUtc("2026-07-15", "19:00", "Europe/Paris").toISOString()).toBe(
      "2026-07-15T17:00:00.000Z",
    );
    expect(localDateTimeToUtc("2026-12-01", "19:00", "Europe/Paris").toISOString()).toBe(
      "2026-12-01T18:00:00.000Z",
    );
  });

  it("respecte strictement les intervalles semi-ouverts [début, fin) (DEC-064)", () => {
    const aStart = new Date("2026-12-01T19:00:00Z");
    const aEnd = new Date("2026-12-01T20:30:00Z");
    const bStart = new Date("2026-12-01T20:30:00Z");
    const bEnd = new Date("2026-12-01T22:00:00Z");
    const cStart = new Date("2026-12-01T20:29:59Z");
    const cEnd = new Date("2026-12-01T21:59:59Z");

    expect(intervalsOverlap(aStart, aEnd, bStart, bEnd)).toBe(false);
    expect(intervalsOverlap(aStart, aEnd, cStart, cEnd)).toBe(true);
  });

  it("RES-003 : service 19h–23h durée 90 min ne propose que les créneaux tenant intégralement jusqu'à 21h30 inclus", () => {
    // 2026-12-01 est un mardi (weekday = 2)
    const schedules: ServiceScheduleRule[] = [
      {
        id: "s-diner",
        weekday: 2,
        serviceName: "Dîner",
        localStart: "19:00",
        localEnd: "23:00",
        durationMinutes: 90,
        slotStepMinutes: 15,
        isActive: true,
      },
    ];

    const res = computeAvailabilitySlots({
      localDate: "2026-12-01",
      timeZone: "Africa/Abidjan",
      partySize: 2,
      nowUtc: new Date("2026-12-01T10:00:00Z"),
      schedules,
      exceptions: [],
      tables: BASE_TABLES,
      combinations: BASE_COMBOS,
      activeBlocks: [],
    });

    expect(res.withinBookingWindow).toBe(true);
    // 19:00, 19:15, ..., 21:30 => 11 créneaux ; 21:45 finirait à 23:15 > 23:00 donc exclu
    expect(res.slots.length).toBe(11);
    expect(res.slots[0]?.startsAt).toBe("2026-12-01T19:00:00.000Z");
    expect(res.slots[res.slots.length - 1]?.startsAt).toBe("2026-12-01T21:30:00.000Z");
    expect(res.slots[res.slots.length - 1]?.endsAt).toBe("2026-12-01T23:00:00.000Z");
  });

  it("gère les services traversant minuit (22:00 -> 02:00 J+1) et les exceptions de fermeture/override", () => {
    expect(isOvernightService("22:00", "02:00")).toBe(true);
    expect(isOvernightService("12:00", "15:00")).toBe(false);

    const schedules: ServiceScheduleRule[] = [
      {
        id: "s-night",
        weekday: 5, // Vendredi 2026-12-04
        serviceName: "Lounge Nocturne",
        localStart: "22:00",
        localEnd: "02:00",
        durationMinutes: 90,
        slotStepMinutes: 15,
        isActive: true,
      },
    ];

    const windows = resolveEffectiveServiceWindows("2026-12-04", "Africa/Abidjan", schedules, []);
    expect(windows).toHaveLength(1);
    expect(windows[0]?.crossesMidnight).toBe(true);
    expect(windows[0]?.windowStartUtc.toISOString()).toBe("2026-12-04T22:00:00.000Z");
    expect(windows[0]?.windowEndUtc.toISOString()).toBe("2026-12-05T02:00:00.000Z");

    const nightSlots = computeAvailabilitySlots({
      localDate: "2026-12-04",
      timeZone: "Africa/Abidjan",
      partySize: 2,
      nowUtc: new Date("2026-12-04T12:00:00Z"),
      schedules,
      exceptions: [],
      tables: BASE_TABLES,
      combinations: [],
      activeBlocks: [],
    });
    // Dernier créneau possible : 00:30 -> 02:00 (J+1)
    expect(nightSlots.slots[nightSlots.slots.length - 1]?.startsAt).toBe(
      "2026-12-05T00:30:00.000Z",
    );
    expect(nightSlots.slots[nightSlots.slots.length - 1]?.endsAt).toBe("2026-12-05T02:00:00.000Z");

    // Exception fermeture complète : 0 fenêtre
    const closedEx: ScheduleExceptionRule[] = [
      {
        id: "ex-1",
        localDate: "2026-12-04",
        serviceId: null,
        closed: true,
        overrideStart: null,
        overrideEnd: null,
        reason: "Privatisation",
      },
    ];
    expect(resolveEffectiveServiceWindows("2026-12-04", "Africa/Abidjan", schedules, closedEx)).toEqual([]);
  });

  it("RES-002 & DEC-063 : préfère moindre gâchis, utilise combinaison explicite et refuse si une table membre est occupée", () => {
    const start = new Date("2026-12-01T19:00:00Z");
    const end = new Date("2026-12-01T20:30:00Z");

    // Pour 4 couverts avec T03 libre : préfère table simple T03 (4 places, waste=0) avant combo T01+T02
    const eval1 = evaluateTableAllocations({
      partySize: 4,
      slotStartUtc: start,
      slotEndUtc: end,
      tables: BASE_TABLES,
      combinations: BASE_COMBOS,
      activeBlocks: [],
    });
    expect(eval1.best?.kind).toBe("single");
    expect(eval1.best?.tableIds).toEqual(["t3"]);

    // Si T03 est bloquée mais T01 et T02 libres : utilise la combinaison explicite T01+T02 (waste=0 < T04 waste=2)
    const eval2 = evaluateTableAllocations({
      partySize: 4,
      slotStartUtc: start,
      slotEndUtc: end,
      tables: BASE_TABLES,
      combinations: BASE_COMBOS,
      activeBlocks: [{ tableId: "t3", startsAtUtc: start, endsAtUtc: end }],
    });
    expect(eval2.best?.kind).toBe("combination");
    expect(eval2.best?.combinationId).toBe("c1");
    expect(eval2.best?.tableIds).toEqual(["t1", "t2"]);

    // Pour 8 couverts : seule combinaison T03+T04 convient ; si T04 est occupée -> aucune allocation !
    const eval3 = evaluateTableAllocations({
      partySize: 8,
      slotStartUtc: start,
      slotEndUtc: end,
      tables: BASE_TABLES,
      combinations: BASE_COMBOS,
      activeBlocks: [{ tableId: "t4", startsAtUtc: start, endsAtUtc: end }],
    });
    expect(eval3.best).toBeNull();
  });

  it("applique le préavis de 30 min et l'horizon de 90 jours (DEC-062)", () => {
    const schedules: ServiceScheduleRule[] = [
      {
        id: "s-midi",
        weekday: 2,
        serviceName: "Déjeuner",
        localStart: "12:00",
        localEnd: "15:00",
        durationMinutes: 90,
        slotStepMinutes: 15,
        isActive: true,
      },
    ];

    // À 12:05 UTC : 12:00, 12:15 et 12:30 sont < 12:35 (préavis 30 min) -> premier créneau = 12:45
    const noticeRes = computeAvailabilitySlots({
      localDate: "2026-12-01",
      timeZone: "Africa/Abidjan",
      partySize: 2,
      nowUtc: new Date("2026-12-01T12:05:00Z"),
      schedules,
      exceptions: [],
      tables: BASE_TABLES,
      combinations: [],
      activeBlocks: [],
    });
    expect(noticeRes.slots[0]?.startsAt).toBe("2026-12-01T12:45:00.000Z");

    // Date à J+95 -> hors horizon 90 jours
    const horizonRes = computeAvailabilitySlots({
      localDate: "2027-03-10",
      timeZone: "Africa/Abidjan",
      partySize: 2,
      nowUtc: new Date("2026-12-01T12:00:00Z"),
      schedules,
      exceptions: [],
      tables: BASE_TABLES,
      combinations: [],
      activeBlocks: [],
    });
    expect(horizonRes.withinBookingWindow).toBe(false);
    expect(horizonRes.reasonIfOutsideWindow).toBe("HORIZON_EXCEEDED");
    expect(horizonRes.slots).toEqual([]);
  });
});
