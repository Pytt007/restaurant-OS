import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  resolveEffectiveSmsTransport,
  resolvePlatformSmsConfigFromEnv,
} from "../../src/lib/campaigns-sms-engine";
import {
  computeEffectiveMonthlyMessagingCap,
  deriveRestaurantSmsSenderId,
  getPlatformMessagingPlanLimits,
  isWhiteLabelGuestMessagingEnabled,
} from "../../src/lib/platform-messaging-quota";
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
      kind: "http_byok",
      apiUrl: "https://sms.example.test/v1/messages",
      apiKey: "test_platform_sms_key_123",
      senderId: "DJIDEDICI",
    });

    const brevoCfg = resolvePlatformSmsConfigFromEnv({
      PLATFORM_SMS_PROVIDER: "brevo",
      BREVO_API_BASE_URL: "https://api.example.test/v3",
      BREVO_API_KEY: "test_brevo_key",
      PLATFORM_SMS_SENDER_ID: "DJIDEDI",
    });
    expect(brevoCfg).toEqual({
      kind: "brevo",
      apiUrl: "https://api.example.test/v3",
      apiKey: "test_brevo_key",
      senderId: "DJIDEDI",
    });

    // Sans BYOK et sans plateforme -> simulator
    expect(
      resolveEffectiveSmsTransport(
        {
          current_plan_code: "pro",
          sms_provider: "simulator",
          sms_api_url: null,
          sms_api_key_enc: null,
        },
        emptyEnv,
      ),
    ).toBe("simulator");

    // Starter sans BYOK même si plateforme active -> reste simulator (0 SMS plateforme inclus)
    expect(
      resolveEffectiveSmsTransport(
        {
          current_plan_code: "starter",
          sms_provider: "simulator",
          sms_api_url: null,
          sms_api_key_enc: null,
        },
        platformEnv,
      ),
    ).toBe("simulator");

    // Pro/Premium sans BYOK avec plateforme active -> platform_shared (0 clé côté restaurant)
    expect(
      resolveEffectiveSmsTransport(
        {
          current_plan_code: "pro",
          sms_provider: "simulator",
          sms_api_url: null,
          sms_api_key_enc: null,
        },
        platformEnv,
      ),
    ).toBe("platform_shared");

    // Avec BYOK restaurant -> restaurant_byok prioritaire sur plateforme (même en Starter)
    expect(
      resolveEffectiveSmsTransport(
        {
          current_plan_code: "starter",
          sms_provider: "http_byok",
          sms_api_url: "https://resto-sms.example.test/send",
          sms_api_key_enc: "enc:abc",
        },
        platformEnv,
      ),
    ).toBe("restaurant_byok");
  });

  it("verrouille strictement les plafonds plateforme par formule (Starter 0, Pro 200/300, Premium 1000/1500) et laisse le BYOK libre", () => {
    expect(getPlatformMessagingPlanLimits("starter")).toEqual({
      planCode: "starter",
      smsPlatformMonthlyCap: 0,
      whatsappPlatformMonthlyCap: 0,
    });
    expect(getPlatformMessagingPlanLimits("pro")).toEqual({
      planCode: "pro",
      smsPlatformMonthlyCap: 200,
      whatsappPlatformMonthlyCap: 300,
    });
    expect(getPlatformMessagingPlanLimits("premium")).toEqual({
      planCode: "premium",
      smsPlatformMonthlyCap: 1000,
      whatsappPlatformMonthlyCap: 1500,
    });

    // Mode plateforme : un gérant Pro ne peut pas dépasser 200 SMS ni 300 WhatsApp même s'il demande 50 000
    expect(
      computeEffectiveMonthlyMessagingCap({
        requestedCap: 50_000,
        usingPlatformShared: true,
        channel: "sms",
        planCode: "pro",
      }),
    ).toBe(200);
    expect(
      computeEffectiveMonthlyMessagingCap({
        requestedCap: 120,
        usingPlatformShared: true,
        channel: "sms",
        planCode: "pro",
      }),
    ).toBe(120);
    expect(
      computeEffectiveMonthlyMessagingCap({
        requestedCap: 50_000,
        usingPlatformShared: true,
        channel: "whatsapp",
        planCode: "premium",
      }),
    ).toBe(1500);
    expect(
      computeEffectiveMonthlyMessagingCap({
        requestedCap: 500,
        usingPlatformShared: true,
        channel: "sms",
        planCode: "starter",
      }),
    ).toBe(0);

    // Mode BYOK : plafond choisi par le restaurant respecté même en Starter
    expect(
      computeEffectiveMonthlyMessagingCap({
        requestedCap: 25_000,
        usingPlatformShared: false,
        channel: "sms",
        planCode: "starter",
      }),
    ).toBe(25_000);

    // Marque blanche clients : désactivée en Starter, activée en Pro & Premium
    expect(isWhiteLabelGuestMessagingEnabled("starter")).toBe(false);
    expect(isWhiteLabelGuestMessagingEnabled("pro")).toBe(true);
    expect(isWhiteLabelGuestMessagingEnabled("premium")).toBe(true);
    expect(deriveRestaurantSmsSenderId("Le Maquis d'Abidjan")).toBe("LEMAQUISDAB");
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
