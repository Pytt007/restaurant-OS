import {
  liveServiceSnapshotSchema,
  setOnlineBookingPauseBodySchema,
} from "@ros/contracts";
import { computeAvailabilitySlots } from "@ros/domain";
import { describe, expect, it } from "vitest";
import { computeLiveZoneViewBox } from "../../src/components/LiveServiceSpatial2DFloor";

describe("Pack Coup de Feu UX — Pause réservations en ligne 1-clic & Plan 2D Live Service", () => {
  const baseSchedule = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      weekday: 4, // Jeudi 2026-12-31
      serviceName: "Dîner",
      localStart: "19:00",
      localEnd: "23:00",
      durationMinutes: 90 as const,
      slotStepMinutes: 15,
      isActive: true,
    },
  ];

  const baseTables = [
    {
      id: "22222222-2222-4222-8222-222222222222",
      zoneId: "33333333-3333-4333-8333-333333333333",
      label: "T1",
      minCapacity: 1,
      maxCapacity: 4,
      isActive: true,
      zoneIsActive: true,
    },
  ];

  it("bloque uniquement les créneaux antérieurs à onlineBookingPausedUntilUtc lors d'une pause 1 h et laisse les créneaux suivants ouverts", () => {
    const nowUtc = new Date("2026-12-31T18:00:00.000Z"); // Africa/Abidjan = UTC+0
    const pausedUntilUtc = new Date("2026-12-31T20:00:00.000Z"); // Pause jusqu'à 20h00

    const result = computeAvailabilitySlots({
      localDate: "2026-12-31",
      timeZone: "Africa/Abidjan",
      partySize: 2,
      nowUtc,
      schedules: baseSchedule,
      exceptions: [],
      tables: baseTables,
      combinations: [],
      activeBlocks: [],
      onlineBookingPausedUntilUtc: pausedUntilUtc,
    });

    expect(result.withinBookingWindow).toBe(true);
    const slot1900 = result.slots.find((s) => s.startsAt === "2026-12-31T19:00:00.000Z");
    const slot1945 = result.slots.find((s) => s.startsAt === "2026-12-31T19:45:00.000Z");
    const slot2000 = result.slots.find((s) => s.startsAt === "2026-12-31T20:00:00.000Z");
    const slot2030 = result.slots.find((s) => s.startsAt === "2026-12-31T20:30:00.000Z");

    expect(slot1900?.available).toBe(false);
    expect(slot1945?.available).toBe(false);
    expect(slot2000?.available).toBe(true);
    expect(slot2030?.available).toBe(true);
  });

  it("ignore une pause déjà échue et ferme toute la soirée lors d'une pause fin de journée", () => {
    const nowUtc = new Date("2026-12-31T18:00:00.000Z");

    // Pause expirée à 17h30 -> tout est disponible
    const expiredResult = computeAvailabilitySlots({
      localDate: "2026-12-31",
      timeZone: "Africa/Abidjan",
      partySize: 2,
      nowUtc,
      schedules: baseSchedule,
      exceptions: [],
      tables: baseTables,
      combinations: [],
      activeBlocks: [],
      onlineBookingPausedUntilUtc: new Date("2026-12-31T17:30:00.000Z"),
    });
    expect(expiredResult.slots.every((s) => s.available)).toBe(true);

    // Pause fin de journée (jusqu'à 04:00 J+1) -> 0 créneau disponible mais liste présente pour déclencher la waitlist
    const fullNightPause = computeAvailabilitySlots({
      localDate: "2026-12-31",
      timeZone: "Africa/Abidjan",
      partySize: 2,
      nowUtc,
      schedules: baseSchedule,
      exceptions: [],
      tables: baseTables,
      combinations: [],
      activeBlocks: [],
      onlineBookingPausedUntilUtc: new Date("2027-01-01T04:00:00.000Z"),
    });
    expect(fullNightPause.slots.length).toBeGreaterThan(0);
    expect(fullNightPause.slots.every((s) => !s.available)).toBe(true);
  });

  it("valide les contrats Zod Stop-Booking 1-tap et calcule le cadrage auto-fit du Plan 2D", () => {
    expect(
      setOnlineBookingPauseBodySchema.safeParse({
        mode: "pause_60m",
        reason: "Cuisine complète",
      }).success,
    ).toBe(true);
    expect(
      setOnlineBookingPauseBodySchema.safeParse({ mode: "invalid_mode" }).success,
    ).toBe(false);

    const vb = computeLiveZoneViewBox([
      { posX: 120, posY: 80, width: 150, height: 96 },
      { posX: 640, posY: 360, width: 160, height: 110 },
    ]);
    expect(vb.minX).toBe(76);
    expect(vb.minY).toBe(36);
    expect(vb.width).toBeGreaterThanOrEqual(760);
    expect(vb.height).toBeGreaterThanOrEqual(470);

    // Compatibilité liveServiceSnapshotSchema avec onlineBookingPause actif
    const parsedSnapshot = liveServiceSnapshotSchema.safeParse({
      restaurant: {
        id: "11111111-2222-4333-8444-555555555555",
        name: "Le Lagon d'Ébène",
        slug: "lagon-ebene-71ebd7",
        timezone: "Africa/Abidjan",
      },
      localDate: "2026-12-31",
      nowIso: "2026-12-31T20:00:00.000Z",
      onlineBookingPause: {
        active: true,
        pausedUntil: "2026-12-31T21:00:00.000Z",
        reason: "Coup de feu (1 h)",
      },
      kpis: {
        seatedGuests: 24,
        seatedTables: 6,
        freeTables: 2,
        upcomingArrivals: 4,
        vipOrAllergyAlerts: 1,
        waitingListCount: 3,
      },
      zones: [],
      tables: [],
      reservations: [],
      permissions: {
        canSeatAndCheckIn: true,
        canCreateWalkIn: true,
        canManageOnlinePause: true,
      },
    });
    expect(parsedSnapshot.success).toBe(true);
  });
});
