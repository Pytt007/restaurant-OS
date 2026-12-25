import "server-only";
import {
  EmailProviderProductionBlockedError,
  LocalEmailSimulator,
  assertLocalEmailSimulatorAllowed,
  resolveBrevoEmailProviderFromEnv,
  type NotificationEmailProviderPort,
} from "@ros/providers";

const globalForEmailSim = globalThis as unknown as {
  __rosLocalEmailSimulator?: LocalEmailSimulator;
};

/**
 * Contrôle fail-closed d'autorisation du simulateur e-mail local (Lot 10 — DEC-071, DEC-079).
 * Autorise EXCLUSIVEMENT `APP_ENV=local` ou `APP_ENV=test` (fail-closed 503 sinon).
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

/**
 * Résout le fournisseur e-mail transactionnel actif :
 * - En `staging` / `production` avec `EMAIL_PROVIDER=brevo` + secrets valides : `BrevoEmailProvider`.
 * - En `local` / `test` : `LocalEmailSimulator` déterministe (zéro appel réseau externe).
 * - Dans tous les autres cas : fail-closed `EmailProviderProductionBlockedError` (HTTP 503).
 */
export function getActiveEmailProvider(
  env: Readonly<Record<string, string | undefined>> = process.env,
): NotificationEmailProviderPort {
  const provider = env.EMAIL_PROVIDER?.trim().toLowerCase() || "fake";
  const appEnv = env.APP_ENV?.trim().toLowerCase() ?? "";

  if (provider === "brevo") {
    return resolveBrevoEmailProviderFromEnv(env);
  }

  if (appEnv === "local" || appEnv === "test") {
    assertLocalEmailSimulatorAllowed(env);
    if (env === process.env) {
      return getLocalEmailSimulator();
    }
    return new LocalEmailSimulator(() => env);
  }

  throw new EmailProviderProductionBlockedError();
}

export function isEmailDeliveryAvailable(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  try {
    getActiveEmailProvider(env);
    return true;
  } catch {
    return false;
  }
}

export function resolveEmailChannelMetadata(
  env: Readonly<Record<string, string | undefined>> = process.env,
): {
  providerMode: "local_email_simulator" | "brevo" | "disabled";
  label: string;
} {
  const provider = env.EMAIL_PROVIDER?.trim().toLowerCase() || "fake";
  const appEnv = env.APP_ENV?.trim().toLowerCase() ?? "";

  if (provider === "brevo" && (appEnv === "staging" || appEnv === "production")) {
    if (isEmailDeliveryAvailable(env)) {
      return {
        providerMode: "brevo",
        label: "E-mail transactionnel Brevo (connecteur HTTPS authentifié actif)",
      };
    }
    return {
      providerMode: "disabled",
      label: "E-mail transactionnel Brevo inactif (configuration serveur incomplète)",
    };
  }

  if (isLocalEmailSimulatorAllowed(env)) {
    return {
      providerMode: "local_email_simulator",
      label: "E-mail transactionnel (simulateur local déterministe — aucun envoi réel Brevo)",
    };
  }

  return {
    providerMode: "disabled",
    label: "Envoi d'e-mails désactivé (mode staging/production sans fournisseur configuré)",
  };
}

export { EmailProviderProductionBlockedError };
