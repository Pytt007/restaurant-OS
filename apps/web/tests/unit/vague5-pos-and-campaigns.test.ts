import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildRestaurantPosWebhookUrl,
  verifyPosWebhookHmacSignature,
} from "../../src/lib/pos-spend-engine";

describe("Vague 5 — Connecteur Webhook Caisse POS & Signature HMAC", () => {
  it("vérifie en temps constant la signature HMAC-SHA256 X-Pos-Signature et génère l'URL POS", () => {
    const secret = "pos_whsec_unit_test_secret_12345";
    const body = JSON.stringify({
      ticketRef: "TICKET-8841",
      amountXof: 54000,
      tableLabel: "T2",
      paymentChannel: "card",
    });
    const sig = createHmac("sha256", secret).update(body, "utf8").digest("hex");

    expect(verifyPosWebhookHmacSignature(body, secret, sig)).toBe(true);
    expect(verifyPosWebhookHmacSignature(body, secret, `sha256=${sig}`)).toBe(true);
    expect(verifyPosWebhookHmacSignature(body, secret, "invalid-sig")).toBe(false);

    const url = buildRestaurantPosWebhookUrl("11111111-2222-4333-8444-555555555555");
    expect(url).toContain("/api/v1/providers/pos/11111111-2222-4333-8444-555555555555/webhook");
  });
});
