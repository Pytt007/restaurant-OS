import "server-only";
import {
  JekoLocalSimulator,
  assertRealJekoBlocked,
  resolveJekoLiveGatewayFromEnv,
  type JekoGatewayPort,
} from "@ros/providers";

const ALLOWED_SIMULATOR_APP_ENVS = new Set(["local", "test"]);
const ALLOWED_SIMULATOR_MODES = new Set(["", "jeko_simulator"]);

const globalForJeko = globalThis as unknown as {
  __rosJekoSimulator?: JekoLocalSimulator;
};

/**
 * Contrôle fail-closed d'autorisation du simulateur local Jèko (Lot 8 — DEC-060).
 *
 * Politique stricte en liste blanche :
 * - Autorise EXCLUSIVEMENT `APP_ENV=local` ou `APP_ENV=test` (toute absence, valeur vide,
 *   `staging`, `production`, `development`, `preview` ou valeur inconnue est REFUSÉE).
 * - Autorise EXCLUSIVEMENT `PAYMENT_PROVIDER_MODE` absent/vide ou égal à `jeko_simulator`
 *   (toute autre valeur comme `jeko_live` ou invalide est REFUSÉE).
 */
export function assertJekoSimulatorAllowed(
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const appEnv = env.APP_ENV?.trim() ?? "";
  const mode = env.PAYMENT_PROVIDER_MODE?.trim() ?? "";

  if (!ALLOWED_SIMULATOR_APP_ENVS.has(appEnv) || !ALLOWED_SIMULATOR_MODES.has(mode)) {
    assertRealJekoBlocked();
  }
}

/**
 * Indique si l'adaptateur Jèko réel est explicitement activé sur cet environnement
 * (`staging` ou `production`, `REAL_PAYMENTS_ENABLED=true`, `PAYMENT_PROVIDER=jeko`,
 * `PAYMENT_PROVIDER_MODE=jeko_live`).
 */
export function isLiveJekoEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const appEnv = env.APP_ENV?.trim().toLowerCase() ?? "";
  return (
    (appEnv === "staging" || appEnv === "production") &&
    env.REAL_PAYMENTS_ENABLED?.trim().toLowerCase() === "true" &&
    env.PAYMENT_PROVIDER?.trim().toLowerCase() === "jeko" &&
    env.PAYMENT_PROVIDER_MODE?.trim().toLowerCase() === "jeko_live"
  );
}

/**
 * Résout le simulateur local Jèko (exclusivement `local`/`test`).
 * Conservé typé `JekoLocalSimulator` pour les tests d'intégration L08/L09/L13.
 */
export function getJekoPaymentGateway(): JekoLocalSimulator {
  assertJekoSimulatorAllowed(process.env);

  if (!globalForJeko.__rosJekoSimulator) {
    globalForJeko.__rosJekoSimulator = new JekoLocalSimulator({
      webhookSecret:
        process.env.JEKO_SIMULATOR_WEBHOOK_SECRET ?? "local-jeko-simulator-hmac-secret-dev-only",
      merchantId: process.env.JEKO_SIMULATOR_MERCHANT_ID ?? "jeko-sim-merchant-ci-local",
      appBaseUrl: process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
    });
  }
  return globalForJeko.__rosJekoSimulator;
}

/**
 * Résout le fournisseur de paiement Jèko actif :
 * - En `staging`/`production` avec `REAL_PAYMENTS_ENABLED=true` + secrets HTTPS complets : `JekoLiveGateway`.
 * - En `local`/`test` : `JekoLocalSimulator`.
 * - Dans tous les autres cas : fail-closed `JekoProductionBlockedError` (HTTP 503).
 */
export function getActiveJekoGateway(
  env: Readonly<Record<string, string | undefined>> = process.env,
): JekoGatewayPort {
  if (isLiveJekoEnabled(env)) {
    return resolveJekoLiveGatewayFromEnv(env);
  }
  assertJekoSimulatorAllowed(env);
  if (env === process.env) {
    return getJekoPaymentGateway();
  }
  return new JekoLocalSimulator({
    webhookSecret:
      env.JEKO_SIMULATOR_WEBHOOK_SECRET ?? "local-jeko-simulator-hmac-secret-dev-only",
    merchantId: env.JEKO_SIMULATOR_MERCHANT_ID ?? "jeko-sim-merchant-ci-local",
    appBaseUrl: env.APP_URL ?? env.BETTER_AUTH_URL ?? "http://localhost:3000",
  });
}
