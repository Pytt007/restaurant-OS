import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  PaymentInitRequest,
  PaymentInitResponse,
  PaymentProviderPort,
  PaymentVerificationResult,
} from "./index";

/**
 * Port & Simulateur local déterministe Jèko (Lot 8 — DEC-060, 08_Paiement §1-2, 11_Conformite §1).
 *
 * GARDE-FOU CRITIQUE :
 * - Aucune clé API réelle, aucun appel réseau externe, aucune transaction financière réelle.
 * - La documentation publique Jèko mentionne `amountCents` avec la devise `XOF`, sans confirmation
 *   contractuelle formelle du facteur d'unité ni du format exact d'en-tête webhook / schéma JSON
 *   marchand. L'adaptateur réel Jèko reste donc VOLONTAIREMENT BLOQUÉ jusqu'à vérification contractuelle
 *   et tests en sandbox marchand officiellement autorisés.
 */

export class JekoProductionBlockedError extends Error {
  readonly code = "JEKO_REAL_PROVIDER_BLOCKED";

  constructor(
    message = "L'adaptateur Jèko réel est bloqué en Lot 8 : vérification contractuelle marchand, convention d'unité XOF/amountCents et format exact de signature/webhook requis avant toute intégration réelle (DEC-060, 08_Paiement §2).",
  ) {
    super(message);
    this.name = "JekoProductionBlockedError";
  }
}

export interface JekoGatewayPort extends PaymentProviderPort {
  readonly providerId: "jeko_simulator" | "jeko";
  readonly merchantId: string;
  readonly isSimulator: boolean;
}

export interface JekoSimulatorTransactionRecord extends PaymentVerificationResult {
  orderId: string;
  merchantId: string;
}

export interface JekoSimulatorConfig {
  webhookSecret?: string;
  merchantId?: string;
  appBaseUrl?: string;
}

/**
 * Simulateur local déterministe Jèko (exclusivement `local` / `test`, 0 appel réseau).
 * Implémente :
 * - Initialisation idempotente de session checkout simulée (retour navigateur sans jamais marquer `paid`)
 * - Vérification HMAC-SHA256 en temps constant (`timingSafeEqual`) sur le CORPS BRUT exact
 * - Consultation serveur `fetchTransactionStatus` (source de vérité pour le rapprochement)
 * - Scénarios contrôlés de test (succès, échec, expiration, montant/devise altéré, statut pending)
 */
export class JekoLocalSimulator implements JekoGatewayPort {
  readonly providerId = "jeko_simulator" as const;
  readonly isSimulator = true;
  readonly merchantId: string;

  private readonly webhookSecret: string;
  private readonly appBaseUrl: string;
  private readonly transactions = new Map<string, JekoSimulatorTransactionRecord>();

  constructor(config: JekoSimulatorConfig = {}) {
    this.webhookSecret = config.webhookSecret ?? "local-jeko-simulator-hmac-secret-dev-only";
    this.merchantId = config.merchantId ?? "jeko-sim-merchant-ci-local";
    this.appBaseUrl = (config.appBaseUrl ?? "http://localhost:3000").replace(/\/+$/, "");
  }

  async initiateCheckout(req: PaymentInitRequest): Promise<PaymentInitResponse> {
    const providerRef = `jeko-sim-${req.orderId}`;
    const existing = this.transactions.get(providerRef);
    if (!existing) {
      this.transactions.set(providerRef, {
        providerRef,
        orderId: req.orderId,
        merchantId: this.merchantId,
        status: "pending",
        verifiedAmountMinor: req.amountMinor,
        currency: req.currency,
      });
    }

    const baseReturnUrl =
      req.successUrl ??
      `${this.appBaseUrl}/app/abonnement?checkout=return&orderId=${encodeURIComponent(req.orderId)}`;
    const joiner = baseReturnUrl.includes("?") ? "&" : "?";

    return {
      providerRef,
      status: "pending",
      checkoutUrl: `${baseReturnUrl}${joiner}providerRef=${encodeURIComponent(providerRef)}`,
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
    const found = this.transactions.get(providerRef);
    if (!found) {
      return {
        providerRef,
        status: "pending",
        verifiedAmountMinor: 0,
        currency: "XOF",
      };
    }
    return {
      providerRef: found.providerRef,
      status: found.status,
      verifiedAmountMinor: found.verifiedAmountMinor,
      currency: found.currency,
    };
  }

  /**
   * Utilitaire de simulation déterministe (tests & workerd local uniquement).
   */
  setSimulatedOutcome(
    providerRef: string,
    outcome: {
      status: PaymentVerificationResult["status"];
      verifiedAmountMinor?: number;
      currency?: "XOF";
      orderId?: string;
    },
  ): void {
    const existing = this.transactions.get(providerRef);
    this.transactions.set(providerRef, {
      providerRef,
      orderId: outcome.orderId ?? existing?.orderId ?? "unknown",
      merchantId: this.merchantId,
      status: outcome.status,
      verifiedAmountMinor: outcome.verifiedAmountMinor ?? existing?.verifiedAmountMinor ?? 0,
      currency: outcome.currency ?? existing?.currency ?? "XOF",
    });
  }

  reset(): void {
    this.transactions.clear();
  }
}

/**
 * Fabrique sécurisée empêchant formellement l'activation d'un adaptateur Jèko réel en Lot 8.
 */
export function assertRealJekoBlocked(): never {
  throw new JekoProductionBlockedError();
}
