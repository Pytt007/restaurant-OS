import { describe, expect, it } from "vitest";
import {
  createAndSendCampaignBodySchema,
  createDayPassOfferBodySchema,
  createPublicDayPassBookingBodySchema,
  posInboundWebhookPayloadSchema,
  putCardGuaranteeSettingsBodySchema,
  putSmsSettingsBodySchema,
  recordStaffPosBillBodySchema,
} from "../src/l18";

describe("Contrats Vague 5 (Lot 18 — Parité EatNow A1..A5)", () => {
  it("valide une campagne CRM multi-canal et les réglages SMS BYOK (A1 & A2)", () => {
    const camp = createAndSendCampaignBodySchema.parse({
      name: "Brunch Lagune VIP Dimanche",
      channel: "sms",
      segmentFilter: "vip",
      bodyText: "Bonjour ! Réservez votre table VIP pour le Grand Brunch dimanche dès 11h30.",
      ctaUrl: "https://exemple.ci/r/lagoon",
    });
    expect(camp.channel).toBe("sms");
    expect(camp.segmentFilter).toBe("vip");

    const sms = putSmsSettingsBodySchema.parse({
      smsEnabled: true,
      smsProvider: "http_byok",
      smsSenderId: "DJIDEDI",
      smsApiUrl: "https://sms-gateway.exemple.ci/v1/messages",
      smsMonthlyCap: "500",
    });
    expect(sms.smsMonthlyCap).toBe(500);
  });

  it("valide une offre Day-Pass Beach Club avec Minimum Spend et sa réservation (A3)", () => {
    const offer = createDayPassOfferBodySchema.parse({
      titleFr: "Cabana Plage Assinie (jusqu'à 6 pers.)",
      kind: "cabana",
      dailyUnits: 4,
      maxGuestsPerUnit: 6,
      passPriceXof: 25000,
      minimumSpendXof: 120000,
      checkInTime: "10:00",
      checkOutTime: "18:30",
    });
    expect(offer.minimumSpendXof).toBe(120000);

    const book = createPublicDayPassBookingBodySchema.parse({
      bookingDate: "2027-01-15",
      unitsCount: 1,
      guestsCount: 5,
      name: "Koffi N'Guessan",
      phone: "+225 07 01 02 03 04",
      paymentMethod: "card",
    });
    expect(book.paymentMethod).toBe("card");
    expect(book.phone).toBe("+2250701020304");
  });

  it("valide l'empreinte Carte Bancaire anti no-show et les additions Caisse POS (A4 & A5)", () => {
    const card = putCardGuaranteeSettingsBodySchema.parse({
      cardPaymentsEnabled: true,
      cardHoldOnlyEnabled: true,
      cardProvider: "paystack_byok",
    });
    expect(card.cardHoldOnlyEnabled).toBe(true);

    const bill = recordStaffPosBillBodySchema.parse({
      amountXof: "48500",
      paymentChannel: "card",
      completeReservation: true,
    });
    expect(bill.amountXof).toBe(48500);

    const webhook = posInboundWebhookPayloadSchema.parse({
      ticketRef: "POS-2026-00981",
      amountXof: 62000,
      tableLabel: "T4",
      paymentChannel: "mobile_money",
    });
    expect(webhook.ticketRef).toBe("POS-2026-00981");
  });
});
