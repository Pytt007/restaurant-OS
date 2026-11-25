import { describe, expect, it } from "vitest";
import {
  RESERVATION_POLICY_V42,
  canSelfCancelReservation,
  computeMonthlyCycleKey,
  computePendingExpiresAt,
  computePrivateTokenExpiresAt,
  evaluateStarterQuota,
  isPendingExpired,
  isPrivateTokenExpired,
  isReservationTransitionAllowed,
  normalizeCustomerPhone,
} from "../src/reservations";

describe("L04 @ros/domain — Machine à états réservations, délais RES-004..007, quotas Starter & jeton privé", () => {
  it("préserve strictement les constantes V4.2 (DEC-001, DEC-002, DEC-008, DEC-012, DEC-015, DEC-024, DEC-069)", () => {
    expect(RESERVATION_POLICY_V42.defaultConfirmationMode).toBe("auto");
    expect(RESERVATION_POLICY_V42.allowedPendingTtlMinutes).toEqual([15, 30, 60, 120]);
    expect(RESERVATION_POLICY_V42.defaultPendingTtlMinutes).toBe(30);
    expect(RESERVATION_POLICY_V42.allowedSelfCancelCutoffHours).toEqual([0, 2, 6, 24]);
    expect(RESERVATION_POLICY_V42.defaultSelfCancelCutoffHours).toBe(2);
    expect(RESERVATION_POLICY_V42.privateTokenPostStartHours).toBe(24);
    expect(RESERVATION_POLICY_V42.starterMaxReservationsPerCycle).toBe(100);
  });

  it("RES-004 & RES-005 : annulation autonome inclusive exactement au seuil T-2h, refusée à +1 ms", () => {
    const start = new Date("2026-12-10T20:00:00.000Z");
    const exactCutoff = new Date("2026-12-10T18:00:00.000Z");
    const oneMsLate = new Date("2026-12-10T18:00:00.001Z");

    expect(canSelfCancelReservation(exactCutoff, start, 2)).toBe(true);
    expect(canSelfCancelReservation(oneMsLate, start, 2)).toBe(false);
    expect(canSelfCancelReservation(start, start, 0)).toBe(true);
  });

  it("RES-006 & RES-007 : pending créé 19h40 pour 20h00 (TTL 30m) expire à 20h00, confirmation à 20h00 exact interdite", () => {
    const createdAt = new Date("2026-12-10T19:40:00.000Z");
    const serviceStart = new Date("2026-12-10T20:00:00.000Z");
    const expiresAt = computePendingExpiresAt(createdAt, 30, serviceStart);

    expect(expiresAt.toISOString()).toBe("2026-12-10T20:00:00.000Z");
    expect(isPendingExpired(new Date("2026-12-10T19:59:59.999Z"), expiresAt)).toBe(false);
    expect(isPendingExpired(new Date("2026-12-10T20:00:00.000Z"), expiresAt)).toBe(true);
  });

  it("applique strictement la machine à états et bloque toute réactivation depuis un état terminal", () => {
    expect(isReservationTransitionAllowed("pending", "confirmed")).toBe(true);
    expect(isReservationTransitionAllowed("pending", "rejected")).toBe(true);
    expect(isReservationTransitionAllowed("pending", "expired")).toBe(true);
    expect(isReservationTransitionAllowed("confirmed", "checked_in")).toBe(true);
    expect(isReservationTransitionAllowed("checked_in", "seated")).toBe(true);
    expect(isReservationTransitionAllowed("seated", "completed")).toBe(true);
    expect(isReservationTransitionAllowed("confirmed", "completed")).toBe(true);
    expect(isReservationTransitionAllowed("confirmed", "no_show")).toBe(true);

    // Interdit depuis états terminaux
    expect(isReservationTransitionAllowed("canceled", "confirmed")).toBe(false);
    expect(isReservationTransitionAllowed("expired", "confirmed")).toBe(false);
    expect(isReservationTransitionAllowed("rejected", "confirmed")).toBe(false);
    expect(isReservationTransitionAllowed("completed", "canceled")).toBe(false);
    expect(isReservationTransitionAllowed("no_show", "checked_in")).toBe(false);
  });

  it("évalue les quotas Starter (100/cycle) vs Pro/Premium (illimité), l'ancre mensuelle (DEC-022) et le TTL 24h du lien privé (DEC-069)", () => {
    expect(evaluateStarterQuota("starter", 99)).toMatchObject({
      maxPerCycle: 100,
      remainingUnits: 1,
      canCreateReservation: true,
    });
    expect(evaluateStarterQuota("starter", 100)).toMatchObject({
      maxPerCycle: 100,
      remainingUnits: 0,
      canCreateReservation: false,
    });
    expect(evaluateStarterQuota("pro", 5000).canCreateReservation).toBe(true);
    expect(evaluateStarterQuota("premium", 5000).canCreateReservation).toBe(true);

    // Ancre au 31 -> 28 février en année non bissextile (2026) puis 31 mars
    expect(computeMonthlyCycleKey(new Date("2026-03-15T12:00:00Z"), 31)).toBe("2026-02-28");
    expect(computeMonthlyCycleKey(new Date("2026-03-31T12:00:00Z"), 31)).toBe("2026-03-31");

    const start = new Date("2026-12-10T19:00:00.000Z");
    const tokenExp = computePrivateTokenExpiresAt(start);
    expect(tokenExp.toISOString()).toBe("2026-12-11T19:00:00.000Z");
    expect(isPrivateTokenExpired(new Date("2026-12-11T19:00:00.000Z"), tokenExp)).toBe(true);
    expect(normalizeCustomerPhone("+225 07-01-02-03-04")).toBe("+2250701020304");
  });
});
