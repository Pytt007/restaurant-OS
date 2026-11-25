import { PLAN_ENTITLEMENTS_V42, type PlanCode } from "./index";
import {
  computeAnchoredMonthlyBoundaryUtc,
  formatUtcCycleKey,
  type SubscriptionState,
} from "./subscriptions";

/**
 * Restaurant OS — Règles métier pures Lot 9 (L09) :
 * Changements de formule (upgrades immédiats sans prorata, downgrades programmés avec pré-validation
 * et réconciliation à l'échéance sans perte de données) & dossiers d'arbitrage financier SaaS.
 *
 * Références strictes : 01_PRD_et_regles_metier.md §4, 05_Machines_a_etats.md §4,
 * 09_Plan_de_tests (PLAN-006, PLAN-011..014),
 * DEC-007, DEC-020, DEC-021, DEC-027, DEC-028, DEC-029, DEC-035, DEC-036,
 * DEC-048, DEC-049, DEC-052, DEC-053, DEC-058, DEC-059, DEC-076.
 */

export const PLAN_TIER_RANK: Readonly<Record<PlanCode, number>> = {
  starter: 1,
  pro: 2,
  premium: 3,
} as const;

export type PlanChangeRequestState =
  | "scheduled"
  | "applied"
  | "applied_with_conflict"
  | "canceled"
  | "failed";

export type FinancialResolutionCaseType =
  | "multi_cycle_unpaid"
  | "prepaid_plan_change_conflict"
  | "uncertain_payment_review"
  | "downgrade_transition_conflict";

export type FinancialResolutionStatus =
  | "open"
  | "proposed"
  | "owner_acknowledged"
  | "closed_resolved"
  | "closed_rejected";

export type FinancialResolutionActionKind =
  | "allow_fresh_restart_order"
  | "defer_change_after_prepaid"
  | "close_no_payment";

export function isPlanUpgrade(fromPlan: PlanCode, targetPlan: PlanCode): boolean {
  return PLAN_TIER_RANK[targetPlan] > PLAN_TIER_RANK[fromPlan];
}

export function isPlanDowngrade(fromPlan: PlanCode, targetPlan: PlanCode): boolean {
  return PLAN_TIER_RANK[targetPlan] < PLAN_TIER_RANK[fromPlan];
}

const ALLOWED_FINANCIAL_RESOLUTION_TRANSITIONS: Readonly<
  Record<FinancialResolutionStatus, readonly FinancialResolutionStatus[]>
> = {
  open: ["proposed", "closed_rejected"],
  proposed: ["owner_acknowledged", "closed_rejected"],
  owner_acknowledged: ["closed_resolved", "closed_rejected"],
  closed_resolved: [],
  closed_rejected: [],
};

export function isFinancialResolutionTransitionAllowed(
  fromStatus: FinancialResolutionStatus,
  toStatus: FinancialResolutionStatus,
): boolean {
  return ALLOWED_FINANCIAL_RESOLUTION_TRANSITIONS[fromStatus].includes(toStatus);
}

// ============================================================================
// 1. UPGRADE IMMÉDIAT SANS PRORATA (DEC-007, DEC-020, DEC-049, PLAN-011, PLAN-012)
// ============================================================================

export interface UpgradeOrderEligibilityInput {
  subscriptionState: SubscriptionState;
  currentPlanCode: PlanCode;
  targetPlanCode: PlanCode;
  priceApproved: boolean;
  priceAmountMinor: number | null;
  hasPrepaidFutureCycle: boolean;
  hasOpenOrder: boolean;
  nowUtc: Date;
}

export type UpgradeOrderEligibilityResult =
  | {
      eligible: true;
      amountMinor: number;
      currency: "XOF";
      periodStartsAtUtc: Date;
      periodEndsAtUtc: Date;
      newBillingAnchorDay: number;
      targetCycleKey: string;
    }
  | {
      eligible: false;
      httpStatus: 409 | 422;
      code: "CONFLICT" | "BUSINESS_RULE";
      reason:
        | "NOT_AN_UPGRADE"
        | "SUBSCRIPTION_NOT_ELIGIBLE"
        | "PREPAID_FUTURE_CYCLE_CONFLICT"
        | "OPEN_ORDER_ALREADY_EXISTS"
        | "PRICE_NOT_APPROVED";
      message: string;
    };

/**
 * Évalue l'éligibilité d'une montée en gamme immédiate sans prorata (PLAN-011, PLAN-012).
 * - Refuse tout changement qui n'est pas strictement supérieur (`Starter->Pro`, `Pro->Premium`, `Starter->Premium`).
 * - Bloque strictement (`409 CONFLICT`) si un cycle futur prépayé existe (`DEC-049`, `DEC-059`, `PLAN-012`) :
 *   aucun remboursement automatique ni avoir ni prorata n'est calculé — résolution admin SaaS requise.
 * - Refuse tout tarif non approuvé (`DEC-076`).
 * - Démarre un nouveau cycle mensuel complet à `nowUtc` (nouvelle ancre `nowUtc.getUTCDate()`) uniquement après paiement vérifié.
 */
export function evaluateUpgradeOrderEligibility(
  input: UpgradeOrderEligibilityInput,
): UpgradeOrderEligibilityResult {
  if (!isPlanUpgrade(input.currentPlanCode, input.targetPlanCode)) {
    return {
      eligible: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "NOT_AN_UPGRADE",
      message:
        "Le parcours d'upgrade accepte uniquement une formule strictement supérieure (Starter -> Pro, Pro -> Premium ou Starter -> Premium).",
    };
  }

  if (input.subscriptionState === "closed") {
    return {
      eligible: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "SUBSCRIPTION_NOT_ELIGIBLE",
      message: "Un abonnement clôturé ne peut pas faire l'objet d'une montée en gamme.",
    };
  }

  if (input.hasPrepaidFutureCycle) {
    return {
      eligible: false,
      httpStatus: 409,
      code: "CONFLICT",
      reason: "PREPAID_FUTURE_CYCLE_CONFLICT",
      message:
        "Un cycle futur prépayé existe déjà sur cet abonnement : changement de formule bloqué sans prorata ni remboursement automatique (DEC-049, DEC-059, PLAN-012). Ouvrez un dossier de résolution financière SaaS.",
    };
  }

  if (input.hasOpenOrder) {
    return {
      eligible: false,
      httpStatus: 409,
      code: "CONFLICT",
      reason: "OPEN_ORDER_ALREADY_EXISTS",
      message:
        "Une commande de paiement est déjà ouverte ou en attente de vérification pour cet établissement.",
    };
  }

  if (!input.priceApproved || input.priceAmountMinor === null || input.priceAmountMinor <= 0) {
    return {
      eligible: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "PRICE_NOT_APPROVED",
      message:
        "Aucun tarif commercial approuvé n'est publié pour la formule cible (DEC-076). Commande d'upgrade bloquée côté serveur.",
    };
  }

  const start = input.nowUtc;
  const anchorDay = start.getUTCDate();
  const end = computeAnchoredMonthlyBoundaryUtc(start, anchorDay, 1);

  return {
    eligible: true,
    amountMinor: input.priceAmountMinor,
    currency: "XOF",
    periodStartsAtUtc: start,
    periodEndsAtUtc: end,
    newBillingAnchorDay: anchorDay,
    targetCycleKey: formatUtcCycleKey(start),
  };
}

// ============================================================================
// 2. DOWNGRADE PROGRAMMÉ & RÉCONCILIATION À L'ÉCHÉANCE (DEC-021..053, PLAN-013..014)
// ============================================================================

export interface ActiveMemberSnapshot {
  membershipId: string;
  userId: string;
  isPrimaryOwner: boolean;
}

export interface ActiveZoneSnapshot {
  zoneId: string;
  name: string;
}

export interface FutureReservationZoneAllocation {
  reservationId: string;
  reference: string;
  zoneId: string;
  serviceStartIso: string;
}

export interface DowngradePreconditionInput {
  subscriptionState: SubscriptionState;
  currentPlanCode: PlanCode;
  targetPlanCode: PlanCode;
  hasPrepaidFutureCycle: boolean;
  effectiveAtUtc: Date | null;
  activeMembers: readonly ActiveMemberSnapshot[];
  activeZones: readonly ActiveZoneSnapshot[];
  retainMemberIds: readonly string[];
  retainZoneIds: readonly string[];
  futureActiveReservations: readonly FutureReservationZoneAllocation[];
}

export type DowngradePreconditionResult =
  | {
      allowed: true;
      effectiveAtUtc: Date;
      normalizedRetainMemberIds: string[];
      normalizedRetainZoneIds: string[];
      membersToSuspendAtMaturity: string[];
      zonesToDeactivateAtMaturity: string[];
    }
  | {
      allowed: false;
      httpStatus: 409 | 422;
      code: "CONFLICT" | "BUSINESS_RULE";
      reason:
        | "NOT_A_DOWNGRADE"
        | "SUBSCRIPTION_NOT_ELIGIBLE"
        | "PREPAID_FUTURE_CYCLE_CONFLICT"
        | "MISSING_EFFECTIVE_BOUNDARY"
        | "INVALID_MEMBER_SELECTION"
        | "PRIMARY_OWNER_MUST_BE_RETAINED"
        | "SEAT_CAP_EXCEEDED"
        | "INVALID_ZONE_SELECTION"
        | "ZONE_CAP_EXCEEDED"
        | "FUTURE_RESERVATIONS_IN_DEACTIVATED_ZONES";
      message: string;
      impactedReservationIds?: string[];
    };

/**
 * Valide de manière stricte la programmation d'une descente de formule (`DEC-021`, `DEC-027`,
 * `DEC-029`, `DEC-035`, `DEC-049`, `PLAN-013`).
 * - Bloque (`409`) en présence d'un cycle futur prépayé (`DEC-049`, `DEC-059`).
 * - Vérifie que le propriétaire principal est toujours conservé et que le nombre de sièges conservés
 *   respecte `maxSeats` de la formule cible (1 en Starter, 5 en Pro).
 * - Vérifie que les zones conservées respectent `maxActiveZones` de la formule cible (1 en Starter).
 * - Bloque (`422`, `PLAN-013`) si au moins une réservation future active (`>= effectiveAt`) reste
 *   allouée à une zone appelée à être désactivée : aucune réservation n'est jamais annulée ni supprimée.
 */
export function evaluateDowngradePreconditions(
  input: DowngradePreconditionInput,
): DowngradePreconditionResult {
  if (!isPlanDowngrade(input.currentPlanCode, input.targetPlanCode)) {
    return {
      allowed: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "NOT_A_DOWNGRADE",
      message:
        "Le parcours de descente accepte uniquement une formule strictement inférieure (Premium -> Pro, Premium -> Starter ou Pro -> Starter).",
    };
  }

  if (input.subscriptionState === "closed") {
    return {
      allowed: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "SUBSCRIPTION_NOT_ELIGIBLE",
      message: "Un abonnement clôturé ne peut pas programmer de descente de formule.",
    };
  }

  if (input.hasPrepaidFutureCycle) {
    return {
      allowed: false,
      httpStatus: 409,
      code: "CONFLICT",
      reason: "PREPAID_FUTURE_CYCLE_CONFLICT",
      message:
        "Un cycle futur prépayé existe déjà sur cet abonnement : la descente programmée nécessite une résolution financière SaaS préalable (DEC-049, DEC-059, PLAN-012).",
    };
  }

  if (!input.effectiveAtUtc) {
    return {
      allowed: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "MISSING_EFFECTIVE_BOUNDARY",
      message: "Aucune échéance de cycle disponible pour programmer la descente.",
    };
  }

  const targetEntitlements = PLAN_ENTITLEMENTS_V42[input.targetPlanCode];
  const activeMemberMap = new Map(input.activeMembers.map((m) => [m.membershipId, m]));
  const primaryOwner = input.activeMembers.find((m) => m.isPrimaryOwner);

  const uniqueRetainMembers = Array.from(new Set(input.retainMemberIds));
  for (const mId of uniqueRetainMembers) {
    if (!activeMemberMap.has(mId)) {
      return {
        allowed: false,
        httpStatus: 422,
        code: "BUSINESS_RULE",
        reason: "INVALID_MEMBER_SELECTION",
        message: "La sélection contient un membre inexistant ou non actif dans cet établissement.",
      };
    }
  }

  if (primaryOwner && !uniqueRetainMembers.includes(primaryOwner.membershipId)) {
    return {
      allowed: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "PRIMARY_OWNER_MUST_BE_RETAINED",
      message:
        "Le propriétaire principal doit obligatoirement faire partie des membres conservés (DEC-029).",
    };
  }

  if (
    targetEntitlements.maxSeats !== null &&
    uniqueRetainMembers.length > targetEntitlements.maxSeats
  ) {
    return {
      allowed: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "SEAT_CAP_EXCEEDED",
      message: `La formule ${input.targetPlanCode} autorise au maximum ${targetEntitlements.maxSeats} siège(s) actif(s) (${uniqueRetainMembers.length} sélectionné(s)).`,
    };
  }

  // Si tous les membres actifs tiennent dans le plafond et que le client n'a pas omis certains membres,
  // les membres non sélectionnés seront suspendus à l'échéance (jamais supprimés).
  const retainMemberSet = new Set(uniqueRetainMembers);
  const membersToSuspendAtMaturity = input.activeMembers
    .filter((m) => !retainMemberSet.has(m.membershipId))
    .map((m) => m.membershipId);

  const activeZoneMap = new Map(input.activeZones.map((z) => [z.zoneId, z]));
  const uniqueRetainZones = Array.from(new Set(input.retainZoneIds));

  for (const zId of uniqueRetainZones) {
    if (!activeZoneMap.has(zId)) {
      return {
        allowed: false,
        httpStatus: 422,
        code: "BUSINESS_RULE",
        reason: "INVALID_ZONE_SELECTION",
        message: "La sélection contient une zone inexistante ou déjà inactive.",
      };
    }
  }

  if (targetEntitlements.maxActiveZones !== null) {
    if (input.activeZones.length > 0 && uniqueRetainZones.length === 0) {
      return {
        allowed: false,
        httpStatus: 422,
        code: "BUSINESS_RULE",
        reason: "INVALID_ZONE_SELECTION",
        message: "Sélectionnez au moins 1 zone active à conserver lors de la descente vers Starter.",
      };
    }
    if (uniqueRetainZones.length > targetEntitlements.maxActiveZones) {
      return {
        allowed: false,
        httpStatus: 422,
        code: "BUSINESS_RULE",
        reason: "ZONE_CAP_EXCEEDED",
        message: `La formule ${input.targetPlanCode} autorise au maximum ${targetEntitlements.maxActiveZones} zone(s) active(s) (${uniqueRetainZones.length} sélectionnée(s)).`,
      };
    }
  }

  // Pour Pro (zones illimitées), si retainZoneIds est vide on conserve toutes les zones actives par défaut
  const effectiveRetainZones =
    targetEntitlements.maxActiveZones === null && uniqueRetainZones.length === 0
      ? input.activeZones.map((z) => z.zoneId)
      : uniqueRetainZones;
  const retainZoneSet = new Set(effectiveRetainZones);
  const zonesToDeactivateAtMaturity = input.activeZones
    .filter((z) => !retainZoneSet.has(z.zoneId))
    .map((z) => z.zoneId);

  // PLAN-013 / DEC-035 : aucune réservation future active ne peut rester dans une zone qui sera désactivée
  if (zonesToDeactivateAtMaturity.length > 0) {
    const deactivatedZoneSet = new Set(zonesToDeactivateAtMaturity);
    const impacted = input.futureActiveReservations.filter((r) =>
      deactivatedZoneSet.has(r.zoneId),
    );
    if (impacted.length > 0) {
      return {
        allowed: false,
        httpStatus: 422,
        code: "BUSINESS_RULE",
        reason: "FUTURE_RESERVATIONS_IN_DEACTIVATED_ZONES",
        message: `${impacted.length} réservation(s) future(s) active(s) sont encore allouées à une zone devant être désactivée. Réaffectez-les d'abord vers la zone conservée avant de programmer la descente (DEC-035, PLAN-013).`,
        impactedReservationIds: impacted.map((r) => r.reservationId),
      };
    }
  }

  return {
    allowed: true,
    effectiveAtUtc: input.effectiveAtUtc,
    normalizedRetainMemberIds: uniqueRetainMembers,
    normalizedRetainZoneIds: effectiveRetainZones,
    membersToSuspendAtMaturity,
    zonesToDeactivateAtMaturity,
  };
}

export interface DowngradeMaturityReconciliationInput {
  targetPlanCode: PlanCode;
  currentActiveMembers: readonly ActiveMemberSnapshot[];
  currentActiveZones: readonly ActiveZoneSnapshot[];
  requestedRetainMemberIds: readonly string[];
  requestedRetainZoneIds: readonly string[];
  futureActiveReservations: readonly FutureReservationZoneAllocation[];
}

export interface DowngradeMaturityReconciliationResult {
  appliedState: "applied" | "applied_with_conflict";
  retainedMemberIds: string[];
  skippedDepartedRetainMemberIds: string[];
  memberIdsToSuspend: string[];
  retainedZoneIds: string[];
  skippedInactiveRetainZoneIds: string[];
  zoneIdsToDeactivate: string[];
  conflictedFutureReservationIds: string[];
}

/**
 * Réconciliation atomique d'une descente programmée à l'échéance (`05_Machines_a_etats.md §4`,
 * `DEC-029`, `DEC-036`, `DEC-052`, `DEC-053`, `PLAN-014`) :
 * - Si un membre initialement retenu a quitté l'établissement entre la programmation et l'échéance :
 *   on l'ignore SANS JAMAIS le remplacer automatiquement par un autre membre (`DEC-053`, `PLAN-014`) !
 * - Le propriétaire principal actif est toujours protégé.
 * - Tous les autres membres excédentaires sont suspendus (jamais supprimés, historique préservé).
 * - Les zones excédentaires sont désactivées (`is_active = false`, jamais supprimées).
 * - Si des réservations futures actives sont apparues tardivement dans une zone désactivée :
 *   elles NE SONT JAMAIS supprimées ni annulées ; la demande passe en `applied_with_conflict`
 *   afin d'ouvrir un dossier d'incident traçable tout en appliquant strictement les droits réduits (`DEC-052`).
 */
export function reconcileDowngradeAtMaturity(
  input: DowngradeMaturityReconciliationInput,
): DowngradeMaturityReconciliationResult {
  const targetEntitlements = PLAN_ENTITLEMENTS_V42[input.targetPlanCode];
  const activeMemberById = new Map(input.currentActiveMembers.map((m) => [m.membershipId, m]));
  const primaryOwner = input.currentActiveMembers.find((m) => m.isPrimaryOwner);

  const retainedMemberSet = new Set<string>();
  const skippedDepartedRetainMemberIds: string[] = [];

  if (primaryOwner) {
    retainedMemberSet.add(primaryOwner.membershipId);
  }

  for (const requestedId of input.requestedRetainMemberIds) {
    if (!activeMemberById.has(requestedId)) {
      skippedDepartedRetainMemberIds.push(requestedId);
      continue;
    }
    if (
      targetEntitlements.maxSeats === null ||
      retainedMemberSet.size < targetEntitlements.maxSeats ||
      retainedMemberSet.has(requestedId)
    ) {
      retainedMemberSet.add(requestedId);
    }
  }

  // Note DEC-053 / PLAN-014 : aucun remplissage automatique si retainedMemberSet.size < maxSeats !
  const memberIdsToSuspend = input.currentActiveMembers
    .filter((m) => !retainedMemberSet.has(m.membershipId))
    .map((m) => m.membershipId);

  const activeZoneById = new Map(input.currentActiveZones.map((z) => [z.zoneId, z]));
  const retainedZoneSet = new Set<string>();
  const skippedInactiveRetainZoneIds: string[] = [];

  if (targetEntitlements.maxActiveZones === null) {
    for (const z of input.currentActiveZones) {
      retainedZoneSet.add(z.zoneId);
    }
  } else {
    for (const requestedZoneId of input.requestedRetainZoneIds) {
      if (!activeZoneById.has(requestedZoneId)) {
        skippedInactiveRetainZoneIds.push(requestedZoneId);
        continue;
      }
      if (retainedZoneSet.size < targetEntitlements.maxActiveZones) {
        retainedZoneSet.add(requestedZoneId);
      }
    }
  }

  const zoneIdsToDeactivate = input.currentActiveZones
    .filter((z) => !retainedZoneSet.has(z.zoneId))
    .map((z) => z.zoneId);

  const deactivatedSet = new Set(zoneIdsToDeactivate);
  const conflictedFutureReservationIds = input.futureActiveReservations
    .filter((r) => deactivatedSet.has(r.zoneId))
    .map((r) => r.reservationId);

  return {
    appliedState: conflictedFutureReservationIds.length > 0 ? "applied_with_conflict" : "applied",
    retainedMemberIds: Array.from(retainedMemberSet),
    skippedDepartedRetainMemberIds,
    memberIdsToSuspend,
    retainedZoneIds: Array.from(retainedZoneSet),
    skippedInactiveRetainZoneIds,
    zoneIdsToDeactivate,
    conflictedFutureReservationIds,
  };
}
