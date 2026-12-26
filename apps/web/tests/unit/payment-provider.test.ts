import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { JekoProductionBlockedError } from "@ros/providers";
import { getActiveJekoGateway, isLiveJekoEnabled } from "../../src/lib/payment-provider";

describe("payment-provider — sélection fail-closed simulateur vs Jèko live", () => {
  it("sélectionne JekoLocalSimulator en local/test et bloque staging/prod par défaut", () => {
    const sim = getActiveJekoGateway({ APP_ENV: "test" });
    expect(sim.providerId).toBe("jeko_simulator");
    expect(sim.isSimulator).toBe(true);
    expect(isLiveJekoEnabled({ APP_ENV: "production" })).toBe(false);

    expect(() =>
      getActiveJekoGateway({ APP_ENV: "production", REAL_PAYMENTS_ENABLED: "false" }),
    ).toThrow(JekoProductionBlockedError);
  });

  it("sélectionne JekoLiveGateway uniquement quand tous les flags et secrets HTTPS sont présents", () => {
    const prodEnv = {
      APP_ENV: "production",
      REAL_PAYMENTS_ENABLED: "true",
      PAYMENT_PROVIDER: "jeko",
      PAYMENT_PROVIDER_MODE: "jeko_live",
      JEKO_API_KEY: "synthetic-prod-jeko-key-not-real",
      JEKO_API_KEY_ID: "key-id-001",
      JEKO_API_BASE_URL: "https://pay-gateway.example.invalid",
      JEKO_STORE_ID: "418c1964-4e13-442e-932c-7a7b0682cb07",
      JEKO_WEBHOOK_SECRET: "synthetic-webhook-secret-prod",
      APP_URL: "https://app.restaurant-os.example",
    };
    expect(isLiveJekoEnabled(prodEnv)).toBe(true);
    const live = getActiveJekoGateway(prodEnv);
    expect(live.providerId).toBe("jeko");
    expect(live.isSimulator).toBe(false);
    expect(live.merchantId).toBe("418c1964-4e13-442e-932c-7a7b0682cb07");
  });
});
