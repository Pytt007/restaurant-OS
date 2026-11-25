import { describe, expect, it } from "vitest";
import {
  evaluateDowngradePreconditions,
  evaluateUpgradeOrderEligibility,
  isFinancialResolutionTransitionAllowed,
  isPlanDowngrade,
  isPlanUpgrade,
  reconcileDowngradeAtMaturity,
} from "../src/plan-changes";

describe("Lot 9 — Règles métier pures : upgrades, downgrades & résolutions financières SaaS", () => {
  it("distingue strictement upgrades et downgrades entre Starter, Pro et Premium", () => {
    expect(isPlanUpgrade("starter", "pro")).toBe(true);
    expect(isPlanUpgrade("pro", "premium")).toBe(true);
    expect(isPlanUpgrade("starter", "premium")).toBe(true);
    expect(isPlanUpgrade("pro", "pro")).toBe(false);
    expect(isPlanUpgrade("premium", "pro")).toBe(false);

    expect(isPlanDowngrade("premium", "pro")).toBe(true);
    expect(isPlanDowngrade("premium", "starter")).toBe(true);
    expect(isPlanDowngrade("pro", "starter")).toBe(true);
    expect(isPlanDowngrade("starter", "pro")).toBe(false);
  });

  it("PLAN-011 / DEC-007 / DEC-020 : autorise un upgrade immédiat sans prorata avec nouvelle ancre", () => {
    const nowUtc = new Date("2026-08-18T11:30:00.000Z");
    const result = evaluateUpgradeOrderEligibility({
      subscriptionState: "active",
      currentPlanCode: "starter",
      targetPlanCode: "pro",
      priceApproved: true,
      priceAmountMinor: 25000,
      hasPrepaidFutureCycle: false,
      hasOpenOrder: false,
      nowUtc,
    });

    expect(result.eligible).toBe(true);
    if (result.eligible) {
      expect(result.amountMinor).toBe(25000);
      expect(result.newBillingAnchorDay).toBe(18);
      expect(result.targetCycleKey).toBe("2026-08-18");
      expect(result.periodStartsAtUtc.toISOString()).toBe("2026-08-18T11:30:00.000Z");
      expect(result.periodEndsAtUtc.toISOString()).toBe("2026-09-18T11:30:00.000Z");
    }
  });

  it("PLAN-012 / DEC-049 / DEC-059 : bloque (409) tout upgrade lorsqu'un cycle futur prépayé existe", () => {
    const result = evaluateUpgradeOrderEligibility({
      subscriptionState: "active",
      currentPlanCode: "pro",
      targetPlanCode: "premium",
      priceApproved: true,
      priceAmountMinor: 50000,
      hasPrepaidFutureCycle: true,
      hasOpenOrder: false,
      nowUtc: new Date("2026-08-18T11:30:00.000Z"),
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) {
      expect(result.httpStatus).toBe(409);
      expect(result.reason).toBe("PREPAID_FUTURE_CYCLE_CONFLICT");
    }
  });

  it("DEC-076 : refuse strictement un upgrade si le tarif cible n'est pas approuvé", () => {
    const result = evaluateUpgradeOrderEligibility({
      subscriptionState: "active",
      currentPlanCode: "starter",
      targetPlanCode: "pro",
      priceApproved: false,
      priceAmountMinor: null,
      hasPrepaidFutureCycle: false,
      hasOpenOrder: false,
      nowUtc: new Date("2026-08-18T11:30:00.000Z"),
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) {
      expect(result.httpStatus).toBe(422);
      expect(result.reason).toBe("PRICE_NOT_APPROVED");
    }
  });

  it("PLAN-013 / DEC-035 : refuse une descente Pro -> Starter si une réservation future reste dans une zone à désactiver", () => {
    const effectiveAt = new Date("2026-09-01T00:00:00.000Z");
    const blocked = evaluateDowngradePreconditions({
      subscriptionState: "active",
      currentPlanCode: "pro",
      targetPlanCode: "starter",
      hasPrepaidFutureCycle: false,
      effectiveAtUtc: effectiveAt,
      activeMembers: [
        { membershipId: "m-owner", userId: "u-owner", isPrimaryOwner: true },
        { membershipId: "m-mgr", userId: "u-mgr", isPrimaryOwner: false },
      ],
      activeZones: [
        { zoneId: "z-main", name: "Salle principale" },
        { zoneId: "z-terrasse", name: "Terrasse" },
      ],
      retainMemberIds: ["m-owner"],
      retainZoneIds: ["z-main"],
      futureActiveReservations: [
        {
          reservationId: "res-1",
          reference: "RES-20260902-AAAA",
          zoneId: "z-terrasse",
          serviceStartIso: "2026-09-02T19:00:00.000Z",
        },
      ],
    });

    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.httpStatus).toBe(422);
      expect(blocked.reason).toBe("FUTURE_RESERVATIONS_IN_DEACTIVATED_ZONES");
      expect(blocked.impactedReservationIds).toEqual(["res-1"]);
    }

    // Une fois la réservation réaffectée vers z-main, la programmation passe
    const allowed = evaluateDowngradePreconditions({
      subscriptionState: "active",
      currentPlanCode: "pro",
      targetPlanCode: "starter",
      hasPrepaidFutureCycle: false,
      effectiveAtUtc: effectiveAt,
      activeMembers: [
        { membershipId: "m-owner", userId: "u-owner", isPrimaryOwner: true },
        { membershipId: "m-mgr", userId: "u-mgr", isPrimaryOwner: false },
      ],
      activeZones: [
        { zoneId: "z-main", name: "Salle principale" },
        { zoneId: "z-terrasse", name: "Terrasse" },
      ],
      retainMemberIds: ["m-owner"],
      retainZoneIds: ["z-main"],
      futureActiveReservations: [
        {
          reservationId: "res-1",
          reference: "RES-20260902-AAAA",
          zoneId: "z-main",
          serviceStartIso: "2026-09-02T19:00:00.000Z",
        },
      ],
    });

    expect(allowed.allowed).toBe(true);
    if (allowed.allowed) {
      expect(allowed.membersToSuspendAtMaturity).toEqual(["m-mgr"]);
      expect(allowed.zonesToDeactivateAtMaturity).toEqual(["z-terrasse"]);
    }
  });

  it("DEC-029 : refuse une descente si le propriétaire principal n'est pas conservé ou si le plafond sièges est dépassé", () => {
    const missingOwner = evaluateDowngradePreconditions({
      subscriptionState: "active",
      currentPlanCode: "pro",
      targetPlanCode: "starter",
      hasPrepaidFutureCycle: false,
      effectiveAtUtc: new Date("2026-09-01T00:00:00.000Z"),
      activeMembers: [
        { membershipId: "m-owner", userId: "u-owner", isPrimaryOwner: true },
        { membershipId: "m-mgr", userId: "u-mgr", isPrimaryOwner: false },
      ],
      activeZones: [{ zoneId: "z-main", name: "Salle" }],
      retainMemberIds: ["m-mgr"],
      retainZoneIds: ["z-main"],
      futureActiveReservations: [],
    });
    expect(missingOwner.allowed).toBe(false);
    if (!missingOwner.allowed) {
      expect(missingOwner.reason).toBe("PRIMARY_OWNER_MUST_BE_RETAINED");
    }

    const tooManySeats = evaluateDowngradePreconditions({
      subscriptionState: "active",
      currentPlanCode: "pro",
      targetPlanCode: "starter",
      hasPrepaidFutureCycle: false,
      effectiveAtUtc: new Date("2026-09-01T00:00:00.000Z"),
      activeMembers: [
        { membershipId: "m-owner", userId: "u-owner", isPrimaryOwner: true },
        { membershipId: "m-mgr", userId: "u-mgr", isPrimaryOwner: false },
      ],
      activeZones: [{ zoneId: "z-main", name: "Salle" }],
      retainMemberIds: ["m-owner", "m-mgr"],
      retainZoneIds: ["z-main"],
      futureActiveReservations: [],
    });
    expect(tooManySeats.allowed).toBe(false);
    if (!tooManySeats.allowed) {
      expect(tooManySeats.reason).toBe("SEAT_CAP_EXCEEDED");
    }
  });

  it("PLAN-014 / DEC-053 : réconciliation à l'échéance ignore un membre retenu parti SANS le remplacer automatiquement", () => {
    const recon = reconcileDowngradeAtMaturity({
      targetPlanCode: "pro", // 5 sièges max
      currentActiveMembers: [
        { membershipId: "m-owner", userId: "u-owner", isPrimaryOwner: true },
        { membershipId: "m-2", userId: "u-2", isPrimaryOwner: false },
        { membershipId: "m-3", userId: "u-3", isPrimaryOwner: false },
        { membershipId: "m-4", userId: "u-4", isPrimaryOwner: false },
        { membershipId: "m-6-unselected", userId: "u-6", isPrimaryOwner: false },
        { membershipId: "m-7-unselected", userId: "u-7", isPrimaryOwner: false },
      ],
      currentActiveZones: [
        { zoneId: "z-1", name: "Salle" },
        { zoneId: "z-2", name: "Terrasse" },
      ],
      // m-5-departed était retenu lors de la programmation mais a quitté le resto avant l'échéance
      requestedRetainMemberIds: ["m-owner", "m-2", "m-3", "m-4", "m-5-departed"],
      requestedRetainZoneIds: ["z-1", "z-2"],
      futureActiveReservations: [],
    });

    expect(recon.appliedState).toBe("applied");
    expect(recon.retainedMemberIds).toEqual(["m-owner", "m-2", "m-3", "m-4"]);
    expect(recon.skippedDepartedRetainMemberIds).toEqual(["m-5-departed"]);
    // m-6-unselected et m-7-unselected NE remplacent JAMAIS m-5-departed !
    expect(recon.memberIdsToSuspend).toEqual(["m-6-unselected", "m-7-unselected"]);
    expect(recon.zoneIdsToDeactivate).toEqual([]);
  });

  it("signale applied_with_conflict sans jamais supprimer une réservation tardive dans une zone désactivée", () => {
    const recon = reconcileDowngradeAtMaturity({
      targetPlanCode: "starter",
      currentActiveMembers: [
        { membershipId: "m-owner", userId: "u-owner", isPrimaryOwner: true },
      ],
      currentActiveZones: [
        { zoneId: "z-1", name: "Salle" },
        { zoneId: "z-2", name: "Terrasse" },
      ],
      requestedRetainMemberIds: ["m-owner"],
      requestedRetainZoneIds: ["z-1"],
      futureActiveReservations: [
        {
          reservationId: "res-late",
          reference: "RES-20260905-ZZZZ",
          zoneId: "z-2",
          serviceStartIso: "2026-09-05T19:00:00.000Z",
        },
      ],
    });

    expect(recon.appliedState).toBe("applied_with_conflict");
    expect(recon.zoneIdsToDeactivate).toEqual(["z-2"]);
    expect(recon.conflictedFutureReservationIds).toEqual(["res-late"]);
  });

  it("vérifie les transitions strictes du cycle de vie financial_resolutions", () => {
    expect(isFinancialResolutionTransitionAllowed("open", "proposed")).toBe(true);
    expect(isFinancialResolutionTransitionAllowed("open", "closed_resolved")).toBe(false);
    expect(isFinancialResolutionTransitionAllowed("proposed", "owner_acknowledged")).toBe(true);
    expect(isFinancialResolutionTransitionAllowed("proposed", "closed_resolved")).toBe(false);
    expect(isFinancialResolutionTransitionAllowed("owner_acknowledged", "closed_resolved")).toBe(true);
    expect(isFinancialResolutionTransitionAllowed("closed_resolved", "open")).toBe(false);
  });
});
