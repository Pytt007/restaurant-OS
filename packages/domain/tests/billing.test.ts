import { describe, expect, it } from "vitest";
import {
  computeOrderExpiresAtUtc,
  evaluateRenewalOrderEligibility,
  isOrderTerminalState,
  isOrderTransitionAllowed,
  reconcileWebhookWithProviderStatus,
} from "../src/index";

describe("L08 — Règles métier pures commandes, paiements, webhooks & facturation", () => {
  it("machine à états paiement (05_Machines_a_etats §5) : terminaux immuables, transitions légales strictes", () => {
    expect(isOrderTransitionAllowed("created", "pending")).toBe(true);
    expect(isOrderTransitionAllowed("pending", "verified_paid")).toBe(true);
    expect(isOrderTransitionAllowed("pending", "under_review")).toBe(true);
    expect(isOrderTransitionAllowed("pending", "failed")).toBe(true);
    expect(isOrderTransitionAllowed("pending", "expired")).toBe(true);
    expect(isOrderTransitionAllowed("under_review", "verified_paid")).toBe(true);
    expect(isOrderTransitionAllowed("under_review", "failed")).toBe(true);

    expect(isOrderTerminalState("verified_paid")).toBe(true);
    expect(isOrderTerminalState("failed")).toBe(true);
    expect(isOrderTerminalState("expired")).toBe(true);
    expect(isOrderTerminalState("canceled")).toBe(true);

    expect(isOrderTransitionAllowed("verified_paid", "failed")).toBe(false);
    expect(isOrderTransitionAllowed("verified_paid", "pending")).toBe(false);
    expect(isOrderTransitionAllowed("failed", "verified_paid")).toBe(false);
    expect(isOrderTransitionAllowed("expired", "verified_paid")).toBe(false);
  });

  it("DEC-076 : refuse strictement toute commande si le tarif catalogue n'est pas officiellement approuvé", () => {
    const res = evaluateRenewalOrderEligibility({
      subscriptionState: "trial",
      billingAnchorDay: 15,
      currentPlanCode: "pro",
      scheduledPlanCode: null,
      targetPlanCode: "pro",
      priceApproved: false,
      priceAmountMinor: null,
      hasPrepaidFutureCycle: false,
      hasOpenOrder: false,
      currentCycle: null,
      nowUtc: new Date("2026-04-01T10:00:00.000Z"),
    });
    expect(res.eligible).toBe(false);
    if (!res.eligible) {
      expect(res.httpStatus).toBe(422);
      expect(res.reason).toBe("PRICE_NOT_APPROVED");
    }
  });

  it("PLAN-009 & PLAN-010 (DEC-026, DEC-048) : renouvellement anticipé sans perte de jours et blocage 2e prépaiement", () => {
    const now = new Date("2026-01-20T12:00:00.000Z");
    const curStart = new Date("2025-12-31T00:00:00.000Z");
    const curEnd = new Date("2026-01-31T00:00:00.000Z");

    const ok = evaluateRenewalOrderEligibility({
      subscriptionState: "active",
      billingAnchorDay: 31,
      currentPlanCode: "pro",
      scheduledPlanCode: null,
      targetPlanCode: "pro",
      priceApproved: true,
      priceAmountMinor: 1000,
      hasPrepaidFutureCycle: false,
      hasOpenOrder: false,
      currentCycle: { startsAtUtc: curStart, endsAtUtc: curEnd, paidState: "paid" },
      nowUtc: now,
    });
    expect(ok.eligible).toBe(true);
    if (ok.eligible) {
      expect(ok.isPrepaidFutureTarget).toBe(true);
      expect(ok.periodStartsAtUtc.toISOString()).toBe("2026-01-31T00:00:00.000Z");
      expect(ok.periodEndsAtUtc.toISOString()).toBe("2026-02-28T00:00:00.000Z");
      expect(ok.targetCycleKey).toBe("2026-01-31");
    }

    const blockedSecond = evaluateRenewalOrderEligibility({
      subscriptionState: "active",
      billingAnchorDay: 31,
      currentPlanCode: "pro",
      scheduledPlanCode: null,
      targetPlanCode: "pro",
      priceApproved: true,
      priceAmountMinor: 1000,
      hasPrepaidFutureCycle: true,
      hasOpenOrder: false,
      currentCycle: { startsAtUtc: curStart, endsAtUtc: curEnd, paidState: "paid" },
      nowUtc: now,
    });
    expect(blockedSecond.eligible).toBe(false);
    if (!blockedSecond.eligible) {
      expect(blockedSecond.httpStatus).toBe(409);
      expect(blockedSecond.reason).toBe("PREPAID_CYCLE_ALREADY_EXISTS");
    }
  });

  it("PAY-005 (DEC-028, DEC-058) : 2+ cycles impayés -> refuse commande automatique (régularisation admin)", () => {
    const res = evaluateRenewalOrderEligibility({
      subscriptionState: "restricted",
      billingAnchorDay: 31,
      currentPlanCode: "starter",
      scheduledPlanCode: null,
      targetPlanCode: "starter",
      priceApproved: true,
      priceAmountMinor: 1000,
      hasPrepaidFutureCycle: false,
      hasOpenOrder: false,
      currentCycle: {
        startsAtUtc: new Date("2026-01-01T00:00:00.000Z"),
        endsAtUtc: new Date("2026-01-31T00:00:00.000Z"),
        paidState: "unpaid",
      },
      nowUtc: new Date("2026-03-15T10:00:00.000Z"),
    });
    expect(res.eligible).toBe(false);
    if (!res.eligible) {
      expect(res.httpStatus).toBe(422);
      expect(res.reason).toBe("MULTI_CYCLE_ADMIN_REGULARIZATION_REQUIRED");
    }
  });

  it("PAY-002 & désordre : détecte montant/devise/marchand falsifiés et ignore tout événement après terminal", () => {
    // Montant falsifié -> under_review_mismatch (jamais verified_paid)
    const tamperedAmount = reconcileWebhookWithProviderStatus({
      currentOrderState: "pending",
      expectedAmountMinor: 1000,
      expectedCurrency: "XOF",
      expectedMerchantId: "sim-merchant-ci",
      expectedOrderReference: "ORD-20260401-ABCDEF12",
      webhookEventType: "payment.succeeded",
      webhookAmountMinor: 500,
      webhookCurrency: "XOF",
      webhookMerchantId: "sim-merchant-ci",
      webhookOrderReference: "ORD-20260401-ABCDEF12",
      providerVerifiedStatus: "verified_paid",
      providerVerifiedAmountMinor: 500,
      providerVerifiedCurrency: "XOF",
    });
    expect(tamperedAmount.decision).toBe("under_review_mismatch");

    // Devise falsifiée -> under_review_mismatch
    const tamperedCurrency = reconcileWebhookWithProviderStatus({
      currentOrderState: "pending",
      expectedAmountMinor: 1000,
      expectedCurrency: "XOF",
      expectedMerchantId: "sim-merchant-ci",
      expectedOrderReference: "ORD-20260401-ABCDEF12",
      webhookEventType: "payment.succeeded",
      webhookAmountMinor: 1000,
      webhookCurrency: "EUR",
      webhookMerchantId: "sim-merchant-ci",
      webhookOrderReference: "ORD-20260401-ABCDEF12",
      providerVerifiedStatus: "verified_paid",
      providerVerifiedAmountMinor: 1000,
      providerVerifiedCurrency: "XOF",
    });
    expect(tamperedCurrency.decision).toBe("under_review_mismatch");

    // Provider encore pending malgré webhook success -> under_review_mismatch (PAY-004)
    const unverifiedProvider = reconcileWebhookWithProviderStatus({
      currentOrderState: "pending",
      expectedAmountMinor: 1000,
      expectedCurrency: "XOF",
      expectedMerchantId: "sim-merchant-ci",
      expectedOrderReference: "ORD-20260401-ABCDEF12",
      webhookEventType: "payment.succeeded",
      webhookAmountMinor: 1000,
      webhookCurrency: "XOF",
      webhookMerchantId: "sim-merchant-ci",
      webhookOrderReference: "ORD-20260401-ABCDEF12",
      providerVerifiedStatus: "pending",
      providerVerifiedAmountMinor: 1000,
      providerVerifiedCurrency: "XOF",
    });
    expect(unverifiedProvider.decision).toBe("under_review_mismatch");

    // Événement failed reçu dans le désordre après verified_paid -> ignored_out_of_order
    const outOfOrder = reconcileWebhookWithProviderStatus({
      currentOrderState: "verified_paid",
      expectedAmountMinor: 1000,
      expectedCurrency: "XOF",
      expectedMerchantId: "sim-merchant-ci",
      expectedOrderReference: "ORD-20260401-ABCDEF12",
      webhookEventType: "payment.failed",
      webhookAmountMinor: 1000,
      webhookCurrency: "XOF",
      webhookMerchantId: "sim-merchant-ci",
      webhookOrderReference: "ORD-20260401-ABCDEF12",
      providerVerifiedStatus: "failed",
      providerVerifiedAmountMinor: 1000,
      providerVerifiedCurrency: "XOF",
    });
    expect(outOfOrder.decision).toBe("ignored_out_of_order");

    // Nominal confirmé -> mark_verified_paid
    const ok = reconcileWebhookWithProviderStatus({
      currentOrderState: "pending",
      expectedAmountMinor: 1000,
      expectedCurrency: "XOF",
      expectedMerchantId: "sim-merchant-ci",
      expectedOrderReference: "ORD-20260401-ABCDEF12",
      webhookEventType: "payment.succeeded",
      webhookAmountMinor: 1000,
      webhookCurrency: "XOF",
      webhookMerchantId: "sim-merchant-ci",
      webhookOrderReference: "ORD-20260401-ABCDEF12",
      providerVerifiedStatus: "verified_paid",
      providerVerifiedAmountMinor: 1000,
      providerVerifiedCurrency: "XOF",
    });
    expect(ok.decision).toBe("mark_verified_paid");
  });

  it("calcule exactement la TTL checkout de 30 minutes", () => {
    const start = new Date("2026-04-01T10:00:00.000Z");
    expect(computeOrderExpiresAtUtc(start).toISOString()).toBe("2026-04-01T10:30:00.000Z");
  });
});
