import type { PlanCode } from "./index";
import {
  computeAnchoredMonthlyBoundaryUtc,
  formatUtcCycleKey,
  requiresAdminRegularizationForMissedCycles,
  type SubscriptionState,
} from "./subscriptions";

/**
 * Restaurant OS — Règles métier pures Lot 8 (L08) :
 * Commandes d'abonnement, machine à états paiement (05_Machines_a_etats §5),
 * rapprochement webhook + vérification serveur fournisseur (08_Paiement §2, PAY-001..005),
 * calcul de cycle cible (PLAN-009, PLAN-010, DEC-025, DEC-026, DEC-028, DEC-048, DEC-076).
 */

export const BILLING_POLICY_V42 = {
  currency: "XOF" as const,
  orderCheckoutTtlMinutes: 30,
  webhookMaxSkewSeconds: 300,
} as const;

export type OrderPurpose =
  | "renewal"
  | "trial_conversion"
  | "grace_regularization"
  | "late_regularization"
  | "upgrade"
  | "admin_regularization";

export type OrderState =
  | "created"
  | "pending"
  | "verified_paid"
  | "failed"
  | "expired"
  | "canceled"
  | "under_review";

export type PaymentAttemptStatus =
  | "created"
  | "pending"
  | "verified_paid"
  | "failed"
  | "expired"
  | "under_review";

export type BillingDocumentStatus = "pending_fne_verification" | "issued" | "failed";

/**
 * Machine à états officielle des commandes / paiements (05_Machines_a_etats.md §5).
 * Les états terminaux (`verified_paid`, `failed`, `expired`, `canceled`) ne régressent jamais.
 */
const ALLOWED_ORDER_TRANSITIONS: Readonly<Record<OrderState, readonly OrderState[]>> = {
  created: ["pending", "failed", "expired", "canceled"],
  pending: ["verified_paid", "failed", "expired", "canceled", "under_review"],
  under_review: ["verified_paid", "failed"],
  verified_paid: [],
  failed: [],
  expired: [],
  canceled: [],
};

export function isOrderTransitionAllowed(from: OrderState, to: OrderState): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export function isOrderTerminalState(state: OrderState): boolean {
  return ALLOWED_ORDER_TRANSITIONS[state].length === 0;
}

export function computeOrderExpiresAtUtc(createdAtUtc: Date): Date {
  return new Date(
    createdAtUtc.getTime() + BILLING_POLICY_V42.orderCheckoutTtlMinutes * 60 * 1000,
  );
}

export interface RenewalOrderEligibilityInput {
  subscriptionState: SubscriptionState;
  billingAnchorDay: number;
  currentPlanCode: PlanCode;
  scheduledPlanCode: PlanCode | null;
  targetPlanCode: PlanCode;
  priceApproved: boolean;
  priceAmountMinor: number | null;
  hasPrepaidFutureCycle: boolean;
  hasOpenOrder: boolean;
  currentCycle: {
    startsAtUtc: Date;
    endsAtUtc: Date;
    paidState: "trial" | "paid" | "grace" | "unpaid" | "prepaid_future";
  } | null;
  nowUtc: Date;
}

export type RenewalOrderEligibilityResult =
  | {
      eligible: true;
      purpose: OrderPurpose;
      amountMinor: number;
      currency: "XOF";
      periodStartsAtUtc: Date;
      periodEndsAtUtc: Date;
      targetCycleKey: string;
      isPrepaidFutureTarget: boolean;
    }
  | {
      eligible: false;
      httpStatus: 409 | 422;
      code: "CONFLICT" | "BUSINESS_RULE";
      reason:
        | "PRICE_NOT_APPROVED"
        | "SUBSCRIPTION_CLOSED"
        | "PLAN_CHANGE_OUT_OF_L08_SCOPE"
        | "PREPAID_CYCLE_ALREADY_EXISTS"
        | "OPEN_ORDER_ALREADY_EXISTS"
        | "MULTI_CYCLE_ADMIN_REGULARIZATION_REQUIRED";
      message: string;
    };

/**
 * Évalue de façon déterministe l'éligibilité et la période exacte d'une commande de renouvellement / régularisation L08.
 * - DEC-076 : refuse strictement tout tarif non approuvé (`priceApproved = false` ou `priceAmountMinor = null`).
 * - DEC-048 / PLAN-010 : refuse tout 2e prépaiement simultané (`409 CONFLICT`).
 * - DEC-028 / DEC-058 / PAY-005 : refuse le paiement automatique en cas de retard multi-cycles (dossier admin Lot 9).
 * - DEC-026 / PLAN-009 : renouvellement anticipé en état `active` affecté au cycle futur sans perdre de jours payés.
 * - DEC-025 / QUOTA-004 : régularisation après échéance/grâce conserve l'ancre et la clé de cycle originale.
 */
export function evaluateRenewalOrderEligibility(
  input: RenewalOrderEligibilityInput,
): RenewalOrderEligibilityResult {
  if (!input.priceApproved || input.priceAmountMinor === null || input.priceAmountMinor <= 0) {
    return {
      eligible: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "PRICE_NOT_APPROVED",
      message:
        "Aucun tarif commercial approuvé n'est publié pour cette formule (DEC-076). Commande bloquée côté serveur.",
    };
  }

  if (input.subscriptionState === "closed") {
    return {
      eligible: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "SUBSCRIPTION_CLOSED",
      message: "L'abonnement est clôturé et ne peut plus recevoir de commande de renouvellement.",
    };
  }

  if (input.hasOpenOrder) {
    return {
      eligible: false,
      httpStatus: 409,
      code: "CONFLICT",
      reason: "OPEN_ORDER_ALREADY_EXISTS",
      message:
        "Une commande de paiement est déjà en cours ou en attente de rapprochement pour cet établissement.",
    };
  }

  // En L08, les renouvellements portent sur le plan applicable courant (ou le choix initial depuis essai/restreint sans cycle payé).
  // Les parcours commerciaux d'upgrade/downgrade entre cycles payés relèvent du Lot 9.
  const isPaidCycleState =
    input.subscriptionState === "active" ||
    input.subscriptionState === "grace" ||
    (input.subscriptionState === "restricted" &&
      input.currentCycle !== null &&
      input.currentCycle.paidState !== "trial");

  const expectedApplicablePlan = input.scheduledPlanCode ?? input.currentPlanCode;
  if (isPaidCycleState && input.targetPlanCode !== expectedApplicablePlan) {
    return {
      eligible: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "PLAN_CHANGE_OUT_OF_L08_SCOPE",
      message:
        "Le changement de formule sur abonnement payant relève du parcours dédié (Lot 9). Utilisez la formule applicable actuelle pour le renouvellement.",
    };
  }

  // Cas 1 : abonnement actif -> renouvellement anticipé du cycle suivant (PLAN-009, PLAN-010, DEC-026, DEC-048)
  if (input.subscriptionState === "active") {
    if (input.hasPrepaidFutureCycle) {
      return {
        eligible: false,
        httpStatus: 409,
        code: "CONFLICT",
        reason: "PREPAID_CYCLE_ALREADY_EXISTS",
        message:
          "Un cycle futur prépayé existe déjà pour cet abonnement (limite stricte d'un seul prépaiement — DEC-048, PLAN-010).",
      };
    }
    if (!input.currentCycle) {
      const start = input.nowUtc;
      const end = computeAnchoredMonthlyBoundaryUtc(start, input.billingAnchorDay, 1);
      return {
        eligible: true,
        purpose: "renewal",
        amountMinor: input.priceAmountMinor,
        currency: "XOF",
        periodStartsAtUtc: start,
        periodEndsAtUtc: end,
        targetCycleKey: formatUtcCycleKey(start),
        isPrepaidFutureTarget: false,
      };
    }

    const start = input.currentCycle.endsAtUtc;
    const end = computeAnchoredMonthlyBoundaryUtc(start, input.billingAnchorDay, 1);
    return {
      eligible: true,
      purpose: "renewal",
      amountMinor: input.priceAmountMinor,
      currency: "XOF",
      periodStartsAtUtc: start,
      periodEndsAtUtc: end,
      targetCycleKey: formatUtcCycleKey(start),
      isPrepaidFutureTarget: true,
    };
  }

  // Cas 2 : essai Pro 14j ou restreint sans cycle payé préalable -> conversion initiale
  if (
    input.subscriptionState === "trial" ||
    !input.currentCycle ||
    input.currentCycle.paidState === "trial"
  ) {
    const start = input.nowUtc;
    const anchorDay = start.getUTCDate();
    const end = computeAnchoredMonthlyBoundaryUtc(start, anchorDay, 1);
    return {
      eligible: true,
      purpose: "trial_conversion",
      amountMinor: input.priceAmountMinor,
      currency: "XOF",
      periodStartsAtUtc: start,
      periodEndsAtUtc: end,
      targetCycleKey: formatUtcCycleKey(start),
      isPrepaidFutureTarget: false,
    };
  }

  // Cas 3 : grâce 72h ou restreint après cycle payé échu (DEC-025, DEC-028, PAY-005)
  if (
    input.subscriptionState === "restricted" &&
    requiresAdminRegularizationForMissedCycles(
      input.currentCycle.endsAtUtc,
      input.billingAnchorDay,
      input.nowUtc,
    )
  ) {
    return {
      eligible: false,
      httpStatus: 422,
      code: "BUSINESS_RULE",
      reason: "MULTI_CYCLE_ADMIN_REGULARIZATION_REQUIRED",
      message:
        "Plusieurs cycles mensuels sont impayés : une régularisation administrative dédiée est requise sans facturation rétroactive automatique (DEC-028, DEC-058, PAY-005).",
    };
  }

  // Régularisation du cycle original en conservant l'ancre et la clé cible (imputation sans double comptage QUOTA-004)
  const start = input.currentCycle.endsAtUtc;
  const end = computeAnchoredMonthlyBoundaryUtc(start, input.billingAnchorDay, 1);
  return {
    eligible: true,
    purpose: input.subscriptionState === "grace" ? "grace_regularization" : "late_regularization",
    amountMinor: input.priceAmountMinor,
    currency: "XOF",
    periodStartsAtUtc: start,
    periodEndsAtUtc: end,
    targetCycleKey: formatUtcCycleKey(start),
    isPrepaidFutureTarget: false,
  };
}

export interface WebhookReconciliationInput {
  currentOrderState: OrderState;
  expectedAmountMinor: number;
  expectedCurrency: "XOF";
  expectedMerchantId: string;
  expectedOrderReference: string;
  webhookEventType: "payment.succeeded" | "payment.failed" | "payment.expired" | "payment.pending";
  webhookAmountMinor: number;
  webhookCurrency: string;
  webhookMerchantId: string;
  webhookOrderReference: string;
  providerVerifiedStatus: "pending" | "verified_paid" | "failed" | "expired" | "uncertain";
  providerVerifiedAmountMinor: number;
  providerVerifiedCurrency: string;
}

export type WebhookReconciliationDecision =
  | { decision: "ignored_out_of_order"; reason: string }
  | { decision: "under_review_mismatch"; reason: string }
  | { decision: "mark_verified_paid" }
  | { decision: "mark_failed"; reason: string }
  | { decision: "mark_expired"; reason: string }
  | { decision: "keep_pending" };

/**
 * Rapprochement strict webhook + GET serveur fournisseur (05_Machines_a_etats §5, 08_Paiement §2.7, PAY-001..004).
 * - Un webhook ne suffit JAMAIS à marquer `verified_paid` si montant, devise, marchand, référence ou GET serveur divergent.
 * - Un événement hors ordre (ex. `failed`/`pending` reçu après `verified_paid`) ne régresse jamais un état terminal.
 */
export function reconcileWebhookWithProviderStatus(
  input: WebhookReconciliationInput,
): WebhookReconciliationDecision {
  // 1. Contrôle anti-désordre sur états terminaux (05_Machines_a_etats §5)
  if (isOrderTerminalState(input.currentOrderState)) {
    return {
      decision: "ignored_out_of_order",
      reason: `Commande déjà dans l'état terminal '${input.currentOrderState}' ; événement '${input.webhookEventType}' ignoré.`,
    };
  }

  // 2. Contrôles d'intégrité marchand / référence / devise / montant
  if (input.webhookMerchantId !== input.expectedMerchantId) {
    return {
      decision: "under_review_mismatch",
      reason: `Identifiant marchand divergent (attendu '${input.expectedMerchantId}', reçu '${input.webhookMerchantId}').`,
    };
  }

  if (input.webhookOrderReference !== input.expectedOrderReference) {
    return {
      decision: "under_review_mismatch",
      reason: `Référence commande divergente (attendue '${input.expectedOrderReference}', reçue '${input.webhookOrderReference}').`,
    };
  }

  if (
    input.webhookCurrency !== input.expectedCurrency ||
    input.providerVerifiedCurrency !== input.expectedCurrency
  ) {
    return {
      decision: "under_review_mismatch",
      reason: `Devise divergente (attendue '${input.expectedCurrency}', webhook '${input.webhookCurrency}', provider '${input.providerVerifiedCurrency}').`,
    };
  }

  if (input.webhookEventType === "payment.succeeded") {
    if (
      input.webhookAmountMinor !== input.expectedAmountMinor ||
      input.providerVerifiedAmountMinor !== input.expectedAmountMinor
    ) {
      return {
        decision: "under_review_mismatch",
        reason: `Montant divergent (attendu ${input.expectedAmountMinor} ${input.expectedCurrency}, webhook ${input.webhookAmountMinor}, vérifié provider ${input.providerVerifiedAmountMinor}) — PAY-002.`,
      };
    }

    if (input.providerVerifiedStatus !== "verified_paid") {
      return {
        decision: "under_review_mismatch",
        reason: `Statut GET fournisseur non confirmé ('${input.providerVerifiedStatus}') pour un webhook 'payment.succeeded'.`,
      };
    }

    return { decision: "mark_verified_paid" };
  }

  if (input.webhookEventType === "payment.failed") {
    if (input.providerVerifiedStatus === "verified_paid") {
      return {
        decision: "under_review_mismatch",
        reason: "Contradiction : webhook 'payment.failed' alors que le fournisseur confirme 'verified_paid'.",
      };
    }
    return { decision: "mark_failed", reason: "Échec de paiement confirmé par le fournisseur." };
  }

  if (input.webhookEventType === "payment.expired") {
    if (input.providerVerifiedStatus === "verified_paid") {
      return {
        decision: "under_review_mismatch",
        reason: "Contradiction : webhook 'payment.expired' alors que le fournisseur confirme 'verified_paid'.",
      };
    }
    return { decision: "mark_expired", reason: "Session de paiement expirée côté fournisseur." };
  }

  return { decision: "keep_pending" };
}
