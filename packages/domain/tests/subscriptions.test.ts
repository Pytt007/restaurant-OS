import { describe, expect, it } from "vitest";
import {
  PLAN_ENTITLEMENTS_V42,
  SUBSCRIPTION_POLICY_V42,
  computeAnchoredMonthlyBoundaryUtc,
  computeGraceEndsAtUtc,
  computeTrialEndsAtUtc,
  evaluateEffectiveSubscriptionAccess,
  evaluateSubscriptionClockTransition,
  formatUtcCycleKey,
  isSubscriptionTransitionAllowed,
  requiresAdminRegularizationForMissedCycles,
} from "../src/index";

describe("L07 — Règles métier pures d'abonnement, ancre mensuelle, grâce 72h & quotas", () => {
  it("PLAN-008 (DEC-018, DEC-022) : ancre au 31 -> 28/29 fév -> 31 mars sans dérive en cascade", () => {
    // Année non bissextile (2026) : 31 jan -> 28 fév -> 31 mars -> 30 avr -> 31 mai
    const jan31 = new Date("2026-01-31T10:15:00.000Z");
    const feb = computeAnchoredMonthlyBoundaryUtc(jan31, 31, 1);
    const mar = computeAnchoredMonthlyBoundaryUtc(feb, 31, 1);
    const apr = computeAnchoredMonthlyBoundaryUtc(mar, 31, 1);
    const may = computeAnchoredMonthlyBoundaryUtc(apr, 31, 1);

    expect(feb.toISOString()).toBe("2026-02-28T10:15:00.000Z");
    expect(mar.toISOString()).toBe("2026-03-31T10:15:00.000Z");
    expect(apr.toISOString()).toBe("2026-04-30T10:15:00.000Z");
    expect(may.toISOString()).toBe("2026-05-31T10:15:00.000Z");

    // Année bissextile (2028) : 31 jan -> 29 fév -> 31 mars
    const leapJan31 = new Date("2028-01-31T08:00:00.000Z");
    const leapFeb = computeAnchoredMonthlyBoundaryUtc(leapJan31, 31, 1);
    const leapMar = computeAnchoredMonthlyBoundaryUtc(leapFeb, 31, 1);

    expect(leapFeb.toISOString()).toBe("2028-02-29T08:00:00.000Z");
    expect(leapMar.toISOString()).toBe("2028-03-31T08:00:00.000Z");
  });

  it("PLAN-002 / PLAN-005 : durée d'essai Pro exactement 14 jours et grâce exactement 72 heures", () => {
    const start = new Date("2026-03-01T12:00:00.000Z");
    expect(SUBSCRIPTION_POLICY_V42.trialDurationDays).toBe(14);
    expect(SUBSCRIPTION_POLICY_V42.trialPlanCode).toBe("pro");
    expect(SUBSCRIPTION_POLICY_V42.graceDurationHours).toBe(72);

    expect(computeTrialEndsAtUtc(start).toISOString()).toBe("2026-03-15T12:00:00.000Z");
    expect(computeGraceEndsAtUtc(start).toISOString()).toBe("2026-03-04T12:00:00.000Z");
  });

  it("matrice des transitions officielles d'abonnement (05_Machines_a_etats §3)", () => {
    expect(isSubscriptionTransitionAllowed("trial", "active")).toBe(true);
    expect(isSubscriptionTransitionAllowed("trial", "restricted")).toBe(true);
    expect(isSubscriptionTransitionAllowed("trial", "grace")).toBe(false);

    expect(isSubscriptionTransitionAllowed("active", "grace")).toBe(true);
    expect(isSubscriptionTransitionAllowed("active", "closed")).toBe(true);
    expect(isSubscriptionTransitionAllowed("grace", "active")).toBe(true);
    expect(isSubscriptionTransitionAllowed("grace", "restricted")).toBe(true);
    expect(isSubscriptionTransitionAllowed("restricted", "active")).toBe(true);
    expect(isSubscriptionTransitionAllowed("restricted", "closed")).toBe(true);
    expect(isSubscriptionTransitionAllowed("closed", "active")).toBe(false);
  });

  it("PLAN-004 (DEC-006) : essai Pro expiré -> restricted (unpaid) immédiatement à l'horloge serveur", () => {
    const trialEnds = new Date("2026-03-15T12:00:00.000Z");
    const before = evaluateSubscriptionClockTransition(
      {
        state: "trial",
        paymentStatus: "trial",
        currentPlanCode: "pro",
        scheduledPlanCode: null,
        trialEndsAtUtc: trialEnds,
        currentCycle: null,
        nextPrepaidCycle: null,
      },
      new Date("2026-03-15T11:59:59.000Z"),
    );
    expect(before.changed).toBe(false);
    expect(before.nextState).toBe("trial");

    const after = evaluateSubscriptionClockTransition(
      {
        state: "trial",
        paymentStatus: "trial",
        currentPlanCode: "pro",
        scheduledPlanCode: null,
        trialEndsAtUtc: trialEnds,
        currentCycle: null,
        nextPrepaidCycle: null,
      },
      new Date("2026-03-15T12:00:00.000Z"),
    );
    expect(after.changed).toBe(true);
    expect(after.nextState).toBe("restricted");
    expect(after.nextPaymentStatus).toBe("unpaid");
    expect(after.eventType).toBe("trial_expired_restricted");
  });

  it("PLAN-005 & PLAN-007 : cycle payant échu -> grâce 72h puis restricted", () => {
    const cycleStart = new Date("2026-02-01T00:00:00.000Z");
    const cycleEnd = new Date("2026-03-01T00:00:00.000Z");
    const graceEnd = computeGraceEndsAtUtc(cycleEnd); // 2026-03-04T00:00:00Z

    const intoGrace = evaluateSubscriptionClockTransition(
      {
        state: "active",
        paymentStatus: "paid",
        currentPlanCode: "pro",
        scheduledPlanCode: null,
        trialEndsAtUtc: null,
        currentCycle: {
          id: "cycle-1",
          planCode: "pro",
          cycleKey: formatUtcCycleKey(cycleStart),
          startsAtUtc: cycleStart,
          endsAtUtc: cycleEnd,
          paidState: "paid",
          graceEndsAtUtc: null,
        },
        nextPrepaidCycle: null,
      },
      new Date("2026-03-01T00:01:00.000Z"),
    );
    expect(intoGrace.changed).toBe(true);
    expect(intoGrace.nextState).toBe("grace");
    expect(intoGrace.nextPaymentStatus).toBe("grace");
    expect(intoGrace.nextEffectivePlanCode).toBe("pro");
    expect(intoGrace.enterGraceEndsAtUtc?.toISOString()).toBe(graceEnd.toISOString());

    const intoRestricted = evaluateSubscriptionClockTransition(
      {
        state: "grace",
        paymentStatus: "grace",
        currentPlanCode: "pro",
        scheduledPlanCode: null,
        trialEndsAtUtc: null,
        currentCycle: {
          id: "cycle-1",
          planCode: "pro",
          cycleKey: formatUtcCycleKey(cycleStart),
          startsAtUtc: cycleStart,
          endsAtUtc: cycleEnd,
          paidState: "grace",
          graceEndsAtUtc: graceEnd,
        },
        nextPrepaidCycle: null,
      },
      new Date("2026-03-04T00:00:00.000Z"),
    );
    expect(intoRestricted.changed).toBe(true);
    expect(intoRestricted.nextState).toBe("restricted");
    expect(intoRestricted.nextPaymentStatus).toBe("unpaid");
    expect(intoRestricted.eventType).toBe("grace_expired_restricted");
  });

  it("PLAN-006 (DEC-052) : descente programmée Pro -> Starter impayée à l'échéance applique Starter dès la grâce 72h", () => {
    const cycleStart = new Date("2026-02-01T00:00:00.000Z");
    const cycleEnd = new Date("2026-03-01T00:00:00.000Z");

    const res = evaluateSubscriptionClockTransition(
      {
        state: "active",
        paymentStatus: "paid",
        currentPlanCode: "pro",
        scheduledPlanCode: "starter",
        trialEndsAtUtc: null,
        currentCycle: {
          id: "cycle-1",
          planCode: "pro",
          cycleKey: "2026-02-01",
          startsAtUtc: cycleStart,
          endsAtUtc: cycleEnd,
          paidState: "paid",
          graceEndsAtUtc: null,
        },
        nextPrepaidCycle: null,
      },
      new Date("2026-03-01T06:00:00.000Z"),
    );

    expect(res.changed).toBe(true);
    expect(res.nextState).toBe("grace");
    expect(res.nextEffectivePlanCode).toBe("starter");
    expect(res.clearScheduledPlan).toBe(true);
    expect(res.eventType).toBe("cycle_expired_downgrade_entered_grace");
  });

  it("DEC-026 / DEC-048 : cycle futur prépayé bascule automatiquement en active à son démarrage", () => {
    const res = evaluateSubscriptionClockTransition(
      {
        state: "active",
        paymentStatus: "paid",
        currentPlanCode: "starter",
        scheduledPlanCode: null,
        trialEndsAtUtc: null,
        currentCycle: {
          id: "c1",
          planCode: "starter",
          cycleKey: "2026-01-31",
          startsAtUtc: new Date("2026-01-31T00:00:00.000Z"),
          endsAtUtc: new Date("2026-02-28T00:00:00.000Z"),
          paidState: "paid",
          graceEndsAtUtc: null,
        },
        nextPrepaidCycle: {
          id: "c2",
          planCode: "pro",
          cycleKey: "2026-02-28",
          startsAtUtc: new Date("2026-02-28T00:00:00.000Z"),
          endsAtUtc: new Date("2026-03-31T00:00:00.000Z"),
        },
      },
      new Date("2026-02-28T00:00:01.000Z"),
    );

    expect(res.changed).toBe(true);
    expect(res.nextState).toBe("active");
    expect(res.nextPaymentStatus).toBe("paid");
    expect(res.nextEffectivePlanCode).toBe("pro");
    expect(res.activatePrepaidCycleId).toBe("c2");
    expect(res.eventType).toBe("prepaid_cycle_activated");
  });

  it("QUOTA-004 (DEC-019) & DEC-006/017 : droits effectifs en grâce Starter vs restricted", () => {
    const starterGrace = evaluateEffectiveSubscriptionAccess({
      state: "grace",
      paymentStatus: "grace",
      effectivePlanCode: "starter",
      currentCycleKey: "2026-02-01",
      currentCycleEndsAtUtc: new Date("2026-03-01T00:00:00.000Z"),
    });
    expect(starterGrace.canCreateNewReservations).toBe(true);
    expect(starterGrace.canManageExistingReservations).toBe(true);
    expect(starterGrace.quotaMode).toBe("grace_provisional_next_cycle");
    expect(starterGrace.quotaCycleKey).toBe("2026-03-01");
    expect(starterGrace.entitlements).toEqual(PLAN_ENTITLEMENTS_V42.starter);

    const restricted = evaluateEffectiveSubscriptionAccess({
      state: "restricted",
      paymentStatus: "unpaid",
      effectivePlanCode: "pro",
      currentCycleKey: "2026-02-01",
      currentCycleEndsAtUtc: new Date("2026-03-01T00:00:00.000Z"),
    });
    expect(restricted.canCreateNewReservations).toBe(false);
    expect(restricted.canManageExistingReservations).toBe(true);
  });

  it("DEC-028 / DEC-058 : détecte le retard multi-cycles nécessitant régularisation admin", () => {
    const lastPaidEnd = new Date("2026-01-31T00:00:00.000Z");
    expect(
      requiresAdminRegularizationForMissedCycles(lastPaidEnd, 31, new Date("2026-02-10T00:00:00.000Z")),
    ).toBe(false);
    expect(
      requiresAdminRegularizationForMissedCycles(lastPaidEnd, 31, new Date("2026-02-28T00:00:00.000Z")),
    ).toBe(true);
  });
});
