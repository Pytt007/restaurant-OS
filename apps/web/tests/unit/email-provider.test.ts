import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  EmailProviderProductionBlockedError,
  getActiveEmailProvider,
  isEmailDeliveryAvailable,
  resolveEmailChannelMetadata,
} from "../../src/lib/email-provider";

describe("email-provider — sélection fail-closed simulateur local vs Brevo", () => {
  it("sélectionne LocalEmailSimulator en local/test avec EMAIL_PROVIDER=fake", () => {
    const provider = getActiveEmailProvider({ APP_ENV: "test", EMAIL_PROVIDER: "fake" });
    expect(provider.providerName).toBe("local_email_simulator");
    expect(provider.isSimulator).toBe(true);
    expect(isEmailDeliveryAvailable({ APP_ENV: "test" })).toBe(true);
    expect(resolveEmailChannelMetadata({ APP_ENV: "local" }).providerMode).toBe(
      "local_email_simulator",
    );
  });

  it("bloque en fail-closed staging/production lorsque EMAIL_PROVIDER=fake ou Brevo incomplet", () => {
    expect(() => getActiveEmailProvider({ APP_ENV: "production", EMAIL_PROVIDER: "fake" })).toThrow(
      EmailProviderProductionBlockedError,
    );
    expect(isEmailDeliveryAvailable({ APP_ENV: "staging", EMAIL_PROVIDER: "fake" })).toBe(false);
    expect(
      resolveEmailChannelMetadata({ APP_ENV: "staging", EMAIL_PROVIDER: "fake" }).providerMode,
    ).toBe("disabled");

    expect(() =>
      getActiveEmailProvider({
        APP_ENV: "production",
        EMAIL_PROVIDER: "brevo",
        BREVO_API_KEY: "synthetic-key",
      }),
    ).toThrow(EmailProviderProductionBlockedError);
  });

  it("sélectionne BrevoEmailProvider en staging/production lorsque toute la configuration HTTPS est fournie", () => {
    const env = {
      APP_ENV: "production",
      EMAIL_PROVIDER: "brevo",
      BREVO_API_KEY: "synthetic-prod-brevo-token",
      BREVO_API_BASE_URL: "https://mail-gateway.example.invalid/v3",
      BREVO_SENDER_EMAIL: "no-reply@restaurant-os.example",
      BREVO_SENDER_NAME: "Restaurant OS",
    };
    const provider = getActiveEmailProvider(env);
    expect(provider.providerName).toBe("brevo");
    expect(provider.isSimulator).toBe(false);
    expect(isEmailDeliveryAvailable(env)).toBe(true);
    expect(resolveEmailChannelMetadata(env).providerMode).toBe("brevo");
  });
});
