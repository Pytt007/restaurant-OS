import { createHash } from "node:crypto";
import type { EmailMessage, EmailProviderPort, EmailSendResult } from "./index";

/**
 * Adaptateur local déterministe de simulation E-mail (Lot 10 — DEC-056, DEC-071, DEC-079, NOTIF-004..007).
 *
 * GARDE-FOU CRITIQUE :
 * - AUCUN envoi réel Brevo, SMS ou WhatsApp.
 * - Strictement confiné à `APP_ENV=local` ou `APP_ENV=test` (fail-closed HTTP 503 sinon).
 * - Simule de manière déterministe : `delivered`, `failed_confirmed`, `uncertain_timeout`,
 *   `provider_unavailable`, ainsi que le rapprochement serveur `fetchMessageStatus`.
 */

export class EmailProviderProductionBlockedError extends Error {
  readonly code = "EMAIL_REAL_PROVIDER_BLOCKED";

  constructor(
    message = "L'envoi réel Brevo/SMS/WhatsApp est désactivé en Lot 10 : le simulateur local d'e-mail est strictement confiné aux environnements APP_ENV=local|test (fail-closed 503 sinon).",
  ) {
    super(message);
    this.name = "EmailProviderProductionBlockedError";
  }
}

export class EmailProviderUnavailableError extends Error {
  readonly code = "EMAIL_PROVIDER_UNAVAILABLE";

  constructor(message = "Fournisseur e-mail temporairement indisponible (simulation NOTIF-007).") {
    super(message);
    this.name = "EmailProviderUnavailableError";
  }
}

export type SimulatedEmailOutcome =
  | "delivered"
  | "failed_confirmed"
  | "uncertain_timeout"
  | "provider_unavailable";

export type SimulatedReconciliationStatus =
  | "delivered"
  | "failed_confirmed"
  | "uncertain"
  | "provider_unavailable";

export interface LocalEmailSendRequest extends EmailMessage {
  /** Surcharge déterministe explicite (tests & simulateur local uniquement). */
  simulateOutcome?: SimulatedEmailOutcome | undefined;
}

export interface LocalEmailSendResult extends EmailSendResult {
  deliveryOutcome: "delivered" | "failed_confirmed" | "uncertain_timeout";
  providerRef: string;
}

export interface EmailMessageStatusResult {
  providerRef: string;
  status: SimulatedReconciliationStatus;
  errorCode?: string;
}

export interface NotificationEmailProviderPort extends EmailProviderPort {
  readonly providerName: "local_email_simulator" | "brevo";
  readonly isSimulator: boolean;
  sendNotification(request: LocalEmailSendRequest): Promise<LocalEmailSendResult>;
  fetchMessageStatus(
    providerRef: string,
    overrideStatus?: SimulatedReconciliationStatus,
  ): Promise<EmailMessageStatusResult>;
}

export interface LocalEmailProviderPort extends NotificationEmailProviderPort {
  readonly providerName: "local_email_simulator";
  readonly isSimulator: true;
}

interface StoredSimulatedMessage {
  providerRef: string;
  idempotencyKey: string;
  to: string;
  subject: string;
  initialOutcome: "delivered" | "failed_confirmed" | "uncertain_timeout";
  reconciledStatus: SimulatedReconciliationStatus;
  sentAtIso: string;
}

const ALLOWED_SIMULATOR_APP_ENVS = new Set(["local", "test"]);
const ALLOWED_EMAIL_PROVIDER_MODES = new Set(["", "local_email_simulator"]);

/**
 * Contrôle fail-closed strict : autorise EXCLUSIVEMENT `APP_ENV=local|test` et
 * `EMAIL_PROVIDER_MODE` vide ou `local_email_simulator`.
 */
export function assertLocalEmailSimulatorAllowed(
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const appEnv = env.APP_ENV?.trim() ?? "";
  const mode = env.EMAIL_PROVIDER_MODE?.trim() ?? "";
  if (!ALLOWED_SIMULATOR_APP_ENVS.has(appEnv) || !ALLOWED_EMAIL_PROVIDER_MODES.has(mode)) {
    throw new EmailProviderProductionBlockedError();
  }
}

export function assertRealEmailProviderBlocked(): never {
  throw new EmailProviderProductionBlockedError();
}

export class LocalEmailSimulator implements LocalEmailProviderPort {
  readonly providerName = "local_email_simulator" as const;
  readonly isSimulator = true as const;

  private readonly messages = new Map<string, StoredSimulatedMessage>();
  private readonly outcomeRules = new Map<string, SimulatedEmailOutcome>();
  private readonly reconciliationRules = new Map<string, SimulatedReconciliationStatus>();
  private defaultOutcome: SimulatedEmailOutcome = "delivered";
  private unavailable = false;

  constructor(private readonly envProvider: () => Readonly<Record<string, string | undefined>> = () => process.env) {}

  private assertAllowed(): void {
    assertLocalEmailSimulatorAllowed(this.envProvider());
  }

  private buildProviderRef(idempotencyKey: string): string {
    const digest = createHash("sha256").update(idempotencyKey, "utf8").digest("hex").slice(0, 16);
    return `sim-email-${digest}`;
  }

  private resolveOutcome(request: LocalEmailSendRequest): SimulatedEmailOutcome {
    if (request.simulateOutcome) return request.simulateOutcome;
    if (this.unavailable) return "provider_unavailable";
    const byKey = this.outcomeRules.get(request.idempotencyKey);
    if (byKey) return byKey;
    const byRecipient = this.outcomeRules.get(request.to.toLowerCase());
    if (byRecipient) return byRecipient;
    return this.defaultOutcome;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const res = await this.sendNotification(message);
    return {
      status: res.status,
      providerRef: res.providerRef,
      ...(res.errorCode ? { errorCode: res.errorCode } : {}),
    };
  }

  async sendNotification(request: LocalEmailSendRequest): Promise<LocalEmailSendResult> {
    this.assertAllowed();

    const outcome = this.resolveOutcome(request);
    if (outcome === "provider_unavailable") {
      throw new EmailProviderUnavailableError();
    }

    const providerRef = this.buildProviderRef(request.idempotencyKey);

    if (outcome === "delivered") {
      this.messages.set(providerRef, {
        providerRef,
        idempotencyKey: request.idempotencyKey,
        to: request.to,
        subject: request.subject,
        initialOutcome: "delivered",
        reconciledStatus: "delivered",
        sentAtIso: new Date().toISOString(),
      });
      return {
        status: "accepted",
        deliveryOutcome: "delivered",
        providerRef,
      };
    }

    if (outcome === "failed_confirmed") {
      this.messages.set(providerRef, {
        providerRef,
        idempotencyKey: request.idempotencyKey,
        to: request.to,
        subject: request.subject,
        initialOutcome: "failed_confirmed",
        reconciledStatus: "failed_confirmed",
        sentAtIso: new Date().toISOString(),
      });
      return {
        status: "failed",
        deliveryOutcome: "failed_confirmed",
        providerRef,
        errorCode: "SIM_DELIVERY_REJECTED",
      };
    }

    // uncertain_timeout (NOTIF-005 / DEC-056)
    const configuredReconcile = this.reconciliationRules.get(providerRef) ?? "uncertain";
    this.messages.set(providerRef, {
      providerRef,
      idempotencyKey: request.idempotencyKey,
      to: request.to,
      subject: request.subject,
      initialOutcome: "uncertain_timeout",
      reconciledStatus: configuredReconcile,
      sentAtIso: new Date().toISOString(),
    });
    return {
      status: "uncertain",
      deliveryOutcome: "uncertain_timeout",
      providerRef,
      errorCode: "SIM_PROVIDER_TIMEOUT_UNCERTAIN",
    };
  }

  /**
   * Rapprochement serveur auprès du simulateur avant tout nouvel envoi (DEC-056, NOTIF-005).
   */
  async fetchMessageStatus(
    providerRef: string,
    overrideStatus?: SimulatedReconciliationStatus,
  ): Promise<EmailMessageStatusResult> {
    this.assertAllowed();

    if (overrideStatus) {
      const existing = this.messages.get(providerRef);
      if (existing) {
        existing.reconciledStatus = overrideStatus;
      }
      return {
        providerRef,
        status: overrideStatus,
        ...(overrideStatus === "failed_confirmed"
          ? { errorCode: "SIM_RECONCILED_FAILED" }
          : overrideStatus === "uncertain"
            ? { errorCode: "SIM_RECONCILED_STILL_UNCERTAIN" }
            : overrideStatus === "provider_unavailable"
              ? { errorCode: "EMAIL_PROVIDER_UNAVAILABLE" }
              : {}),
      };
    }

    if (this.unavailable) {
      return {
        providerRef,
        status: "provider_unavailable",
        errorCode: "EMAIL_PROVIDER_UNAVAILABLE",
      };
    }

    const forced = this.reconciliationRules.get(providerRef);
    if (forced) {
      return {
        providerRef,
        status: forced,
        ...(forced === "failed_confirmed"
          ? { errorCode: "SIM_RECONCILED_FAILED" }
          : forced === "uncertain"
            ? { errorCode: "SIM_RECONCILED_STILL_UNCERTAIN" }
            : {}),
      };
    }

    const found = this.messages.get(providerRef);
    if (!found) {
      return {
        providerRef,
        status: "uncertain",
        errorCode: "SIM_PROVIDER_REF_UNKNOWN",
      };
    }

    return {
      providerRef,
      status: found.reconciledStatus,
      ...(found.reconciledStatus === "failed_confirmed"
        ? { errorCode: "SIM_RECONCILED_FAILED" }
        : found.reconciledStatus === "uncertain"
          ? { errorCode: "SIM_RECONCILED_STILL_UNCERTAIN" }
          : {}),
    };
  }

  /** Utilitaires déterministes de tests unitaires & intégration. */
  setDefaultOutcome(outcome: SimulatedEmailOutcome): void {
    this.defaultOutcome = outcome;
  }

  setOutcomeRule(keyOrEmail: string, outcome: SimulatedEmailOutcome): void {
    this.outcomeRules.set(keyOrEmail, outcome);
  }

  setReconciliationOutcome(providerRef: string, status: SimulatedReconciliationStatus): void {
    this.reconciliationRules.set(providerRef, status);
    const existing = this.messages.get(providerRef);
    if (existing) {
      existing.reconciledStatus = status;
    }
  }

  setProviderUnavailable(isUnavailable: boolean): void {
    this.unavailable = isUnavailable;
  }

  getRecordedMessages(): StoredSimulatedMessage[] {
    return Array.from(this.messages.values());
  }

  reset(): void {
    this.messages.clear();
    this.outcomeRules.clear();
    this.reconciliationRules.clear();
    this.defaultOutcome = "delivered";
    this.unavailable = false;
  }
}
