import { OFFICIAL_MONTHLY_PRICES_XOF, type PlanCode } from "@ros/domain";

export interface PublicPlanPriceDisplay {
  readonly code: PlanCode;
  readonly amountXof: number;
  readonly currency: "XOF";
  readonly formattedAmount: string;
  readonly cadenceLabel: string;
  readonly fullLabel: string;
}

export interface PublicPricingConfig {
  readonly pricingPublicEnabled: boolean;
  readonly sectionSubtitle: string;
  readonly plans: Readonly<Record<PlanCode, PublicPlanPriceDisplay>>;
}

/**
 * Formate un montant entier en FCFA avec séparateur de milliers par espace insécable fin/standard
 * de façon 100 % déterministe quel que soit l'ICU du runtime (Node / workerd).
 */
export function formatXofInteger(amount: number): string {
  const safe = Math.max(0, Math.round(amount));
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
}

export function formatFcfaMonthly(amount: number): string {
  return `${formatXofInteger(amount)} FCFA/mois`;
}

/**
 * Résout l'affichage public des tarifs sur la vitrine (DEC-076).
 * - Lorsque `PRICING_PUBLIC_ENABLED="true"`, affiche la grille officielle approuvée (v2).
 * - Sinon (local / test / flag désactivé), affiche « Sur demande » en fail-closed.
 */
export function resolvePublicPricingConfig(
  rawEnv: Record<string, string | undefined> = process.env,
): PublicPricingConfig {
  const pricingPublicEnabled = (rawEnv.PRICING_PUBLIC_ENABLED ?? "").trim().toLowerCase() === "true";

  const buildPlan = (code: PlanCode): PublicPlanPriceDisplay => {
    const amountXof = OFFICIAL_MONTHLY_PRICES_XOF[code];
    const formattedAmount = `${formatXofInteger(amountXof)} FCFA`;
    return {
      code,
      amountXof,
      currency: "XOF",
      formattedAmount,
      cadenceLabel: "/mois",
      fullLabel: pricingPublicEnabled ? `${formattedAmount}/mois` : "Sur demande",
    };
  };

  return {
    pricingPublicEnabled,
    sectionSubtitle: pricingPublicEnabled
      ? "Les trois formules permettent à vos clients de réserver sans créer de compte et vous garantissent de pouvoir importer ou récupérer l'ensemble de vos données à tout moment. Abonnement mensuel en FCFA, sans frais cachés."
      : "Les trois formules permettent à vos clients de réserver sans créer de compte et vous garantissent de pouvoir importer ou récupérer l'ensemble de vos données à tout moment. Tarifs en cours de validation (non publiés).",
    plans: {
      starter: buildPlan("starter"),
      pro: buildPlan("pro"),
      premium: buildPlan("premium"),
    },
  };
}
