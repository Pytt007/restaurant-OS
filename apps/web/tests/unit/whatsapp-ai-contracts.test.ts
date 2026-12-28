import {
  putWhatsAppAiSettingsBodySchema,
  simulateWhatsAppAiChatBodySchema,
  staffWhatsAppConversationActionBodySchema,
} from "@ros/contracts";
import { NOTIFICATION_POLICY_V42, evaluateNotificationChannelPolicy } from "@ros/domain";
import { describe, expect, it } from "vitest";
import { buildRestaurantWhatsAppWebhookUrl } from "../../src/lib/whatsapp-ai-engine";

describe("Vague 3 — Contrats WhatsApp Cloud API, Quotas & Invariant DEC-071", () => {
  it("préserve strictement DEC-071 : WhatsApp désactivé par défaut tant que l'opt-in restaurant est absent", () => {
    expect(NOTIFICATION_POLICY_V42.whatsappEnabledByDefault).toBe(false);
    expect(evaluateNotificationChannelPolicy({ channel: "whatsapp" })).toEqual({
      allowed: false,
      code: "WHATSAPP_DISABLED_BY_DEFAULT",
      reason: expect.any(String),
    });
    expect(
      evaluateNotificationChannelPolicy({
        channel: "whatsapp",
        whatsappOptInPaidEnabled: true,
      }),
    ).toEqual({
      allowed: true,
      channel: "whatsapp",
    });
  });

  it("valide le plafond mensuel anti-abus (50..50000) et les actions de reprise en main humaine", () => {
    const validSettings = putWhatsAppAiSettingsBodySchema.safeParse({
      whatsappNotificationsEnabled: false,
      whatsappAiAgentEnabled: true,
      whatsappMonthlyMsgCap: 750,
      whatsappAiCustomInstructions: "Terrasse vue lagune et parking voiturier gratuit.",
    });
    expect(validSettings.success).toBe(true);

    const tooLowCap = putWhatsAppAiSettingsBodySchema.safeParse({
      whatsappNotificationsEnabled: false,
      whatsappAiAgentEnabled: true,
      whatsappMonthlyMsgCap: 10,
    });
    expect(tooLowCap.success).toBe(false);

    expect(
      staffWhatsAppConversationActionBodySchema.safeParse({
        action: "toggle_ai_pause",
        paused: true,
      }).success,
    ).toBe(true);

    expect(
      simulateWhatsAppAiChatBodySchema.safeParse({
        message: "Bonjour, table pour 4 demain à 20h au nom de Awa",
        guestName: "Awa Koné",
      }).success,
    ).toBe(true);
  });

  it("génère l'URL de webhook Meta dédiée au restaurant", () => {
    const url = buildRestaurantWhatsAppWebhookUrl("11111111-2222-4333-8444-555555555555");
    expect(url).toContain(
      "/api/v1/providers/whatsapp/11111111-2222-4333-8444-555555555555/webhook",
    );
  });
});
