import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export type CardGatewayFetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface CardInitRequest {
  readonly idempotencyKey: string;
  readonly orderReference: string;
  readonly amountXof: number;
  readonly customerEmail?: string | null | undefined;
  readonly holdOnly: boolean;
  readonly successUrl: string;
  readonly cancelUrl: string;
}

export interface CardInitResult {
  readonly provider: "card_simulator" | "paystack" | "stripe";
  readonly providerRef: string;
  readonly checkoutUrl: string | null;
  readonly state: "pending" | "authorized_hold" | "paid";
}

/**
 * Passerelle Carte Bancaire BYOK (Visa / Mastercard) & Empreinte Bancaire anti no-show :
 * - Mode Simulateur (0 FCFA, développement & pilotes) : valide instantanément l'empreinte CB (`authorized_hold`)
 *   sans débiter le client (capture uniquement sur décision staff en cas de No-Show).
 * - Mode HTTP BYOK (`paystack_byok` ou `stripe_byok`) : appelle l'endpoint configuré par l'établissement
 *   (zéro URL fournisseur codée en dur dans le dépôt) avec support pré-autorisation (`capture_method=manual`).
 */
export class CardGuaranteeGateway {
  constructor(
    private readonly config: {
      readonly mode: "simulator" | "paystack_byok" | "stripe_byok";
      readonly apiBaseUrl?: string | null | undefined;
      readonly secretKey?: string | null | undefined;
      readonly webhookSecret?: string | null | undefined;
      readonly allowInsecureHttp?: boolean | undefined;
      readonly fetchImpl?: CardGatewayFetchLike | undefined;
    },
  ) {}

  async initiateCardGuarantee(req: CardInitRequest): Promise<CardInitResult> {
    if (
      this.config.mode === "simulator" ||
      !this.config.apiBaseUrl?.trim() ||
      !this.config.secretKey?.trim()
    ) {
      return {
        provider: "card_simulator",
        providerRef: `sim-card-${randomUUID()}`,
        checkoutUrl: null,
        state: req.holdOnly ? "authorized_hold" : "paid",
      };
    }

    const baseUrl = this.config.apiBaseUrl.trim().replace(/\/+$/, "");
    if (!this.config.allowInsecureHttp && !/^https:\/\//i.test(baseUrl)) {
      throw new Error("HTTPS obligatoire pour la passerelle Carte Bancaire BYOK.");
    }
    const fetchFn = this.config.fetchImpl ?? ((input, init) => fetch(input, init));

    if (this.config.mode === "stripe_byok") {
      const form = new URLSearchParams();
      form.set("mode", "payment");
      form.set("success_url", req.successUrl);
      form.set("cancel_url", req.cancelUrl);
      form.set("client_reference_id", req.orderReference);
      form.set("line_items[0][price_data][currency]", "xof");
      form.set("line_items[0][price_data][unit_amount]", String(Math.round(req.amountXof)));
      form.set(
        "line_items[0][price_data][product_data][name]",
        req.holdOnly
          ? `Empreinte anti no-show (${req.orderReference})`
          : `Garantie réservation (${req.orderReference})`,
      );
      form.set("line_items[0][quantity]", "1");
      if (req.holdOnly) {
        form.set("payment_intent_data[capture_method]", "manual");
      }
      if (req.customerEmail) {
        form.set("customer_email", req.customerEmail);
      }

      const res = await fetchFn(`${baseUrl}/checkout/sessions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.secretKey.trim()}`,
          "content-type": "application/x-www-form-urlencoded",
          "idempotency-key": req.idempotencyKey,
        },
        body: form.toString(),
        signal: AbortSignal.timeout(9_000),
      });
      if (!res.ok) {
        throw new Error(`Échec initialisation session Carte (${res.status}).`);
      }
      const data = (await res.json()) as { id?: string; url?: string };
      return {
        provider: "stripe",
        providerRef: data.id ?? `stripe-${randomUUID()}`,
        checkoutUrl: data.url ?? null,
        state: "pending",
      };
    }

    // Mode Paystack BYOK (XOF en sous-unités ×100 selon convention API)
    const res = await fetchFn(`${baseUrl}/transaction/initialize`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.config.secretKey.trim()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: req.customerEmail || "guest@djidedi.local",
        amount: Math.round(req.amountXof) * 100,
        currency: "XOF",
        reference: `${req.orderReference}-${Date.now()}`,
        callback_url: req.successUrl,
        channels: ["card"],
        metadata: {
          orderReference: req.orderReference,
          holdOnly: req.holdOnly,
        },
      }),
      signal: AbortSignal.timeout(9_000),
    });
    if (!res.ok) {
      throw new Error(`Échec initialisation transaction Carte (${res.status}).`);
    }
    const json = (await res.json()) as {
      data?: { reference?: string; authorization_url?: string };
    };
    return {
      provider: "paystack",
      providerRef: json.data?.reference ?? `pstk-${randomUUID()}`,
      checkoutUrl: json.data?.authorization_url ?? null,
      state: "pending",
    };
  }

  verifyHmacSignature(rawBody: string, signatureHeader: string | null): boolean {
    if (!signatureHeader || !this.config.webhookSecret?.trim()) return false;
    const expected = createHmac("sha512", this.config.webhookSecret.trim())
      .update(rawBody, "utf8")
      .digest("hex");
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(signatureHeader.trim(), "utf8");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}
