import type { PlanCode } from "@ros/domain";

export interface PlatformMessagingPlanLimits {
  readonly planCode: PlanCode;
  readonly smsPlatformMonthlyCap: number;
  readonly whatsappPlatformMonthlyCap: number;
}

/**
 * Plafonds mensuels stricts appliqués côté serveur lorsque le restaurant utilise
 * la passerelle plateforme centralisée DJI'DÈDI (compte opérateur de la plateforme).
 *
 * - Starter : 0 (Simulateur gratuit ou clés BYOK du restaurant uniquement — 0 coût variable plateforme)
 * - Pro     : 200 SMS/mois & 300 messages WhatsApp/mois inclus
 * - Premium : 1 000 SMS/mois & 1 500 messages WhatsApp/mois inclus
 *
 * Lorsque le restaurant saisit ses propres clés BYOK, ces plafonds plateforme ne s'appliquent pas.
 */
export const PLATFORM_MESSAGING_PLAN_LIMITS: Record<
  PlanCode,
  PlatformMessagingPlanLimits
> = {
  starter: {
    planCode: "starter",
    smsPlatformMonthlyCap: 0,
    whatsappPlatformMonthlyCap: 0,
  },
  pro: {
    planCode: "pro",
    smsPlatformMonthlyCap: 200,
    whatsappPlatformMonthlyCap: 300,
  },
  premium: {
    planCode: "premium",
    smsPlatformMonthlyCap: 1000,
    whatsappPlatformMonthlyCap: 1500,
  },
};

export function normalizePlanCode(raw: string | null | undefined): PlanCode {
  if (raw === "pro" || raw === "premium" || raw === "starter") {
    return raw;
  }
  return "starter";
}

export function getPlatformMessagingPlanLimits(
  planCode: string | null | undefined,
): PlatformMessagingPlanLimits {
  return PLATFORM_MESSAGING_PLAN_LIMITS[normalizePlanCode(planCode)];
}

export function computeEffectiveMonthlyMessagingCap(params: {
  requestedCap: number;
  usingPlatformShared: boolean;
  channel: "sms" | "whatsapp";
  planCode: string | null | undefined;
}): number {
  const safeRequested = Math.max(0, Math.round(params.requestedCap));
  if (!params.usingPlatformShared) {
    return safeRequested;
  }
  const limits = getPlatformMessagingPlanLimits(params.planCode);
  const planCap =
    params.channel === "sms"
      ? limits.smsPlatformMonthlyCap
      : limits.whatsappPlatformMonthlyCap;
  if (planCap <= 0) {
    return 0;
  }
  if (safeRequested <= 0) {
    return planCap;
  }
  return Math.min(safeRequested, planCap);
}
