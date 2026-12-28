import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export type WhatsAppFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class WhatsAppProviderBlockedError extends Error {
  readonly code = "WHATSAPP_PROVIDER_BLOCKED";

  constructor(message = "Configuration Meta Cloud API incomplète ou non autorisée.") {
    super(message);
    this.name = "WhatsAppProviderBlockedError";
  }
}

export interface WhatsAppSendTextRequest {
  readonly toPhoneE164: string;
  readonly bodyText: string;
  readonly idempotencyKey?: string;
}

export interface WhatsAppSendResult {
  readonly status: "sent" | "simulated" | "failed";
  readonly providerMessageId: string | null;
  readonly errorCode?: string;
}

export interface WhatsAppProviderPort {
  readonly isSimulator: boolean;
  sendText(req: WhatsAppSendTextRequest): Promise<WhatsAppSendResult>;
  verifyWebhookSignature(rawBody: string, signatureHeader: string | null): boolean;
}

export interface WhatsAppCloudConfig {
  readonly apiBaseUrl: string;
  readonly phoneNumberId: string;
  readonly accessToken: string;
  readonly appSecret?: string;
  readonly timeoutMs?: number;
  readonly allowInsecureHttp?: boolean;
  readonly fetchImpl?: WhatsAppFetchLike;
}

export interface InboundWhatsAppWebhookMessage {
  readonly providerMessageId: string;
  readonly fromPhoneE164: string;
  readonly profileName: string | null;
  readonly bodyText: string;
  readonly timestampUtc: string;
}

function normalizeHttpsBaseUrl(rawUrl: string, allowInsecureHttp: boolean): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WhatsAppProviderBlockedError(
      "WHATSAPP_API_BASE_URL est invalide : URL HTTPS complète requise.",
    );
  }
  if (parsed.protocol !== "https:" && !(allowInsecureHttp && parsed.protocol === "http:")) {
    throw new WhatsAppProviderBlockedError(
      "WHATSAPP_API_BASE_URL doit impérativement utiliser HTTPS.",
    );
  }
  return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname}`.replace(/\/+$/, "");
}

function normalizeRecipientDigits(phoneE164: string): string {
  return phoneE164.trim().replace(/[^\d]/g, "");
}

/**
 * Adaptateur officiel Meta Cloud API (Vague 3 — DEC-071 opt-in).
 * - Zéro URL d'API live codée en dur (conforme L14 `zeroLiveProviderUrls`) : `apiBaseUrl`
 *   est injectée par variable d'environnement serveur `WHATSAPP_API_BASE_URL`.
 * - Vérification HMAC-SHA256 temps constant de `X-Hub-Signature-256` sur le corps brut.
 */
export class WhatsAppCloudProvider implements WhatsAppProviderPort {
  readonly isSimulator = false as const;

  private readonly apiBaseUrl: string;
  private readonly phoneNumberId: string;
  private readonly accessToken: string;
  private readonly appSecret: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: WhatsAppFetchLike;

  constructor(config: WhatsAppCloudConfig) {
    const phoneId = config.phoneNumberId?.trim() ?? "";
    const token = config.accessToken?.trim() ?? "";
    if (!phoneId || !token) {
      throw new WhatsAppProviderBlockedError(
        "Phone Number ID et Access Token Meta sont requis pour l'envoi Cloud API.",
      );
    }
    this.apiBaseUrl = normalizeHttpsBaseUrl(
      config.apiBaseUrl ?? "",
      Boolean(config.allowInsecureHttp),
    );
    this.phoneNumberId = phoneId;
    this.accessToken = token;
    this.appSecret = config.appSecret?.trim() ?? "";
    this.timeoutMs =
      typeof config.timeoutMs === "number" && config.timeoutMs >= 500
        ? config.timeoutMs
        : 10_000;
    this.fetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string | null): boolean {
    if (!this.appSecret || !signatureHeader) return false;
    const cleaned = signatureHeader.trim().replace(/^sha256=/i, "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(cleaned)) return false;
    const expectedHex = createHmac("sha256", this.appSecret).update(rawBody, "utf8").digest("hex");
    const expectedBuf = Buffer.from(expectedHex, "utf8");
    const providedBuf = Buffer.from(cleaned, "utf8");
    if (expectedBuf.length !== providedBuf.length) return false;
    return timingSafeEqual(expectedBuf, providedBuf);
  }

  async sendText(req: WhatsAppSendTextRequest): Promise<WhatsAppSendResult> {
    const toDigits = normalizeRecipientDigits(req.toPhoneE164);
    if (toDigits.length < 7) {
      return { status: "failed", providerMessageId: null, errorCode: "INVALID_RECIPIENT" };
    }

    const endpoint = `${this.apiBaseUrl}/${encodeURIComponent(this.phoneNumberId)}/messages`;
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${this.accessToken}`,
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: toDigits,
          type: "text",
          text: {
            preview_url: false,
            body: req.bodyText.slice(0, 4096),
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { status: "failed", providerMessageId: null, errorCode: "NETWORK_TIMEOUT" };
    }

    if (!response.ok) {
      return {
        status: "failed",
        providerMessageId: null,
        errorCode: `HTTP_${response.status}`,
      };
    }

    let json: Record<string, unknown> | null = null;
    try {
      json = (await response.json()) as Record<string, unknown>;
    } catch {
      json = null;
    }

    const messagesArr = Array.isArray(json?.messages) ? json.messages : [];
    const firstMsg = messagesArr[0] as { id?: unknown } | undefined;
    const msgId =
      typeof firstMsg?.id === "string" && firstMsg.id.trim().length > 0
        ? firstMsg.id.trim()
        : `wa-${randomUUID()}`;

    return {
      status: "sent",
      providerMessageId: msgId,
    };
  }
}

/**
 * Simulateur local / bac à sable sans aucun appel réseau ni frais Meta.
 */
export class LocalWhatsAppSimulator implements WhatsAppProviderPort {
  readonly isSimulator = true as const;
  public readonly sentMessages: Array<WhatsAppSendTextRequest & { providerMessageId: string }> = [];

  constructor(private readonly webhookSecret = "local-wa-simulator-secret") {}

  verifyWebhookSignature(rawBody: string, signatureHeader: string | null): boolean {
    if (!signatureHeader) return false;
    const cleaned = signatureHeader.trim().replace(/^sha256=/i, "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(cleaned)) return false;
    const expected = Buffer.from(
      createHmac("sha256", this.webhookSecret).update(rawBody, "utf8").digest("hex"),
      "utf8",
    );
    const provided = Buffer.from(cleaned, "utf8");
    if (expected.length !== provided.length) return false;
    return timingSafeEqual(expected, provided);
  }

  async sendText(req: WhatsAppSendTextRequest): Promise<WhatsAppSendResult> {
    const providerMessageId = `wamid.sim.${randomUUID()}`;
    this.sentMessages.push({ ...req, providerMessageId });
    return {
      status: "simulated",
      providerMessageId,
    };
  }
}

/**
 * Extrait tous les messages texte entrants d'un payload webhook Meta Cloud API standard.
 */
export function parseMetaWhatsAppWebhookMessages(
  payload: unknown,
): InboundWhatsAppWebhookMessage[] {
  if (!payload || typeof payload !== "object") return [];
  const entries = (payload as { entry?: unknown }).entry;
  if (!Array.isArray(entries)) return [];

  const out: InboundWhatsAppWebhookMessage[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const changes = (entry as { changes?: unknown }).changes;
    if (!Array.isArray(changes)) continue;

    for (const change of changes) {
      if (!change || typeof change !== "object") continue;
      const val = (change as { value?: unknown }).value;
      if (!val || typeof val !== "object") continue;

      const contacts = Array.isArray((val as { contacts?: unknown }).contacts)
        ? ((val as { contacts: Array<Record<string, unknown>> }).contacts ?? [])
        : [];
      const contactNames = new Map<string, string>();
      for (const c of contacts) {
        const waId = typeof c.wa_id === "string" ? c.wa_id.replace(/[^\d]/g, "") : "";
        const prof = c.profile as { name?: unknown } | undefined;
        const name = typeof prof?.name === "string" ? prof.name.trim() : "";
        if (waId && name) contactNames.set(waId, name);
      }

      const messages = Array.isArray((val as { messages?: unknown }).messages)
        ? ((val as { messages: Array<Record<string, unknown>> }).messages ?? [])
        : [];

      for (const msg of messages) {
        const msgId = typeof msg.id === "string" ? msg.id.trim() : "";
        const fromDigits =
          typeof msg.from === "string" ? msg.from.trim().replace(/[^\d]/g, "") : "";
        const msgType = typeof msg.type === "string" ? msg.type : "";
        let textBody = "";

        if (msgType === "text" && msg.text && typeof msg.text === "object") {
          const b = (msg.text as { body?: unknown }).body;
          if (typeof b === "string") textBody = b.trim();
        } else if (msgType === "button" && msg.button && typeof msg.button === "object") {
          const b = (msg.button as { text?: unknown }).text;
          if (typeof b === "string") textBody = b.trim();
        } else if (msgType === "interactive" && msg.interactive && typeof msg.interactive === "object") {
          const inter = msg.interactive as {
            button_reply?: { title?: unknown };
            list_reply?: { title?: unknown };
          };
          const title = inter.button_reply?.title ?? inter.list_reply?.title;
          if (typeof title === "string") textBody = title.trim();
        }

        if (!msgId || fromDigits.length < 7 || !textBody) continue;

        const rawTs = Number(msg.timestamp);
        const tsIso =
          Number.isFinite(rawTs) && rawTs > 0
            ? new Date(rawTs * 1000).toISOString()
            : new Date().toISOString();

        out.push({
          providerMessageId: msgId,
          fromPhoneE164: `+${fromDigits}`,
          profileName: contactNames.get(fromDigits) ?? null,
          bodyText: textBody.slice(0, 2000),
          timestampUtc: tsIso,
        });
      }
    }
  }

  return out;
}
