import { describe, expect, it } from "vitest";
import {
  JekoLocalSimulator,
  JekoProductionBlockedError,
  assertRealJekoBlocked,
} from "../src/index";

describe("L08 @ros/providers — JekoLocalSimulator & blocage strict adaptateur réel", () => {
  it("vérifie HMAC-SHA256 sur corps brut exact en temps constant et rejette toute altération", async () => {
    const sim = new JekoLocalSimulator({ webhookSecret: "unit-test-secret" });
    const rawBody = JSON.stringify({
      eventId: "evt-001",
      type: "payment.succeeded",
      providerRef: "jeko-sim-order-1",
      amountMinor: 1000,
      currency: "XOF",
    });

    const sig = sim.signRawBody(rawBody);
    expect(sim.verifyWebhookSignature(rawBody, sig)).toBe(true);
    expect(sim.verifyWebhookSignature(rawBody, `sha256=${sig}`)).toBe(true);

    // Altération d'un seul caractère dans le corps brut -> rejeté
    const tamperedBody = rawBody.replace("1000", "1001");
    expect(sim.verifyWebhookSignature(tamperedBody, sig)).toBe(false);
    expect(sim.verifyWebhookSignature(rawBody, "invalid-signature")).toBe(false);
    expect(sim.verifyWebhookSignature(rawBody, "0".repeat(64))).toBe(false);
  });

  it("initialise en pending, ne marque jamais paid sans confirmation, et bloque le provider réel", async () => {
    const sim = new JekoLocalSimulator();
    const init = await sim.initiateCheckout({
      idempotencyKey: "idem-1",
      orderId: "ord-123",
      amountMinor: 1000,
      currency: "XOF",
    });

    expect(init.status).toBe("pending");
    expect(init.providerRef).toBe("jeko-sim-ord-123");

    const before = await sim.fetchTransactionStatus(init.providerRef);
    expect(before.status).toBe("pending");
    expect(before.verifiedAmountMinor).toBe(1000);

    sim.setSimulatedOutcome(init.providerRef, { status: "verified_paid" });
    const after = await sim.fetchTransactionStatus(init.providerRef);
    expect(after.status).toBe("verified_paid");

    expect(() => assertRealJekoBlocked()).toThrow(JekoProductionBlockedError);
  });
});
