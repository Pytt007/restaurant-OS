import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getValidatedServerEnv } from "../../src/lib/server-env";

describe("getValidatedServerEnv — validation stricte au démarrage serveur", () => {
  it("accepte un environnement local ou test avec valeurs synthétiques par défaut", () => {
    const localEnv = getValidatedServerEnv({ APP_ENV: "local" });
    expect(localEnv.APP_ENV).toBe("local");
    expect(localEnv.PRICING_PUBLIC_ENABLED).toBe(false);
    expect(localEnv.REAL_PAYMENTS_ENABLED).toBe(false);

    const testEnv = getValidatedServerEnv({ APP_ENV: "test" });
    expect(testEnv.APP_ENV).toBe("test");
  });

  it("valide un environnement staging conforme sans paiements réels", () => {
    const stagingEnv = getValidatedServerEnv({
      APP_ENV: "staging",
      NODE_ENV: "production",
      APP_URL: "https://staging.restaurant-os.example",
      BETTER_AUTH_URL: "https://staging.restaurant-os.example",
      DATABASE_URL_APP: "postgresql://ros_app:strong_staging_pw@db.staging.internal:5432/ros",
      BETTER_AUTH_SECRET: "staging-secret-at-least-32-chars-very-strong",
      OBJECT_STORAGE_PROVIDER: "r2",
    });
    expect(stagingEnv.APP_ENV).toBe("staging");
    expect(stagingEnv.OBJECT_STORAGE_PROVIDER).toBe("r2");
    expect(stagingEnv.REAL_PAYMENTS_ENABLED).toBe(false);
  });

  it("échoue en fail-closed si staging manque DATABASE_URL_APP ou BETTER_AUTH_SECRET", () => {
    expect(() =>
      getValidatedServerEnv({
        APP_ENV: "staging",
      }),
    ).toThrow();
  });

  it("rejette le simulateur Jèko en production", () => {
    expect(() =>
      getValidatedServerEnv({
        APP_ENV: "production",
        DATABASE_URL_APP: "postgresql://ros_app:strong_prod_pw@db.prod.internal:5432/ros",
        BETTER_AUTH_SECRET: "prod-secret-at-least-32-chars-very-strong",
        PAYMENT_PROVIDER_MODE: "jeko_simulator",
      }),
    ).toThrow(/simulateur Jèko est strictement interdit/i);
  });
});
