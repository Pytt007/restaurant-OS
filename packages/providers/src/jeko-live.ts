import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  PaymentInitRequest,
  PaymentInitResponse,
  PaymentVerificationResult,
} from "./index";
import { JekoProductionBlockedError, type JekoGatewayPort } from "./jeko";

export type JekoFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type JekoPaymentMethod = "wave" | "orange" | "mtn" | "moov" | "djamo";

export interface JekoLiveGatewayConfig {
  readonly apiKey: string;
  readonly apiKeyId: string;
  readonly apiBaseUrl: string;
  readonly storeId: string;
  readonly webhookSecret: string;
  readonly appBaseUrl: string;
  readonly defaultPaymentMethod?: JekoPaymentMethod;
  /**
   * Facteur d'échelle `amountCents` XOF confirmé contractuellement (ex. 100 : 500 XOF -> 50000).
   */
  readonly amountMultiplier?: number;
  readonly timeoutMs?: number;
  readonly allowInsecureHttp?: boolean;
  readonly fetchImpl?: JekoFetchLike;
}

export interface NormalizedLiveJekoWebhook {
  readonly eventId: string;
  readonly eventType: "payment.succeeded" | "payment.failed" | "payment.expired" | "payment.pending";
  readonly lookupRef: string;
  readonly orderReference: string;
  readonly merchantId: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly occurredAt?: string;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_AMOUNT_MULTIPLIER = 100;
const ALLOWED_METHODS = new Set<JekoPaymentMethod>(["wave", "orange", "mtn", "moov", "djamo"]);

function normalizeHttpsUrl(rawUrl: string, label: string, allowInsecureHttp: boolean): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new JekoProductionBlockedError(`${label} est invalide : URL HTTPS requise.`);
  }
  if (parsed.protocol !== "https:" && !(allowInsecureHttp && parsed.protocol === "http:")) {
    throw new JekoProductionBlockedError(`${label} doit impérativement utiliser HTTPS.`);
  }
  return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname}`.replace(/\/+$/, "");
}

function mapJekoStatusToVerificationStatus(rawStatus: unknown): PaymentVerificationResult["status"] {
  const normalized = String(rawStatus ?? "")
    .trim()
    .toLowerCase();
  if (normalized === "success" || normalized === "completed" || normalized === "paid") {
    return "verified_paid";
  }
  if (
    normalized === "failed" ||
    normalized === "error" ||
    normalized === "cancelled" ||
    normalized === "canceled" ||
    normalized === "rejected"
  ) {
    return "failed";
  }
  if (normalized === "expired") {
    return "expired";
  }
  if (
    normalized === "pending" ||
    normalized === "processing" ||
    normalized === "created" ||
    normalized === "escrow_held"
  ) {
    return "pending";
  }
  return "uncertain";
}

function extractAmountFromJekoObject(obj: Record<string, unknown>, multiplier: number): number {
  const tx = obj.transaction;
  const txAmountObj =
    tx && typeof tx === "object" ? (tx as { amount?: unknown }).amount : undefined;
  const directAmountObj = obj.amount;

  const rawCandidates: unknown[] = [
    txAmountObj && typeof txAmountObj === "object"
      ? (txAmountObj as { amount?: unknown }).amount
      : txAmountObj,
    directAmountObj && typeof directAmountObj === "object"
      ? (directAmountObj as { amount?: unknown }).amount
      : directAmountObj,
    obj.amountCents,
  ];

  for (const candidate of rawCandidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) {
      return multiplier > 1 ? Math.round(candidate / multiplier) : Math.round(candidate);
    }
  }
  return 0;
}

function extractCurrencyFromJekoObject(obj: Record<string, unknown>): string {
  const tx = obj.transaction;
  const txAmountObj =
    tx && typeof tx === "object" ? (tx as { amount?: unknown }).amount : undefined;
  const directAmountObj = obj.amount;

  const rawCandidates: unknown[] = [
    txAmountObj && typeof txAmountObj === "object"
      ? (txAmountObj as { currency?: unknown }).currency
      : undefined,
    directAmountObj && typeof directAmountObj === "object"
      ? (directAmountObj as { currency?: unknown }).currency
      : undefined,
    obj.currency,
  ];

  for (const candidate of rawCandidates) {
    if (typeof candidate === "string" && candidate.trim().length >= 3) {
      return candidate.trim().toUpperCase();
    }
  }
  return "XOF";
}

/**
 * Adaptateur officiel Jèko Partner API (DEC-060, PAY-001..PAY-005).
 *
 * Garde-fous fail-closed :
 * - Aucune URL d'API live codée en dur : `JEKO_API_BASE_URL`, `JEKO_API_KEY`, `JEKO_API_KEY_ID`,
 *   `JEKO_STORE_ID` et `JEKO_WEBHOOK_SECRET` doivent être injectés côté serveur.
 * - Signature webhook `Jeko-Signature` vérifiée en HMAC-SHA256 hex temps constant sur le corps brut.
 * - Réconciliation serveur obligatoire `GET /partner_api/payment_requests/{id}` avant toute activation.
 */
export class JekoLiveGateway implements JekoGatewayPort {
  readonly providerId = "jeko" as const;
  readonly isSimulator = false as const;
  readonly merchantId: string;
  readonly amountMultiplier: number;

  private readonly apiKey: string;
  private readonly apiKeyId: string;
  private readonly apiBaseUrl: string;
  private readonly storeId: string;
  private readonly webhookSecret: string;
  private readonly appBaseUrl: string;
  private readonly defaultPaymentMethod: JekoPaymentMethod;
  private readonly timeoutMs: number;
  private readonly fetchImpl: JekoFetchLike;

  constructor(config: JekoLiveGatewayConfig) {
    const apiKey = config.apiKey?.trim() ?? "";
    const apiKeyId = config.apiKeyId?.trim() ?? "";
    const storeId = config.storeId?.trim() ?? "";
    const webhookSecret = config.webhookSecret?.trim() ?? "";

    if (!apiKey || !apiKeyId || !storeId || !webhookSecret) {
      throw new JekoProductionBlockedError(
        "Configuration Jèko live incomplète : JEKO_API_KEY, JEKO_API_KEY_ID, JEKO_STORE_ID et JEKO_WEBHOOK_SECRET sont obligatoires.",
      );
    }

    const allowInsecureHttp = Boolean(config.allowInsecureHttp);
    this.apiBaseUrl = normalizeHttpsUrl(config.apiBaseUrl ?? "", "JEKO_API_BASE_URL", allowInsecureHttp);
    this.appBaseUrl = normalizeHttpsUrl(config.appBaseUrl ?? "", "APP_URL", allowInsecureHttp);
    this.apiKey = apiKey;
    this.apiKeyId = apiKeyId;
    this.storeId = storeId;
    this.merchantId = storeId;
    this.webhookSecret = webhookSecret;

    const method = (config.defaultPaymentMethod ?? "wave") as JekoPaymentMethod;
    this.defaultPaymentMethod = ALLOWED_METHODS.has(method) ? method : "wave";

    const mult = config.amountMultiplier ?? DEFAULT_AMOUNT_MULTIPLIER;
    if (!Number.isInteger(mult) || (mult !== 1 && mult !== 100)) {
      throw new JekoProductionBlockedError(
        "JEKO_AMOUNT_MULTIPLIER invalide (seuls 1 ou 100 sont autorisés après confirmation contractuelle XOF).",
      );
    }
    this.amountMultiplier = mult;
    this.timeoutMs =
      typeof config.timeoutMs === "number" && config.timeoutMs >= 500
        ? config.timeoutMs
        : DEFAULT_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  async initiateCheckout(req: PaymentInitRequest): Promise<PaymentInitResponse> {
    const reference = (req.orderReference?.trim() || req.orderId).slice(0, 64);
    const amountCents = Math.round(req.amountMinor * this.amountMultiplier);

    const chosenMethod =
      req.paymentMethod && ALLOWED_METHODS.has(req.paymentMethod)
        ? req.paymentMethod
        : this.defaultPaymentMethod;
    const successUrl =
      req.successUrl?.trim() ||
      `${this.appBaseUrl}/app/abonnement?checkout=return&orderId=${encodeURIComponent(req.orderId)}`;
    const errorUrl =
      req.errorUrl?.trim() ||
      `${this.appBaseUrl}/app/abonnement?checkout=error&orderId=${encodeURIComponent(req.orderId)}`;

    const body = {
      storeId: this.storeId,
      amountCents,
      currency: req.currency,
      reference,
      paymentDetails: {
        type: "redirect",
        data: {
          paymentMethod: chosenMethod,
          successUrl,
          errorUrl,
        },
      },
    };

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiBaseUrl}/partner_api/payment_requests`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "X-API-KEY": this.apiKey,
          "X-API-KEY-ID": this.apiKeyId,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new JekoProductionBlockedError(
        "Fournisseur de paiement Jèko temporairement injoignable lors de l'initialisation.",
      );
    }

    if (!response.ok) {
      throw new JekoProductionBlockedError(
        `Échec d'initialisation du paiement Jèko (HTTP ${response.status}).`,
      );
    }

    let json: Record<string, unknown> | null = null;
    try {
      json = (await response.json()) as Record<string, unknown>;
    } catch {
      json = null;
    }

    const providerRef = typeof json?.id === "string" ? json.id.trim() : "";
    const checkoutUrl = typeof json?.redirectUrl === "string" ? json.redirectUrl.trim() : "";
    if (!providerRef || !checkoutUrl) {
      throw new JekoProductionBlockedError(
        "Réponse Jèko incomplète (id ou redirectUrl manquant lors de l'initialisation).",
      );
    }

    return {
      providerRef,
      status: "pending",
      checkoutUrl,
    };
  }

  signRawBody(rawBody: string): string {
    return createHmac("sha256", this.webhookSecret).update(rawBody, "utf8").digest("hex");
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
    const cleaned = signatureHeader.trim().replace(/^sha256=/i, "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(cleaned)) {
      return false;
    }
    const expected = Buffer.from(this.signRawBody(rawBody), "utf8");
    const provided = Buffer.from(cleaned, "utf8");
    if (expected.length !== provided.length) return false;
    return timingSafeEqual(expected, provided);
  }

  async fetchTransactionStatus(providerRef: string): Promise<PaymentVerificationResult> {
    const safeRef = providerRef.trim();
    if (!safeRef) {
      return {
        providerRef: safeRef,
        status: "uncertain",
        verifiedAmountMinor: 0,
        currency: "XOF",
      };
    }

    let response: Response;
    try {
      response = await this.fetchImpl(
        `${this.apiBaseUrl}/partner_api/payment_requests/${encodeURIComponent(safeRef)}`,
        {
          method: "GET",
          headers: {
            accept: "application/json",
            "X-API-KEY": this.apiKey,
            "X-API-KEY-ID": this.apiKeyId,
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      return {
        providerRef: safeRef,
        status: "uncertain",
        verifiedAmountMinor: 0,
        currency: "XOF",
      };
    }

    if (!response.ok) {
      return {
        providerRef: safeRef,
        status: "uncertain",
        verifiedAmountMinor: 0,
        currency: "XOF",
      };
    }

    let json: Record<string, unknown> | null = null;
    try {
      json = (await response.json()) as Record<string, unknown>;
    } catch {
      return {
        providerRef: safeRef,
        status: "uncertain",
        verifiedAmountMinor: 0,
        currency: "XOF",
      };
    }

    if (!json || typeof json !== "object") {
      return {
        providerRef: safeRef,
        status: "uncertain",
        verifiedAmountMinor: 0,
        currency: "XOF",
      };
    }

    const status = mapJekoStatusToVerificationStatus(json.status);
    const verifiedAmountMinor = extractAmountFromJekoObject(json, this.amountMultiplier);
    const rawCurrency = extractCurrencyFromJekoObject(json);

    return {
      providerRef: safeRef,
      status,
      verifiedAmountMinor,
      currency: rawCurrency === "XOF" ? "XOF" : (rawCurrency as "XOF"),
    };
  }
}

/**
 * Normalise une notification webhook officielle Jèko (`Jeko-Event` + corps transaction JSON)
 * vers le contrat interne unifié du moteur de facturation.
 */
export function parseLiveJekoWebhookPayload(
  rawJson: unknown,
  eventHeader: string | null | undefined,
  options: { merchantId: string; amountMultiplier: number },
): NormalizedLiveJekoWebhook | null {
  if (!rawJson || typeof rawJson !== "object") return null;
  const obj = rawJson as Record<string, unknown>;

  const txId = typeof obj.id === "string" ? obj.id.trim() : "";
  const reference = typeof obj.reference === "string" ? obj.reference.trim() : "";
  const paymentRequestId =
    typeof obj.paymentRequestId === "string" ? obj.paymentRequestId.trim() : "";
  const lookupRef = paymentRequestId || reference;

  if (!txId || !reference || lookupRef.length < 4) {
    return null;
  }

  const normalizedHeader = (eventHeader ?? "").trim().toUpperCase();
  const mappedStatus = mapJekoStatusToVerificationStatus(obj.status);

  let eventType: NormalizedLiveJekoWebhook["eventType"];
  if (normalizedHeader === "TRANSACTION_COMPLETED" && mappedStatus === "verified_paid") {
    eventType = "payment.succeeded";
  } else if (mappedStatus === "verified_paid") {
    eventType = "payment.succeeded";
  } else if (mappedStatus === "failed") {
    eventType = "payment.failed";
  } else if (mappedStatus === "expired") {
    eventType = "payment.expired";
  } else {
    eventType = "payment.pending";
  }

  const amountMinor = extractAmountFromJekoObject(obj, options.amountMultiplier);
  const currency = extractCurrencyFromJekoObject(obj);
  const occurredAt =
    typeof obj.executedAt === "string"
      ? obj.executedAt
      : typeof obj.createdAt === "string"
        ? obj.createdAt
        : undefined;

  return {
    eventId: `jeko:${normalizedHeader || "EVENT"}:${txId}`,
    eventType,
    lookupRef,
    orderReference: reference,
    merchantId: options.merchantId,
    amountMinor,
    currency,
    ...(occurredAt ? { occurredAt } : {}),
  };
}

/**
 * Construit un adaptateur Jèko live strictement confiné à `staging` / `production`
 * lorsque `REAL_PAYMENTS_ENABLED=true`, `PAYMENT_PROVIDER=jeko` et `PAYMENT_PROVIDER_MODE=jeko_live`.
 */
export function resolveJekoLiveGatewayFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options?: { fetchImpl?: JekoFetchLike },
): JekoLiveGateway {
  const appEnv = env.APP_ENV?.trim().toLowerCase() ?? "";
  if (appEnv !== "staging" && appEnv !== "production") {
    throw new JekoProductionBlockedError(
      "L'adaptateur Jèko réel est strictement interdit en environnement local/test.",
    );
  }
  if (env.REAL_PAYMENTS_ENABLED?.trim().toLowerCase() !== "true") {
    throw new JekoProductionBlockedError(
      "REAL_PAYMENTS_ENABLED doit valoir 'true' pour activer l'adaptateur Jèko réel.",
    );
  }
  if (
    env.PAYMENT_PROVIDER?.trim().toLowerCase() !== "jeko" ||
    env.PAYMENT_PROVIDER_MODE?.trim().toLowerCase() !== "jeko_live"
  ) {
    throw new JekoProductionBlockedError(
      "PAYMENT_PROVIDER=jeko et PAYMENT_PROVIDER_MODE=jeko_live sont requis.",
    );
  }

  const parsedMultiplier = env.JEKO_AMOUNT_MULTIPLIER?.trim()
    ? Number.parseInt(env.JEKO_AMOUNT_MULTIPLIER.trim(), 10)
    : DEFAULT_AMOUNT_MULTIPLIER;

  const rawMethod = (env.JEKO_DEFAULT_PAYMENT_METHOD?.trim().toLowerCase() ||
    "wave") as JekoPaymentMethod;

  return new JekoLiveGateway({
    apiKey: env.JEKO_API_KEY ?? "",
    apiKeyId: env.JEKO_API_KEY_ID ?? "",
    apiBaseUrl: env.JEKO_API_BASE_URL ?? "",
    storeId: env.JEKO_STORE_ID ?? "",
    webhookSecret: env.JEKO_WEBHOOK_SECRET ?? "",
    appBaseUrl: env.APP_URL ?? env.BETTER_AUTH_URL ?? "",
    defaultPaymentMethod: rawMethod,
    amountMultiplier: parsedMultiplier,
    ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
