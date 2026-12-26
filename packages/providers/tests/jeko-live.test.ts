import { describe, expect, it } from "vitest";
import { JekoProductionBlockedError } from "../src/jeko";
import {
  JekoLiveGateway,
  parseLiveJekoWebhookPayload,
  resolveJekoLiveGatewayFromEnv,
} from "../src/jeko-live";

const MOCK_JEKO_URL = "https://pay-gateway.example.invalid";
const SYNTHETIC_API_KEY = "synthetic-unit-test-jeko-secret-not-real";
const SYNTHETIC_API_KEY_ID = "key-id-synthetic-001";
const SYNTHETIC_STORE_ID = "418c1964-4e13-442e-932c-7a7b0682cb07";
const SYNTHETIC_WEBHOOK_SECRET = "synthetic-webhook-hmac-secret-unit-test";

describe("@ros/providers — JekoLiveGateway (DEC-060 fail-closed)", () => {
  it("refuse toute activation en local/test, sans REAL_PAYMENTS_ENABLED=true ou sans secrets HTTPS complets", () => {
    expect(() =>
      resolveJekoLiveGatewayFromEnv({
        APP_ENV: "local",
        REAL_PAYMENTS_ENABLED: "true",
        PAYMENT_PROVIDER: "jeko",
        PAYMENT_PROVIDER_MODE: "jeko_live",
      }),
    ).toThrow(JekoProductionBlockedError);

    expect(() =>
      resolveJekoLiveGatewayFromEnv({
        APP_ENV: "production",
        REAL_PAYMENTS_ENABLED: "false",
        PAYMENT_PROVIDER: "jeko",
        PAYMENT_PROVIDER_MODE: "jeko_live",
      }),
    ).toThrow(JekoProductionBlockedError);

    expect(() =>
      resolveJekoLiveGatewayFromEnv({
        APP_ENV: "production",
        REAL_PAYMENTS_ENABLED: "true",
        PAYMENT_PROVIDER: "jeko",
        PAYMENT_PROVIDER_MODE: "jeko_live",
        JEKO_API_KEY: SYNTHETIC_API_KEY,
        JEKO_API_KEY_ID: SYNTHETIC_API_KEY_ID,
        JEKO_API_BASE_URL: "http://insecure.example.invalid",
        JEKO_STORE_ID: SYNTHETIC_STORE_ID,
        JEKO_WEBHOOK_SECRET: SYNTHETIC_WEBHOOK_SECRET,
        APP_URL: "https://app.restaurant-os.example",
      }),
    ).toThrow(JekoProductionBlockedError);
  });

  it("initialise un paiement via POST /partner_api/payment_requests avec amountCents et en-têtes X-API-KEY", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const gateway = resolveJekoLiveGatewayFromEnv(
      {
        APP_ENV: "production",
        REAL_PAYMENTS_ENABLED: "true",
        PAYMENT_PROVIDER: "jeko",
        PAYMENT_PROVIDER_MODE: "jeko_live",
        JEKO_API_KEY: SYNTHETIC_API_KEY,
        JEKO_API_KEY_ID: SYNTHETIC_API_KEY_ID,
        JEKO_API_BASE_URL: MOCK_JEKO_URL,
        JEKO_STORE_ID: SYNTHETIC_STORE_ID,
        JEKO_WEBHOOK_SECRET: SYNTHETIC_WEBHOOK_SECRET,
        JEKO_AMOUNT_MULTIPLIER: "100",
        JEKO_DEFAULT_PAYMENT_METHOD: "wave",
        APP_URL: "https://app.restaurant-os.example",
      },
      {
        fetchImpl: async (url, init) => {
          capturedUrl = url;
          capturedHeaders = (init?.headers as Record<string, string>) ?? {};
          capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              id: "d22c81f3-ee04-4ec5-8bd2-cd8af5dabcfc",
              status: "pending",
              redirectUrl: "https://checkout.example.invalid/pr/d22c81f3",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
    );

    const init = await gateway.initiateCheckout({
      idempotencyKey: "attempt:ord-1",
      orderId: "ord-uuid-1",
      orderReference: "ORD-20261226-ABCD1234",
      amountMinor: 15000,
      currency: "XOF",
    });

    expect(gateway.providerId).toBe("jeko");
    expect(gateway.isSimulator).toBe(false);
    expect(capturedUrl).toBe(`${MOCK_JEKO_URL}/partner_api/payment_requests`);
    expect(capturedHeaders["X-API-KEY"]).toBe(SYNTHETIC_API_KEY);
    expect(capturedHeaders["X-API-KEY-ID"]).toBe(SYNTHETIC_API_KEY_ID);
    expect(capturedBody.storeId).toBe(SYNTHETIC_STORE_ID);
    expect(capturedBody.amountCents).toBe(1500000);
    expect(capturedBody.reference).toBe("ORD-20261226-ABCD1234");
    expect(init).toEqual({
      providerRef: "d22c81f3-ee04-4ec5-8bd2-cd8af5dabcfc",
      status: "pending",
      checkoutUrl: "https://checkout.example.invalid/pr/d22c81f3",
    });
  });

  it("vérifie la signature HMAC-SHA256 hex sur le corps brut et réconcilie via GET /partner_api/payment_requests/{id}", async () => {
    const gateway = new JekoLiveGateway({
      apiKey: SYNTHETIC_API_KEY,
      apiKeyId: SYNTHETIC_API_KEY_ID,
      apiBaseUrl: MOCK_JEKO_URL,
      storeId: SYNTHETIC_STORE_ID,
      webhookSecret: SYNTHETIC_WEBHOOK_SECRET,
      appBaseUrl: "https://app.restaurant-os.example",
      amountMultiplier: 100,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            id: "d22c81f3-ee04-4ec5-8bd2-cd8af5dabcfc",
            status: "success",
            transaction: {
              id: "txn_999",
              amount: { amount: 1500000, currency: "XOF" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    const rawBody = JSON.stringify({
      id: "txn_999",
      type: "payment",
      status: "success",
      amount: { amount: 1500000, currency: "XOF" },
      currency: "XOF",
      reference: "ORD-20261226-ABCD1234",
      executedAt: "2026-12-26T08:00:00Z",
    });
    const validSig = gateway.signRawBody(rawBody);
    expect(gateway.verifyWebhookSignature(rawBody, validSig)).toBe(true);
    expect(gateway.verifyWebhookSignature(rawBody + " ", validSig)).toBe(false);
    expect(gateway.verifyWebhookSignature(rawBody, "invalid-sig")).toBe(false);

    const parsed = parseLiveJekoWebhookPayload(JSON.parse(rawBody), "TRANSACTION_COMPLETED", {
      merchantId: gateway.merchantId,
      amountMultiplier: gateway.amountMultiplier,
    });
    expect(parsed).toEqual({
      eventId: "jeko:TRANSACTION_COMPLETED:txn_999",
      eventType: "payment.succeeded",
      lookupRef: "ORD-20261226-ABCD1234",
      orderReference: "ORD-20261226-ABCD1234",
      merchantId: SYNTHETIC_STORE_ID,
      amountMinor: 15000,
      currency: "XOF",
      occurredAt: "2026-12-26T08:00:00Z",
    });

    const reconciled = await gateway.fetchTransactionStatus("d22c81f3-ee04-4ec5-8bd2-cd8af5dabcfc");
    expect(reconciled).toEqual({
      providerRef: "d22c81f3-ee04-4ec5-8bd2-cd8af5dabcfc",
      status: "verified_paid",
      verifiedAmountMinor: 15000,
      currency: "XOF",
    });
  });
});
