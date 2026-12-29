import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  WhatsAppCloudProvider,
  evaluateDeterministicConciergeIntent,
  parseMetaWhatsAppWebhookMessages,
  resolveConciergeIntentWithGeminiOrFallback,
} from "../src";

describe("@ros/providers — Vague 3 WhatsApp Cloud API & Agent IA Concierge", () => {
  it("vérifie la signature HMAC-SHA256 X-Hub-Signature-256 et parse les messages entrants Meta", () => {
    const appSecret = "meta-test-app-secret-for-unit-test";
    const provider = new WhatsAppCloudProvider({
      apiBaseUrl: "http://localhost:9999/v21.0",
      phoneNumberId: "1020304050",
      accessToken: "test-access-token",
      appSecret,
      allowInsecureHttp: true,
    });

    const payloadObj = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "WABA_1",
          changes: [
            {
              field: "messages",
              value: {
                contacts: [{ wa_id: "2250701020304", profile: { name: "Awa Koné" } }],
                messages: [
                  {
                    id: "wamid.HBgMMjI1MDcwMTAyMDMwNA==",
                    from: "2250701020304",
                    timestamp: "1767000000",
                    type: "text",
                    text: { body: "Bonjour, table pour 4 demain à 20h00 au nom de Awa Koné" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const rawBody = JSON.stringify(payloadObj);
    const validSig = `sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;

    expect(provider.verifyWebhookSignature(rawBody, validSig)).toBe(true);
    expect(provider.verifyWebhookSignature(rawBody, "sha256=0000")).toBe(false);

    const parsed = parseMetaWhatsAppWebhookMessages(payloadObj);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.fromPhoneE164).toBe("+2250701020304");
    expect(parsed[0]?.profileName).toBe("Awa Koné");
    expect(parsed[0]?.providerMessageId).toBe("wamid.HBgMMjI1MDcwMTAyMDMwNA==");
  });

  it("extrait les intentions de disponibilité et réservation en FR et EN sans clé LLM externe", async () => {
    const baseCtx = {
      restaurantName: "Maquis Ébène",
      timezone: "Africa/Abidjan",
      todayLocalDate: "2026-12-28",
      tomorrowLocalDate: "2026-12-29",
      publicBookingUrl: "http://localhost:3000/r/maquis-ebene",
      customInstructions: "Terrasse climatisée et voiturier gratuit.",
      scheduleSummary: "Déjeuner 12:00-15:00 · Dîner 19:00-23:00",
      depositPolicySummary: null,
      guestName: null,
      guestPhoneE164: "+2250701020304",
      recentHistory: [],
    };

    const bookFr = evaluateDeterministicConciergeIntent({
      ...baseCtx,
      latestGuestMessage: "Bonjour, je voudrais réserver pour 4 personnes demain à 20h00 au nom de Awa Koné",
    });
    expect(bookFr).toEqual({
      action: "create_reservation",
      date: "2026-12-29",
      time: "20:00",
      partySize: 4,
      guestName: "Awa Koné",
    });

    const checkEn = await resolveConciergeIntentWithGeminiOrFallback(
      {
        ...baseCtx,
        latestGuestMessage: "Hi! Do you have a table for 2 tonight?",
      },
      null,
    );
    expect(checkEn).toEqual({
      action: "check_availability",
      date: "2026-12-28",
      partySize: 2,
      preferredTime: null,
    });

    const menuReply = evaluateDeterministicConciergeIntent({
      ...baseCtx,
      publicMenuUrl: "http://localhost:3000/r/maquis-ebene/carte",
      menuSummary: "• Spécialités : Bar entier braisé (14 500 FCFA [signature, halal])",
      latestGuestMessage: "Bonjour, quelle est votre carte et vos prix ?",
    });
    expect(menuReply.action).toBe("reply_only");
    if (menuReply.action === "reply_only") {
      expect(menuReply.replyText).toContain("Bar entier braisé");
      expect(menuReply.replyText).toContain("/r/maquis-ebene/carte");
    }

    const eventReply = evaluateDeterministicConciergeIntent({
      ...baseCtx,
      upcomingEventsSummary: "• Grand Brunch Lagune (10 janv. 11:30) — 25 000 FCFA/pers.",
      latestGuestMessage: "Vous organisez un brunch ce week-end ?",
    });
    expect(eventReply.action).toBe("reply_only");
    if (eventReply.action === "reply_only") {
      expect(eventReply.replyText).toContain("Grand Brunch Lagune");
    }
  });
});
