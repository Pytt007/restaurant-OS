import { randomUUID } from "node:crypto";

export type SmsFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SmsMessage {
  readonly idempotencyKey: string;
  readonly toPhoneE164: string;
  readonly senderId?: string | null | undefined;
  readonly textBody: string;
}

export interface SmsSendResult {
  readonly status: "sent" | "simulated" | "failed";
  readonly providerRef?: string | undefined;
  readonly errorCode?: string | undefined;
}

export interface SmsProviderPort {
  sendSms(msg: SmsMessage): Promise<SmsSendResult>;
}

/**
 * Simulateur SMS local (0 FCFA, zéro appel réseau externe — développement, staging et démos).
 */
export class LocalSmsSimulator implements SmsProviderPort {
  public readonly sent: Array<SmsMessage & { providerRef: string; sentAtIso: string }> = [];

  async sendSms(msg: SmsMessage): Promise<SmsSendResult> {
    const providerRef = `sim-sms-${randomUUID()}`;
    this.sent.push({
      ...msg,
      providerRef,
      sentAtIso: new Date().toISOString(),
    });
    return {
      status: "simulated",
      providerRef,
    };
  }
}

export interface HttpByokSmsConfig {
  readonly apiUrl: string;
  readonly apiKey: string;
  readonly defaultSenderId?: string | null | undefined;
  readonly allowInsecureHttp?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetchImpl?: SmsFetchLike | undefined;
}

/**
 * Adaptateur SMS HTTP/JSON universel BYOK (compatible passerelles SMS Côte d'Ivoire / internationales :
 * LAfricaMobile, Orange SMS relay, Infobip, Brevo SMS ou passerelle webhook JSON personnalisée).
 * Zéro URL fournisseur codée en dur : l'URL provient exclusivement de la configuration du restaurant.
 */
export class HttpByokSmsProvider implements SmsProviderPort {
  private readonly apiUrl: string;
  private readonly apiKey: string;
  private readonly defaultSenderId: string | null;
  private readonly timeoutMs: number;
  private readonly fetchImpl: SmsFetchLike;

  constructor(config: HttpByokSmsConfig) {
    const cleanUrl = config.apiUrl.trim();
    if (!cleanUrl) {
      throw new Error("URL d'API SMS BYOK manquante.");
    }
    if (!config.allowInsecureHttp && !/^https:\/\//i.test(cleanUrl)) {
      throw new Error("HTTPS obligatoire pour la passerelle SMS BYOK en production.");
    }
    if (!config.apiKey.trim()) {
      throw new Error("Clé API SMS BYOK manquante.");
    }
    this.apiUrl = cleanUrl;
    this.apiKey = config.apiKey.trim();
    this.defaultSenderId = config.defaultSenderId?.trim() || null;
    this.timeoutMs = config.timeoutMs ?? 8_000;
    this.fetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  async sendSms(msg: SmsMessage): Promise<SmsSendResult> {
    try {
      const res = await this.fetchImpl(this.apiUrl, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
          "x-api-key": this.apiKey,
          "idempotency-key": msg.idempotencyKey,
        },
        body: JSON.stringify({
          to: msg.toPhoneE164,
          sender: msg.senderId?.trim() || this.defaultSenderId || "DJIDEDI",
          message: msg.textBody,
          text: msg.textBody,
          idempotencyKey: msg.idempotencyKey,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!res.ok) {
        return {
          status: "failed",
          errorCode: `HTTP_${res.status}`,
        };
      }

      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const providerRef =
        typeof json.messageId === "string"
          ? json.messageId
          : typeof json.id === "string"
            ? json.id
            : `sms-${randomUUID()}`;
      return {
        status: "sent",
        providerRef,
      };
    } catch {
      return {
        status: "failed",
        errorCode: "NETWORK_OR_TIMEOUT",
      };
    }
  }
}
