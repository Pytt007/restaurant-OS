import { describe, expect, it } from "vitest";
import {
  groupConsolidatedOverviewDtoSchema,
  putSmartReviewSettingsBodySchema,
  staffReviewActionBodySchema,
  submitPublicGuestReviewBodySchema,
} from "../src";

describe("@ros/contracts — Lot 19 (Vague 6 : Filtre Satisfaction IA & Dashboard Groupe)", () => {
  it("valide la soumission publique d'un avis client 1–5 étoiles et les réglages du filtre Google", () => {
    const valid = submitPublicGuestReviewBodySchema.parse({
      reservationReference: "ROS-AB12CD34",
      guestName: "Awa Koné",
      guestEmail: "awa@example.ci",
      rating: 5,
      foodRating: 5,
      serviceRating: 4,
      ambianceRating: 5,
      comment: "Cuisine excellente et accueil chaleureux !",
    });
    expect(valid.rating).toBe(5);

    const cfg = putSmartReviewSettingsBodySchema.parse({
      googleReviewEnabled: true,
      googleReviewUrl: "https://g.page/r/exemple-resto/review",
      googleReviewDelayHours: 2,
      reviewFilterEnabled: true,
      reviewFilterMinStars: 4,
    });
    expect(cfg.reviewFilterMinStars).toBe(4);

    const act = staffReviewActionBodySchema.parse({
      action: "send_reply",
      replyText: "Merci infiniment pour votre retour !",
      sendEmailToGuest: true,
      markResolved: true,
    });
    expect(act.action).toBe("send_reply");
  });

  it("valide la vue consolidée Multi-établissements (Groupe & Hôtels)", () => {
    const parsed = groupConsolidatedOverviewDtoSchema.parse({
      period: "30d",
      generatedAt: new Date().toISOString(),
      totals: {
        venuesCount: 2,
        todayBookings: 18,
        todayCovers: 62,
        periodBookings: 420,
        periodCovers: 1510,
        noShowCount: 12,
        noShowRatePct: 2.9,
        posRevenueXof: 18500000,
        depositsCollectedXof: 3400000,
        crmCustomersCount: 890,
        averageRating: 4.8,
        reviewsCount: 95,
        privateAlertsOpenCount: 1,
      },
      venues: [],
      crossVenueGuests: [
        {
          identityKey: "phone:+2250701020304",
          displayName: "Kouadio Marc",
          contactMasked: "+225••••0304",
          venuesCount: 2,
          venueNames: ["Le Maquis Cocody", "Beach Club Assinie"],
          totalVisitsAcrossGroup: 9,
          totalSpendAcrossGroupXof: 485000,
          isVipTagged: true,
        },
      ],
    });
    expect(parsed.crossVenueGuests[0]?.venuesCount).toBe(2);
  });
});
