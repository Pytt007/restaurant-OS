import { describe, expect, it } from "vitest";
import {
  CardGuaranteeGateway,
  HttpByokSmsProvider,
  LocalSmsSimulator,
} from "../src";

describe("@ros/providers — Vague 5 SMS Gateway BYOK & Card Hold Guarantee", () => {
  it("simule l'envoi SMS localement à 0 FCFA et valide la passerelle HTTP BYOK", async () => {
    const sim = new LocalSmsSimulator();
    const res = await sim.sendSms({
      idempotencyKey: "sms-1",
      toPhoneE164: "+2250701020304",
      senderId: "DJIDEDI",
      textBody: "Rappel réservation ce soir à 20h00",
    });
    expect(res.status).toBe("simulated");
    expect(sim.sent).toHaveLength(1);

    const byok = new HttpByokSmsProvider({
      apiUrl: "https://sms.exemple.ci/v1/send",
      apiKey: "test-sms-key",
      fetchImpl: async () =>
        new Response(JSON.stringify({ messageId: "msg-ci-991" }), { status: 200 }),
    });
    const liveRes = await byok.sendSms({
      idempotencyKey: "sms-2",
      toPhoneE164: "+2250701020304",
      textBody: "Confirmation table VIP",
    });
    expect(liveRes).toEqual({
      status: "sent",
      providerRef: "msg-ci-991",
    });
  });

  it("initialise une empreinte Carte Bancaire Visa/Mastercard à 0 débité en mode holdOnly", async () => {
    const cardSim = new CardGuaranteeGateway({ mode: "simulator" });
    const hold = await cardSim.initiateCardGuarantee({
      idempotencyKey: "card-1",
      orderReference: "DEP-8K4P9W2Q",
      amountXof: 30000,
      holdOnly: true,
      successUrl: "http://localhost:3000/ok",
      cancelUrl: "http://localhost:3000/cancel",
    });
    expect(hold.state).toBe("authorized_hold");
    expect(hold.provider).toBe("card_simulator");
  });
});
