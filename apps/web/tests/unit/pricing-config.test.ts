import { describe, expect, it } from "vitest";
import {
  formatFcfaMonthly,
  formatXofInteger,
  resolvePublicPricingConfig,
} from "../../src/lib/pricing-config";

describe("pricing-config — Grille tarifaire officielle FCFA & fail-closed DEC-076", () => {
  it("formate les montants XOF en FCFA de manière déterministe", () => {
    expect(formatXofInteger(15000)).toBe("15\u00A0000");
    expect(formatXofInteger(39000)).toBe("39\u00A0000");
    expect(formatXofInteger(79000)).toBe("79\u00A0000");
    expect(formatFcfaMonthly(39000)).toBe("39\u00A0000 FCFA/mois");
  });

  it("masque les tarifs (« Sur demande ») lorsque PRICING_PUBLIC_ENABLED est absent ou false", () => {
    const off = resolvePublicPricingConfig({});
    expect(off.pricingPublicEnabled).toBe(false);
    expect(off.plans.starter.fullLabel).toBe("Sur demande");
    expect(off.plans.pro.fullLabel).toBe("Sur demande");
    expect(off.plans.premium.fullLabel).toBe("Sur demande");
    expect(off.sectionSubtitle).toContain("Tarifs en cours de validation");

    const explicitFalse = resolvePublicPricingConfig({ PRICING_PUBLIC_ENABLED: "false" });
    expect(explicitFalse.pricingPublicEnabled).toBe(false);
  });

  it("publie les tarifs officiels 15 000 / 39 000 / 79 000 FCFA/mois lorsque PRICING_PUBLIC_ENABLED=true", () => {
    const on = resolvePublicPricingConfig({ PRICING_PUBLIC_ENABLED: "true" });
    expect(on.pricingPublicEnabled).toBe(true);
    expect(on.plans.starter.amountXof).toBe(15000);
    expect(on.plans.starter.fullLabel).toBe("15\u00A0000 FCFA/mois");
    expect(on.plans.pro.amountXof).toBe(39000);
    expect(on.plans.pro.fullLabel).toBe("39\u00A0000 FCFA/mois");
    expect(on.plans.premium.amountXof).toBe(79000);
    expect(on.plans.premium.fullLabel).toBe("79\u00A0000 FCFA/mois");
    expect(on.sectionSubtitle).toContain("Abonnement mensuel en FCFA");
  });
});
