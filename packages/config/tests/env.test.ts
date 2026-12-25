import { describe, expect, it } from "vitest";
import { parseServerEnv } from "../src/env";

describe("parseServerEnv — gardes-fous de configuration Lot 0", () => {
  const validLocal = {
    APP_ENV: "local",
    DATABASE_URL_APP: "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_local",
    BETTER_AUTH_SECRET: "local-only-synthetic-secret-minimum-32-chars-0000",
  };

  it("valide un environnement local sûr avec les flags commerciaux désactivés par défaut", () => {
    const env = parseServerEnv(validLocal);
    expect(env.PRICING_PUBLIC_ENABLED).toBe(false);
    expect(env.REAL_PAYMENTS_ENABLED).toBe(false);
    expect(env.WHATSAPP_ENABLED).toBe(false);
    expect(env.APP_DEFAULT_TIMEZONE).toBe("Africa/Abidjan");
    expect(env.PAYMENT_PROVIDER).toBe("fake");
  });

  it("rejette les paiements réels en environnement local", () => {
    expect(() =>
      parseServerEnv({
        ...validLocal,
        REAL_PAYMENTS_ENABLED: "true",
      }),
    ).toThrow(/paiements réels sont interdits/i);
  });

  it("rejette un secret local en production", () => {
    expect(() =>
      parseServerEnv({
        ...validLocal,
        APP_ENV: "production",
        DATABASE_URL_APP: "postgresql://ros_app:prod_secret@db.internal:5432/ros",
      }),
    ).toThrow(/interdit hors local\/test/i);
  });

  it("rejette PAYMENT_PROVIDER_MODE=jeko_live en local et jeko_simulator en staging/production", () => {
    expect(() =>
      parseServerEnv({
        ...validLocal,
        PAYMENT_PROVIDER_MODE: "jeko_live",
      }),
    ).toThrow(/jeko_live est interdit en local\/test/i);

    expect(() =>
      parseServerEnv({
        APP_ENV: "staging",
        DATABASE_URL_APP: "postgresql://ros_app:staging_secret@db.internal:5432/ros",
        BETTER_AUTH_SECRET: "staging-secret-with-at-least-32-characters-ok",
        PAYMENT_PROVIDER_MODE: "jeko_simulator",
      }),
    ).toThrow(/simulateur Jèko est strictement interdit hors local\/test/i);
  });

  it("rejette REAL_PAYMENTS_ENABLED=true avec PAYMENT_PROVIDER=fake en staging/production", () => {
    expect(() =>
      parseServerEnv({
        APP_ENV: "production",
        DATABASE_URL_APP: "postgresql://ros_app:prod_secret@db.internal:5432/ros",
        BETTER_AUTH_SECRET: "prod-secret-with-at-least-32-characters-ok-99",
        REAL_PAYMENTS_ENABLED: "true",
        PAYMENT_PROVIDER: "fake",
      }),
    ).toThrow(/fournisseur réel/i);
  });

  it("impose la configuration Brevo complète en staging/prod et interdit brevo en local/test", () => {
    expect(() =>
      parseServerEnv({
        ...validLocal,
        EMAIL_PROVIDER: "brevo",
      }),
    ).toThrow(/EMAIL_PROVIDER=brevo est interdit/i);

    expect(() =>
      parseServerEnv({
        APP_ENV: "production",
        DATABASE_URL_APP: "postgresql://ros_app:prod_secret@db.internal:5432/ros",
        BETTER_AUTH_SECRET: "prod-secret-with-at-least-32-characters-ok-99",
        EMAIL_PROVIDER: "brevo",
      }),
    ).toThrow(/BREVO_API_KEY|BREVO_API_BASE_URL|BREVO_SENDER_EMAIL/i);

    const validBrevo = parseServerEnv({
      APP_ENV: "staging",
      DATABASE_URL_APP: "postgresql://ros_app:staging_secret@db.internal:5432/ros",
      BETTER_AUTH_SECRET: "staging-secret-with-at-least-32-characters-ok",
      EMAIL_PROVIDER: "brevo",
      BREVO_API_KEY: "synthetic-staging-brevo-token",
      BREVO_API_BASE_URL: "https://mail-gateway.example.invalid/v3",
      BREVO_SENDER_EMAIL: "no-reply@restaurant-os.example",
      BREVO_SENDER_NAME: "Restaurant OS",
    });
    expect(validBrevo.EMAIL_PROVIDER).toBe("brevo");
  });
});
