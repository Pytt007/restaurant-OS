import { createHash } from "node:crypto";
import {
  EmailProviderProductionBlockedError,
  EmailProviderUnavailableError,
  type EmailMessageStatusResult,
  type LocalEmailSendRequest,
  type LocalEmailSendResult,
  type NotificationEmailProviderPort,
  type SimulatedReconciliationStatus,
} from "./email-simulator";
import type { EmailMessage, EmailSendResult } from "./index";

export type BrevoFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface BrevoEmailProviderConfig {
  readonly apiKey: string;
  readonly apiBaseUrl: string;
  readonly senderEmail: string;
  readonly senderName?: string;
  readonly timeoutMs?: number;
  readonly allowInsecureHttp?: boolean;
  readonly fetchImpl?: BrevoFetchLike;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DELIVERED_EVENTS = new Set(["delivered", "opened", "unique_opened", "clicks", "click"]);
const FAILED_EVENTS = new Set([
  "hardbounces",
  "hard_bounce",
  "softbounces",
  "soft_bounce",
  "blocked",
  "invalid",
  "invalid_email",
  "error",
  "spam",
  "unsubscribed",
]);

function normalizeBrevoBaseUrl(rawUrl: string, allowInsecureHttp: boolean): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new EmailProviderProductionBlockedError(
      "BREVO_API_BASE_URL est invalide : une URL complète HTTPS est requise.",
    );
  }
  if (parsed.protocol !== "https:" && !(allowInsecureHttp && parsed.protocol === "http:")) {
    throw new EmailProviderProductionBlockedError(
      "BREVO_API_BASE_URL doit impérativement utiliser HTTPS en staging/production.",
    );
  }
  return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname}`.replace(/\/+$/, "");
}

function buildFallbackRef(idempotencyKey: string): string {
  const digest = createHash("sha256").update(idempotencyKey, "utf8").digest("hex").slice(0, 16);
  return `brevo-idem-${digest}`;
}

function extractBrevoMessageId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const candidate = (payload as { messageId?: unknown }).messageId;
  if (typeof candidate === "string" && candidate.trim().length > 0) {
    return candidate.trim();
  }
  return null;
}

function mapBrevoEventsToStatus(payload: unknown): {
  status: SimulatedReconciliationStatus;
  errorCode?: string;
} {
  if (!payload || typeof payload !== "object") {
    return { status: "uncertain", errorCode: "BREVO_EVENTS_EMPTY" };
  }
  const eventsRaw = (payload as { events?: unknown }).events;
  if (!Array.isArray(eventsRaw) || eventsRaw.length === 0) {
    return { status: "uncertain", errorCode: "BREVO_EVENTS_PENDING" };
  }

  let sawFailed = false;
  let lastFailedEvent = "BREVO_DELIVERY_FAILED";

  for (const item of eventsRaw) {
    if (!item || typeof item !== "object") continue;
    const rawEvent = String((item as { event?: unknown }).event ?? "")
      .trim()
      .toLowerCase();
    if (!rawEvent) continue;
    if (DELIVERED_EVENTS.has(rawEvent)) {
      return { status: "delivered" };
    }
    if (FAILED_EVENTS.has(rawEvent)) {
      sawFailed = true;
      lastFailedEvent = `BREVO_${rawEvent.toUpperCase()}`;
    }
  }

  if (sawFailed) {
    return { status: "failed_confirmed", errorCode: lastFailedEvent };
  }
  return { status: "uncertain", errorCode: "BREVO_DELIVERY_PENDING" };
}

/**
 * Adaptateur E-mail transactionnel Brevo v3 (Phase 2A — DEC-056, DEC-061, DEC-079).
 *
 * Garde-fous fail-closed :
 * - Aucune URL d'API live codée en dur : `BREVO_API_BASE_URL`, `BREVO_API_KEY` et `BREVO_SENDER_EMAIL`
 *   doivent être explicitement fournis par la configuration serveur sécurisée.
 * - Tout timeout réseau ou réponse ambiguë retourne `uncertain_timeout` pour imposer le
 *   rapprochement serveur `fetchMessageStatus` avant tout nouvel envoi (`DEC-056`).
 * - Les erreurs HTTP 429 / 5xx lèvent `EmailProviderUnavailableError` afin que l'outbox
 *   planifie un retry exponentiel sans impacter la réservation métier (`NOTIF-007`).
 */
export class BrevoEmailProvider implements NotificationEmailProviderPort {
  readonly providerName = "brevo" as const;
  readonly isSimulator = false as const;

  private readonly apiKey: string;
  private readonly apiBaseUrl: string;
  private readonly senderEmail: string;
  private readonly senderName: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: BrevoFetchLike;

  constructor(config: BrevoEmailProviderConfig) {
    const apiKey = config.apiKey?.trim() ?? "";
    const senderEmail = config.senderEmail?.trim() ?? "";
    if (!apiKey) {
      throw new EmailProviderProductionBlockedError(
        "BREVO_API_KEY est obligatoire lorsque EMAIL_PROVIDER=brevo.",
      );
    }
    if (!senderEmail || !senderEmail.includes("@")) {
      throw new EmailProviderProductionBlockedError(
        "BREVO_SENDER_EMAIL valide est obligatoire lorsque EMAIL_PROVIDER=brevo.",
      );
    }

    this.apiKey = apiKey;
    this.apiBaseUrl = normalizeBrevoBaseUrl(
      config.apiBaseUrl ?? "",
      Boolean(config.allowInsecureHttp),
    );
    this.senderEmail = senderEmail;
    this.senderName = config.senderName?.trim() || "Restaurant OS";
    this.timeoutMs =
      typeof config.timeoutMs === "number" && config.timeoutMs >= 500
        ? config.timeoutMs
        : DEFAULT_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init));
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
    const fallbackRef = buildFallbackRef(request.idempotencyKey);
    const idempotencyTag = `idem:${fallbackRef.slice(-12)}`;

    const payload: Record<string, unknown> = {
      sender: {
        email: this.senderEmail,
        name: this.senderName,
      },
      to: [{ email: request.to }],
      subject: request.subject,
      textContent: request.textBody,
      tags: ["restaurant-os", idempotencyTag],
      headers: {
        "X-Idempotency-Key": request.idempotencyKey,
      },
    };
    if (request.htmlBody) {
      payload.htmlContent = request.htmlBody;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBaseUrl}/smtp/email`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "api-key": this.apiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const errName = err instanceof Error ? err.name : "";
      if (errName === "TimeoutError" || errName === "AbortError") {
        return {
          status: "uncertain",
          deliveryOutcome: "uncertain_timeout",
          providerRef: fallbackRef,
          errorCode: "BREVO_TIMEOUT_UNCERTAIN",
        };
      }
      throw new EmailProviderUnavailableError(
        "Fournisseur e-mail Brevo temporairement injoignable (erreur réseau).",
      );
    }

    if (response.status === 429 || response.status >= 500) {
      throw new EmailProviderUnavailableError(
        `Fournisseur e-mail Brevo temporairement indisponible (HTTP ${response.status}).`,
      );
    }

    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }

    if (response.ok) {
      const messageId = extractBrevoMessageId(json);
      if (!messageId) {
        return {
          status: "uncertain",
          deliveryOutcome: "uncertain_timeout",
          providerRef: fallbackRef,
          errorCode: "BREVO_MISSING_MESSAGE_ID",
        };
      }
      return {
        status: "accepted",
        deliveryOutcome: "delivered",
        providerRef: messageId,
      };
    }

    const remoteCode =
      json && typeof json === "object" && typeof (json as { code?: unknown }).code === "string"
        ? (json as { code: string }).code.trim().toUpperCase()
        : `HTTP_${response.status}`;

    return {
      status: "failed",
      deliveryOutcome: "failed_confirmed",
      providerRef: fallbackRef,
      errorCode: `BREVO_${remoteCode}`,
    };
  }

  async fetchMessageStatus(providerRef: string): Promise<EmailMessageStatusResult> {
    const trimmedRef = providerRef.trim();
    if (!trimmedRef || trimmedRef.startsWith("brevo-idem-")) {
      return {
        providerRef: trimmedRef,
        status: "uncertain",
        errorCode: "BREVO_REF_UNRECONCILABLE",
      };
    }

    let response: Response;
    try {
      const query = new URLSearchParams({
        messageId: trimmedRef,
        limit: "10",
        sort: "desc",
      });
      response = await this.fetchImpl(
        `${this.apiBaseUrl}/smtp/statistics/events?${query.toString()}`,
        {
          method: "GET",
          headers: {
            accept: "application/json",
            "api-key": this.apiKey,
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      return {
        providerRef: trimmedRef,
        status: "provider_unavailable",
        errorCode: "EMAIL_PROVIDER_UNAVAILABLE",
      };
    }

    if (response.status === 429 || response.status >= 500) {
      return {
        providerRef: trimmedRef,
        status: "provider_unavailable",
        errorCode: "EMAIL_PROVIDER_UNAVAILABLE",
      };
    }

    if (!response.ok) {
      return {
        providerRef: trimmedRef,
        status: "uncertain",
        errorCode: `BREVO_RECONCILE_HTTP_${response.status}`,
      };
    }

    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      return {
        providerRef: trimmedRef,
        status: "uncertain",
        errorCode: "BREVO_RECONCILE_INVALID_JSON",
      };
    }

    const mapped = mapBrevoEventsToStatus(json);
    return {
      providerRef: trimmedRef,
      status: mapped.status,
      ...(mapped.errorCode ? { errorCode: mapped.errorCode } : {}),
    };
  }
}

/**
 * Construit un adaptateur Brevo à partir des variables d'environnement serveur.
 * Fail-closed : refuse toute activation en `local`/`test` ou si la configuration est incomplète.
 */
export function resolveBrevoEmailProviderFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options?: { fetchImpl?: BrevoFetchLike },
): BrevoEmailProvider {
  const appEnv = env.APP_ENV?.trim().toLowerCase() ?? "";
  if (appEnv !== "staging" && appEnv !== "production") {
    throw new EmailProviderProductionBlockedError(
      "L'adaptateur e-mail Brevo réel est uniquement autorisé en APP_ENV=staging ou production.",
    );
  }

  return new BrevoEmailProvider({
    apiKey: env.BREVO_API_KEY ?? "",
    apiBaseUrl: env.BREVO_API_BASE_URL ?? "",
    senderEmail: env.BREVO_SENDER_EMAIL ?? "",
    ...(env.BREVO_SENDER_NAME?.trim() ? { senderName: env.BREVO_SENDER_NAME.trim() } : {}),
    ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
