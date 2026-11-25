import "server-only";
import { JekoLocalSimulator, assertRealJekoBlocked } from "@ros/providers";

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
 * Résout le fournisseur de paiement autorisé en Lot 8 :
 * - EXCLUSIVEMENT `JekoLocalSimulator` dans les environnements explicitement autorisés `local` et `test`.
 * - Échoue systématiquement en mode fail-closed (`JekoProductionBlockedError` -> HTTP 503) hors `local`/`test`,
 *   si `APP_ENV` est absent/invalide, ou si `PAYMENT_PROVIDER_MODE` vaut `jeko_live` ou une valeur non autorisée.
 * - Le protocole HMAC utilisé (`x-jeko-signature`) est exclusivement celui du simulateur local,
 *   et ne présume pas du format de signature réel Jèko à confirmer sur contrat marchand.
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
