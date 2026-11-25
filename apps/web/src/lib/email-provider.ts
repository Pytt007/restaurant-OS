import "server-only";
import {
  EmailProviderProductionBlockedError,
  LocalEmailSimulator,
  assertLocalEmailSimulatorAllowed,
} from "@ros/providers";

const globalForEmailSim = globalThis as unknown as {
  __rosLocalEmailSimulator?: LocalEmailSimulator;
};

/**
 * Contrôle fail-closed d'autorisation du simulateur e-mail local (Lot 10 — DEC-071, DEC-079).
 * Autorise EXCLUSIVEMENT `APP_ENV=local` ou `APP_ENV=test` (fail-closed 503 sinon).
 * Aucun envoi réel Brevo, SMS ou WhatsApp n'est autorisé en Lot 10.
 */
export function isLocalEmailSimulatorAllowed(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  try {
    assertLocalEmailSimulatorAllowed(env);
    return true;
  } catch {
    return false;
  }
}

export function getLocalEmailSimulator(): LocalEmailSimulator {
  assertLocalEmailSimulatorAllowed(process.env);
  if (!globalForEmailSim.__rosLocalEmailSimulator) {
    globalForEmailSim.__rosLocalEmailSimulator = new LocalEmailSimulator(() => process.env);
  }
  return globalForEmailSim.__rosLocalEmailSimulator;
}

export { EmailProviderProductionBlockedError };
