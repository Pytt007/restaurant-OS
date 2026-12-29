import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export * from "./brevo";
export * from "./card-gateway";
export * from "./email-simulator";
export * from "./fne-dgi";
export * from "./gemini-concierge";
export * from "./jeko";
export * from "./jeko-live";
export * from "./r2-storage";
export * from "./sms-gateway";
export * from "./whatsapp-cloud";

/** Horloge injectable (évite toute dépendance à l'horloge navigateur ou système non maîtrisée). */
export interface ClockPort {
  nowUtc(): Date;
}

export class SystemClock implements ClockPort {
  nowUtc(): Date {
    return new Date();
  }
}

export class FixedClock implements ClockPort {
  constructor(private current: Date) {}

  nowUtc(): Date {
    return new Date(this.current.getTime());
  }

  advanceMinutes(minutes: number): void {
    this.current = new Date(this.current.getTime() + minutes * 60_000);
  }
}

/** Port E-mail (Brevo en cible, FakeEmailProvider en local/test). */
export interface EmailMessage {
  idempotencyKey: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
}

export interface EmailSendResult {
  status: "accepted" | "failed" | "uncertain";
  providerRef?: string;
  errorCode?: string;
}

export interface EmailProviderPort {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export class FakeEmailProvider implements EmailProviderPort {
  public readonly sent: Array<EmailMessage & { providerRef: string }> = [];

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const providerRef = `fake-email-${randomUUID()}`;
    this.sent.push({ ...message, providerRef });
    return { status: "accepted", providerRef };
  }
}

/**
 * Port Paiement (Jèko en cible après vérification contractuelle XOF, FakePaymentProvider en local/test).
 * IMPORTANT : amountMinor représente l'unité contractuellement vérifiée — AUCUN facteur ×100 supposé.
 */
export interface PaymentInitRequest {
  idempotencyKey: string;
  orderId: string;
  orderReference?: string;
  amountMinor: number;
  currency: "XOF";
  paymentMethod?: "wave" | "orange" | "mtn" | "moov" | "djamo";
  successUrl?: string;
  errorUrl?: string;
}

export interface PaymentInitResponse {
  providerRef: string;
  status: "pending";
  checkoutUrl: string;
}

export interface PaymentVerificationResult {
  providerRef: string;
  status: "pending" | "verified_paid" | "failed" | "expired" | "uncertain";
  verifiedAmountMinor: number;
  currency: "XOF";
}

export interface PaymentProviderPort {
  initiateCheckout(req: PaymentInitRequest): Promise<PaymentInitResponse>;
  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean;
  fetchTransactionStatus(providerRef: string): Promise<PaymentVerificationResult>;
}

export class FakePaymentProvider implements PaymentProviderPort {
  private readonly transactions = new Map<string, PaymentVerificationResult>();

  constructor(private readonly webhookSecret = "local-fake-webhook-secret") {}

  async initiateCheckout(req: PaymentInitRequest): Promise<PaymentInitResponse> {
    const providerRef = `fake-pay-${req.orderId}`;
    this.transactions.set(providerRef, {
      providerRef,
      status: "pending",
      verifiedAmountMinor: req.amountMinor,
      currency: req.currency,
    });
    return {
      providerRef,
      status: "pending",
      checkoutUrl: `http://localhost:3000/fake-checkout/${providerRef}`,
    };
  }

  signRawBody(rawBody: string): string {
    return createHmac("sha256", this.webhookSecret).update(rawBody, "utf8").digest("hex");
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
    const expected = Buffer.from(this.signRawBody(rawBody), "utf8");
    const provided = Buffer.from(signatureHeader, "utf8");
    if (expected.length !== provided.length) return false;
    return timingSafeEqual(expected, provided);
  }

  async fetchTransactionStatus(providerRef: string): Promise<PaymentVerificationResult> {
    const found = this.transactions.get(providerRef);
    if (!found) {
      return {
        providerRef,
        status: "failed",
        verifiedAmountMinor: 0,
        currency: "XOF",
      };
    }
    return found;
  }

  /** Utilitaire de test uniquement pour simuler une confirmation fournisseur. */
  setSimulatedStatus(providerRef: string, status: PaymentVerificationResult["status"]): void {
    const existing = this.transactions.get(providerRef);
    if (existing) {
      this.transactions.set(providerRef, { ...existing, status });
    }
  }
}

/**
 * Port Stockage Objet privé temporaire (ADR-IMPORT-01 & ADR-EXPORT-01, V4.2).
 * Adaptateur local isolé en Lot 0 ; cible recommandée Cloudflare R2 à arbitrer avant staging.
 */
export interface ObjectStoragePort {
  putPrivateObject(key: string, data: Uint8Array): Promise<{ key: string; byteSize: number }>;
  getPrivateObject(key: string): Promise<Uint8Array | null>;
  deletePrivateObject(key: string): Promise<void>;
}

export class LocalObjectStorage implements ObjectStoragePort {
  constructor(private readonly baseDir: string) {}

  private resolveSafePath(key: string): string {
    const normalized = path.normalize(key).replace(/^(\.\.(\/|\\|$))+/, "");
    const target = path.resolve(this.baseDir, normalized);
    const root = path.resolve(this.baseDir);
    if (!target.startsWith(root)) {
      throw new Error("Chemin de stockage hors racine autorisée.");
    }
    return target;
  }

  async putPrivateObject(key: string, data: Uint8Array): Promise<{ key: string; byteSize: number }> {
    const filePath = this.resolveSafePath(key);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, data);
    return { key, byteSize: data.byteLength };
  }

  async getPrivateObject(key: string): Promise<Uint8Array | null> {
    const filePath = this.resolveSafePath(key);
    try {
      const buf = await readFile(filePath);
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  }

  async deletePrivateObject(key: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    await rm(filePath, { force: true });
  }
}
