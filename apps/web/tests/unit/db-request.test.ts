import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { resolveAppDatabaseUrlAsync } from "../../src/lib/db-request";

describe("resolveAppDatabaseUrlAsync — support Cloudflare Hyperdrive & fail-closed", () => {
  it("priorise la chaîne Hyperdrive en staging/production tout en conservant la validation Zod stricte", async () => {
    const url = await resolveAppDatabaseUrlAsync({
      env: {
        APP_ENV: "staging",
        NODE_ENV: "production",
        APP_URL: "https://staging.restaurant-os.example",
        BETTER_AUTH_URL: "https://staging.restaurant-os.example",
        BETTER_AUTH_SECRET: "staging-secret-at-least-32-chars-very-strong",
        DATABASE_URL_APP: "postgresql://ros_app:fallback_pw@direct.neon.example/ros",
      },
      hyperdrive: {
        connectionString: "postgresql://ros_app:pooled_pw@hyperdrive.internal:5432/ros",
      },
    });

    expect(url).toBe("postgresql://ros_app:pooled_pw@hyperdrive.internal:5432/ros");
  });

  it("rejette en fail-closed un mot de passe local_app_dev_only même via Hyperdrive en production", async () => {
    await expect(
      resolveAppDatabaseUrlAsync({
        env: {
          APP_ENV: "production",
          NODE_ENV: "production",
          APP_URL: "https://restaurant-os.example",
          BETTER_AUTH_URL: "https://restaurant-os.example",
          BETTER_AUTH_SECRET: "prod-secret-at-least-32-chars-very-strong-ok",
        },
        hyperdrive: {
          connectionString: "postgresql://ros_app:local_app_dev_only@hyperdrive.internal:5432/ros",
        },
      }),
    ).rejects.toThrow(/mot de passe PostgreSQL local est interdit/i);
  });

  it("bascule sur DATABASE_URL_APP si aucun binding Hyperdrive n'est présent", async () => {
    const url = await resolveAppDatabaseUrlAsync({
      env: {
        APP_ENV: "staging",
        NODE_ENV: "production",
        APP_URL: "https://staging.restaurant-os.example",
        BETTER_AUTH_URL: "https://staging.restaurant-os.example",
        BETTER_AUTH_SECRET: "staging-secret-at-least-32-chars-very-strong",
        DATABASE_URL_APP: "postgresql://ros_app:direct_pw@db.staging.example:5432/ros",
      },
    });

    expect(url).toBe("postgresql://ros_app:direct_pw@db.staging.example:5432/ros");
  });

  it("échoue en fail-closed hors local/test si Hyperdrive et DATABASE_URL_APP sont tous deux absents", async () => {
    await expect(
      resolveAppDatabaseUrlAsync({
        env: {
          APP_ENV: "production",
          NODE_ENV: "production",
          BETTER_AUTH_SECRET: "prod-secret-at-least-32-chars-very-strong-ok",
        },
      }),
    ).rejects.toThrow();
  });
});
