import { PLAN_ENTITLEMENTS_V42, type PlanCode, type PlanEntitlementSpec } from "./index";

/**
 * Restaurant OS — Règles métier pures Lot 7 (L07) :
 * Abonnements, essai Pro 14 jours (1 par organisation), cycles mensuels ancrés 1..31,
 * grâce 72h, descente impayée appliquée en grâce (DEC-052), mode restreint et quota Starter provisoire en grâce.
 *
 * Références strictes : 01_PRD §3-4, 05_Machines_a_etats §3, 09_Plan_de_tests (PLAN-001..008, QUOTA-004),
 * DEC-001, DEC-003, DEC-004, DEC-006, DEC-009, DEC-011, DEC-013, DEC-014, DEC-016, DEC-017,
 * DEC-018, DEC-019, DEC-022, DEC-025, DEC-026, DEC-048, DEC-052, DEC-076.
 */

export const SUBSCRIPTION_POLICY_V42 = {
  trialDurationDays: 14,
  trialPlanCode: "pro" as PlanCode,
  graceDurationHours: 72,
  starterMaxReservationsPerCycle: 100,
  maxPrepaidFutureCycles: 1,
} as const;

export type SubscriptionState = "trial" | "active" | "grace" | "restricted" | "closed";
export type SubscriptionPaymentStatus = "trial" | "paid" | "grace" | "unpaid";
export type CyclePaidState = "trial" | "paid" | "grace" | "unpaid" | "prepaid_future";

export const PLAN_VERSION_IDS_V1: Readonly<Record<PlanCode, string>> = {
  starter: "11000000-0000-4000-8000-000000000001",
  pro: "11000000-0000-4000-8000-000000000002",
  premium: "11000000-0000-4000-8000-000000000003",
} as const;

export const PLAN_VERSION_IDS_V2: Readonly<Record<PlanCode, string>> = {
  starter: "12000000-0000-4000-8000-000000000001",
  pro: "12000000-0000-4000-8000-000000000002",
  premium: "12000000-0000-4000-8000-000000000003",
} as const;

/**
 * Grille tarifaire mensuelle officielle approuvée par le propriétaire (DEC-076 / Migration 0017).
 * Unité : Franc CFA (XOF) entier par mois.
 */
export const OFFICIAL_MONTHLY_PRICES_XOF: Readonly<Record<PlanCode, number>> = {
  starter: 15000,
  pro: 39000,
  premium: 79000,
} as const;

/**
 * Matrice des transitions officielles d'abonnement (05_Machines_a_etats.md §3).
 */
const ALLOWED_SUBSCRIPTION_TRANSITIONS: Readonly<
  Record<SubscriptionState, readonly SubscriptionState[]>
> = {
  trial: ["active", "restricted"],
  active: ["grace", "active", "closed"],
  grace: ["active", "restricted"],
  restricted: ["active", "closed"],
  closed: [],
};

export function isSubscriptionTransitionAllowed(
  fromState: SubscriptionState,
  toState: SubscriptionState,
): boolean {
  return ALLOWED_SUBSCRIPTION_TRANSITIONS[fromState].includes(toState);
}

/**
 * Formate une date UTC en clé de cycle `YYYY-MM-DD`.
 */
export function formatUtcCycleKey(dateUtc: Date): string {
  const y = String(dateUtc.getUTCFullYear()).padStart(4, "0");
  const m = String(dateUtc.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dateUtc.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Calcule la date anniversaire mensuelle exacte en conservant `anchorDay` (1..31) :
 * `min(anchorDay, lastDayOfTargetMonth)` — jamais en cascade (DEC-018, DEC-022, PLAN-008).
 * Exemple : 31 janvier -> 28 février (ou 29 en année bissextile) -> 31 mars.
 */
export function computeAnchoredMonthlyBoundaryUtc(
  baseUtc: Date,
  anchorDay: number,
  monthsToAdd: number,
): Date {
  const clampedAnchor = Math.max(1, Math.min(31, Math.trunc(anchorDay)));
  const totalMonths = baseUtc.getUTCFullYear() * 12 + baseUtc.getUTCMonth() + Math.trunc(monthsToAdd);
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(clampedAnchor, lastDay);

  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      targetDay,
      baseUtc.getUTCHours(),
      baseUtc.getUTCMinutes(),
      baseUtc.getUTCSeconds(),
      baseUtc.getUTCMilliseconds(),
    ),
  );
}

/**
 * Fin exacte de l'essai Pro de 14 jours (DEC-003, PLAN-002).
 */
export function computeTrialEndsAtUtc(trialStartedAtUtc: Date): Date {
  return new Date(
    trialStartedAtUtc.getTime() + SUBSCRIPTION_POLICY_V42.trialDurationDays * 24 * 60 * 60 * 1000,
  );
}

/**
 * Fin exacte de la période de grâce de 72 heures après l'échéance d'un cycle payant (DEC-004, PLAN-005, PLAN-007).
 */
export function computeGraceEndsAtUtc(cycleEndsAtUtc: Date): Date {
  return new Date(
    cycleEndsAtUtc.getTime() + SUBSCRIPTION_POLICY_V42.graceDurationHours * 60 * 60 * 1000,
  );
}

export interface SubscriptionClockInput {
  state: SubscriptionState;
  paymentStatus: SubscriptionPaymentStatus;
  currentPlanCode: PlanCode;
  scheduledPlanCode: PlanCode | null;
  trialEndsAtUtc: Date | null;
  currentCycle: {
    id: string;
    planCode: PlanCode;
    cycleKey: string;
    startsAtUtc: Date;
    endsAtUtc: Date;
    paidState: CyclePaidState;
    graceEndsAtUtc: Date | null;
  } | null;
  nextPrepaidCycle: {
    id: string;
    planCode: PlanCode;
    cycleKey: string;
    startsAtUtc: Date;
    endsAtUtc: Date;
  } | null;
}

export interface SubscriptionClockEvaluation {
  changed: boolean;
  nextState: SubscriptionState;
  nextPaymentStatus: SubscriptionPaymentStatus;
  nextEffectivePlanCode: PlanCode;
  clearScheduledPlan: boolean;
  activatePrepaidCycleId: string | null;
  enterGraceEndsAtUtc: Date | null;
  eventType:
    | null
    | "trial_expired_restricted"
    | "prepaid_cycle_activated"
    | "cycle_expired_entered_grace"
    | "cycle_expired_downgrade_entered_grace"
    | "grace_expired_restricted";
}

/**
 * Évalue de façon déterministe et idempotente les transitions temporelles inline
 * d'un abonnement à l'instant serveur `nowUtc` (05_Machines_a_etats.md §3, 08_Paiement §4).
 *
 * Règles vérifiées :
 * - PLAN-004 (DEC-006) : `trial` expiré (`now >= trialEndsAt`) -> `restricted` (`unpaid`).
 * - PLAN-009 (DEC-026, DEC-048) : `active` expiré avec cycle futur prépayé -> activation du cycle futur (`active`, `paid`).
 * - PLAN-005 & PLAN-006 (DEC-004, DEC-014, DEC-052) : `active` expiré sans prépaiement -> `grace` 72h ;
 *   si descente programmée (`scheduledPlanCode`), la formule cible s'applique IMMÉDIATEMENT pendant la grâce !
 * - PLAN-007 (DEC-017) : `grace` expirée (`now >= graceEndsAt`) -> `restricted` (`unpaid`).
 */
export function evaluateSubscriptionClockTransition(
  input: SubscriptionClockInput,
  nowUtc: Date,
): SubscriptionClockEvaluation {
  const nowMs = nowUtc.getTime();

  // 1. Essai Pro 14 jours arrivé à échéance sans paiement -> restricted (PLAN-004)
  if (input.state === "trial" && input.trialEndsAtUtc && nowMs >= input.trialEndsAtUtc.getTime()) {
    return {
      changed: true,
      nextState: "restricted",
      nextPaymentStatus: "unpaid",
      nextEffectivePlanCode: input.currentPlanCode,
      clearScheduledPlan: false,
      activatePrepaidCycleId: null,
      enterGraceEndsAtUtc: null,
      eventType: "trial_expired_restricted",
    };
  }

  // 2. Cycle payant actif arrivé à échéance
  if (input.state === "active" && input.currentCycle && nowMs >= input.currentCycle.endsAtUtc.getTime()) {
    // 2a. Un cycle futur prépayé existe et commence (DEC-026, DEC-048)
    if (
      input.nextPrepaidCycle &&
      nowMs >= input.nextPrepaidCycle.startsAtUtc.getTime()
    ) {
      return {
        changed: true,
        nextState: "active",
        nextPaymentStatus: "paid",
        nextEffectivePlanCode: input.nextPrepaidCycle.planCode,
        clearScheduledPlan: true,
        activatePrepaidCycleId: input.nextPrepaidCycle.id,
        enterGraceEndsAtUtc: null,
        eventType: "prepaid_cycle_activated",
      };
    }

    // 2b. Échéance impayée : appliquer le plan cible programmé même impayé (DEC-052, PLAN-006)
    const effectivePlanDuringGrace = input.scheduledPlanCode ?? input.currentPlanCode;
    const graceEndsAtUtc =
      input.currentCycle.graceEndsAtUtc ?? computeGraceEndsAtUtc(input.currentCycle.endsAtUtc);
    const downgraded = Boolean(
      input.scheduledPlanCode && input.scheduledPlanCode !== input.currentPlanCode,
    );

    // Si plus de 72h se sont déjà écoulées depuis l'échéance (tâche retardée) -> restricted direct (PLAN-007)
    if (nowMs >= graceEndsAtUtc.getTime()) {
      return {
        changed: true,
        nextState: "restricted",
        nextPaymentStatus: "unpaid",
        nextEffectivePlanCode: effectivePlanDuringGrace,
        clearScheduledPlan: downgraded,
        activatePrepaidCycleId: null,
        enterGraceEndsAtUtc: graceEndsAtUtc,
        eventType: "grace_expired_restricted",
      };
    }

    return {
      changed: true,
      nextState: "grace",
      nextPaymentStatus: "grace",
      nextEffectivePlanCode: effectivePlanDuringGrace,
      clearScheduledPlan: downgraded,
      activatePrepaidCycleId: null,
      enterGraceEndsAtUtc: graceEndsAtUtc,
      eventType: downgraded
        ? "cycle_expired_downgrade_entered_grace"
        : "cycle_expired_entered_grace",
    };
  }

  // 3. Période de grâce 72h expirée impayée -> restricted (DEC-017, PLAN-007)
  if (input.state === "grace") {
    const graceEndsAtUtc =
      input.currentCycle?.graceEndsAtUtc ??
      (input.currentCycle ? computeGraceEndsAtUtc(input.currentCycle.endsAtUtc) : null);
    if (graceEndsAtUtc && nowMs >= graceEndsAtUtc.getTime()) {
      return {
        changed: true,
        nextState: "restricted",
        nextPaymentStatus: "unpaid",
        nextEffectivePlanCode: input.currentPlanCode,
        clearScheduledPlan: false,
        activatePrepaidCycleId: null,
        enterGraceEndsAtUtc: graceEndsAtUtc,
        eventType: "grace_expired_restricted",
      };
    }
  }

  return {
    changed: false,
    nextState: input.state,
    nextPaymentStatus: input.paymentStatus,
    nextEffectivePlanCode: input.currentPlanCode,
    clearScheduledPlan: false,
    activatePrepaidCycleId: null,
    enterGraceEndsAtUtc: null,
    eventType: null,
  };
}

export interface EffectiveSubscriptionAccess {
  state: SubscriptionState;
  paymentStatus: SubscriptionPaymentStatus;
  effectivePlanCode: PlanCode;
  entitlements: PlanEntitlementSpec;
  canCreateNewReservations: boolean;
  canManageExistingReservations: boolean;
  /**
   * DEC-019 / QUOTA-004 : en grâce Starter, les nouvelles réservations sont imputées
   * à titre provisoire sur la clé de cycle du prochain cycle (`endsAt` du cycle échu).
   */
  quotaMode: "unlimited" | "current_cycle" | "grace_provisional_next_cycle";
  quotaCycleKey: string;
}

/**
 * Calcule les droits effectifs côté serveur à partir de l'abonnement synchronisé.
 * Garantit DEC-006 / DEC-017 (création bloquée en `restricted`, gestion existante préservée)
 * et DEC-019 / QUOTA-004 (imputation provisoire sur prochain cycle en grâce Starter).
 */
export function evaluateEffectiveSubscriptionAccess(params: {
  state: SubscriptionState;
  paymentStatus: SubscriptionPaymentStatus;
  effectivePlanCode: PlanCode;
  currentCycleKey: string;
  currentCycleEndsAtUtc: Date | null;
}): EffectiveSubscriptionAccess {
  const entitlements = PLAN_ENTITLEMENTS_V42[params.effectivePlanCode];
  const canCreateNewReservations =
    params.state === "trial" || params.state === "active" || params.state === "grace";
  const canManageExistingReservations = params.state !== "closed";

  if (entitlements.maxReservationsPerCycle === null) {
    return {
      state: params.state,
      paymentStatus: params.paymentStatus,
      effectivePlanCode: params.effectivePlanCode,
      entitlements,
      canCreateNewReservations,
      canManageExistingReservations,
      quotaMode: "unlimited",
      quotaCycleKey: params.currentCycleKey,
    };
  }

  if (params.state === "grace" && params.currentCycleEndsAtUtc) {
    return {
      state: params.state,
      paymentStatus: params.paymentStatus,
      effectivePlanCode: params.effectivePlanCode,
      entitlements,
      canCreateNewReservations,
      canManageExistingReservations,
      quotaMode: "grace_provisional_next_cycle",
      quotaCycleKey: formatUtcCycleKey(params.currentCycleEndsAtUtc),
    };
  }

  return {
    state: params.state,
    paymentStatus: params.paymentStatus,
    effectivePlanCode: params.effectivePlanCode,
    entitlements,
    canCreateNewReservations,
    canManageExistingReservations,
    quotaMode: "current_cycle",
    quotaCycleKey: params.currentCycleKey,
  };
}

/**
 * Vérifie si un restaurant en retard de plusieurs cycles impayés requiert une régularisation
 * administrative sans facturation rétroactive automatique (DEC-028, DEC-058).
 */
export function requiresAdminRegularizationForMissedCycles(
  lastPaidCycleEndsAtUtc: Date,
  billingAnchorDay: number,
  nowUtc: Date,
): boolean {
  const nextCycleEnd = computeAnchoredMonthlyBoundaryUtc(
    lastPaidCycleEndsAtUtc,
    billingAnchorDay,
    1,
  );
  return nowUtc.getTime() >= nextCycleEnd.getTime();
}
