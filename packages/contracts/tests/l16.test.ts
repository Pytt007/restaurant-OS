import { describe, expect, it } from "vitest";
import {
  createCrmCustomerBodySchema,
  createPublicWaitlistBodySchema,
  putEngagementSettingsBodySchema,
} from "../src";

describe("@ros/contracts — Vague 1 (Waitlist, CRM enrichi & Avis Google)", () => {
  it("valide l'inscription publique sur liste d'attente avec au moins un canal de contact", () => {
    const ok = createPublicWaitlistBodySchema.safeParse({
      date: "2026-12-31",
      partySize: 4,
      preferredServiceName: "Dîner",
      preferredTimeLabel: "20h00",
      name: "Awa Koné",
      phone: "+225 07 01 02 03 04",
      source: "public",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.phone).toBe("+2250701020304");
    }

    const noContact = createPublicWaitlistBodySchema.safeParse({
      date: "2026-12-31",
      partySize: 2,
      name: "Awa Koné",
    });
    expect(noContact.success).toBe(false);
  });

  it("valide les tags CRM autorisés et les notes d'allergies alimentaires", () => {
    const ok = createCrmCustomerBodySchema.safeParse({
      name: "Kouassi Jean",
      phoneE164: "+2250700000001",
      tags: ["vip", "allergies"],
      dietaryNotes: "Allergie sévère aux arachides",
    });
    expect(ok.success).toBe(true);

    const invalidTag = createCrmCustomerBodySchema.safeParse({
      name: "Kouassi Jean",
      phoneE164: "+2250700000001",
      tags: ["unknown_tag"],
    });
    expect(invalidTag.success).toBe(false);
  });

  it("exige une URL HTTPS stricte pour le lien d'avis Google", () => {
    const ok = putEngagementSettingsBodySchema.safeParse({
      googleReviewEnabled: true,
      googleReviewUrl: "https://g.page/r/maquis-ebene/review",
      googleReviewDelayHours: 2,
    });
    expect(ok.success).toBe(true);

    const insecure = putEngagementSettingsBodySchema.safeParse({
      googleReviewEnabled: true,
      googleReviewUrl: "http://g.page/r/maquis-ebene/review",
      googleReviewDelayHours: 2,
    });
    expect(insecure.success).toBe(false);
  });
});
