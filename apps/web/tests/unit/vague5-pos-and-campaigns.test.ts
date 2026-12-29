import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  resolveEffectiveSmsTransport,
  resolvePlatformSmsConfigFromEnv,
} from "../../src/lib/campaigns-sms-engine";
import {
  buildRestaurantPosWebhookUrl,
  verifyPosWebhookHmacSignature,
} from "../../src/lib/pos-spend-engine";
import { resolvePlatformWhatsAppConfigFromEnv } from "../../src/lib/whatsapp-ai-engine";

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

describe("Vague 5 — Mode Plateforme centralisé SMS & WhatsApp (0 clé côté restaurant)", () => {
  it("priorise BYOK restaurant > Passerelle plateforme centralisée > Simulateur local pour le SMS", () => {
    const emptyEnv: Record<string, string | undefined> = {};
    const platformEnv: Record<string, string | undefined> = {
      PLATFORM_SMS_API_URL: "https://sms.example.test/v1/messages",
      PLATFORM_SMS_API_KEY: "test_platform_sms_key_123",
      PLATFORM_SMS_SENDER_ID: "DJI'DEDI-CI!!",
    };

    expect(resolvePlatformSmsConfigFromEnv(emptyEnv)).toBeNull();
    const cfg = resolvePlatformSmsConfigFromEnv(platformEnv);
    expect(cfg).toEqual({
      apiUrl: "https://sms.example.test/v1/messages",
      apiKey: "test_platform_sms_key_123",
      senderId: "DJIDEDICI",
    });

    // Sans BYOK et sans plateforme -> simulator
    expect(
      resolveEffectiveSmsTransport(
        { sms_provider: "simulator", sms_api_url: null, sms_api_key_enc: null },
        emptyEnv,
      ),
    ).toBe("simulator");

    // Sans BYOK mais plateforme active -> platform_shared (0 clé côté restaurant)
    expect(
      resolveEffectiveSmsTransport(
        { sms_provider: "simulator", sms_api_url: null, sms_api_key_enc: null },
        platformEnv,
      ),
    ).toBe("platform_shared");

    // Avec BYOK restaurant -> restaurant_byok prioritaire sur plateforme
    expect(
      resolveEffectiveSmsTransport(
        {
          sms_provider: "http_byok",
          sms_api_url: "https://resto-sms.example.test/send",
          sms_api_key_enc: "enc:abc",
        },
        platformEnv,
      ),
    ).toBe("restaurant_byok");
  });

  it("résout le fallback WhatsApp plateforme uniquement quand base URL + phoneNumberId + accessToken sont définis", () => {
    expect(
      resolvePlatformWhatsAppConfigFromEnv({
        WHATSAPP_API_BASE_URL: "https://wa.example.test/v21.0",
      }),
    ).toBeNull();

    const cfg = resolvePlatformWhatsAppConfigFromEnv({
      WHATSAPP_API_BASE_URL: "https://wa.example.test/v21.0",
      PLATFORM_WHATSAPP_PHONE_NUMBER_ID: "9876543210",
      PLATFORM_WHATSAPP_ACCESS_TOKEN: "test_platform_wa_token",
      PLATFORM_WHATSAPP_DISPLAY_PHONE: "+225 07 00 00 00 00",
    });
    expect(cfg).toEqual({
      apiBaseUrl: "https://wa.example.test/v21.0",
      phoneNumberId: "9876543210",
      accessToken: "test_platform_wa_token",
      displayPhone: "+225 07 00 00 00 00",
    });
  });
});
