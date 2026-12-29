import { describe, expect, it } from "vitest";
import {
  aggregateCrossVenueGuests,
  computeGroupTotals,
} from "../../src/lib/group-dashboard-engine";
import {
  buildDeterministicAiReviewReply,
  evaluateSmartReviewRouting,
} from "../../src/lib/smart-reviews-engine";

describe("Vague 6 — Filtre Intelligent de Satisfaction 1–5 ★ & Réponses IA", () => {
  it("intercepte en privé les notes 1–3 ★ et redirige 4–5 ★ vers Google Maps", () => {
    const low = evaluateSmartReviewRouting({
      rating: 2,
      reviewFilterEnabled: true,
      reviewFilterMinStars: 4,
      googleReviewUrl: "https://g.page/r/maquis-chic/review",
    });
    expect(low.shouldRedirectToGoogle).toBe(false);
    expect(low.isPrivateRecoveryAlert).toBe(true);
    expect(low.targetGoogleUrl).toBeNull();

    const high = evaluateSmartReviewRouting({
      rating: 5,
      reviewFilterEnabled: true,
      reviewFilterMinStars: 4,
      googleReviewUrl: "https://g.page/r/maquis-chic/review",
    });
    expect(high.shouldRedirectToGoogle).toBe(true);
    expect(high.isPrivateRecoveryAlert).toBe(false);
    expect(high.targetGoogleUrl).toBe("https://g.page/r/maquis-chic/review");
  });

  it("génère une réponse IA contextuelle bilingue adaptée aux 5★ comme aux rattrapages 1–2★", () => {
    const praise = buildDeterministicAiReviewReply({
      restaurantName: "Le Maquis Chic",
      guestName: "Awa Koné",
      rating: 5,
      foodRating: 5,
      comment: "Plat délicieux et super ambiance !",
      locale: "fr",
    });
    expect(praise).toContain("Bonjour Awa");
    expect(praise).toContain("Chef");
    expect(praise).toContain("Le Maquis Chic");
    expect(praise).not.toContain("DJI");

    const recovery = buildDeterministicAiReviewReply({
      restaurantName: "Lagoon Rooftop",
      guestName: "Marc Kouadio",
      rating: 2,
      serviceRating: 1,
      comment: "Too much wait at the entrance",
      locale: "en",
    });
    expect(recovery).toContain("Dear Marc");
    expect(recovery).toContain("wait");
    expect(recovery).toContain("Lagoon Rooftop");
    expect(recovery).not.toContain("DJI");
  });
});

describe("Vague 6 — Dashboard Consolidé Multi-Établissements & VIP Groupe", () => {
  it("consolide les KPI multi-lieux et identifie les clients fréquentant >= 2 établissements", () => {
    const totals = computeGroupTotals([
      {
        restaurantId: "11111111-1111-4111-8111-111111111111",
        organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        slug: "maquis-cocody",
        name: "Le Maquis Cocody",
        timezone: "Africa/Abidjan",
        planCode: "premium",
        status: "active",
        roleCode: "owner",
        todayBookings: 10,
        todayCovers: 34,
        periodBookings: 200,
        periodCovers: 710,
        noShowCount: 6,
        noShowRatePct: 3,
        posRevenueXof: 9500000,
        depositsCollectedXof: 1200000,
        averageTicketXof: 47500,
        crmCustomersCount: 410,
        averageRating: 4.8,
        reviewsCount: 50,
        privateAlertsOpenCount: 1,
      },
      {
        restaurantId: "22222222-2222-4222-8222-222222222222",
        organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        slug: "beach-assinie",
        name: "Beach Club Assinie",
        timezone: "Africa/Abidjan",
        planCode: "premium",
        status: "active",
        roleCode: "owner",
        todayBookings: 8,
        todayCovers: 28,
        periodBookings: 100,
        periodCovers: 390,
        noShowCount: 6,
        noShowRatePct: 6,
        posRevenueXof: 12000000,
        depositsCollectedXof: 3500000,
        averageTicketXof: 120000,
        crmCustomersCount: 280,
        averageRating: 4.6,
        reviewsCount: 50,
        privateAlertsOpenCount: 0,
      },
    ]);

    expect(totals.venuesCount).toBe(2);
    expect(totals.periodCovers).toBe(1100);
    expect(totals.posRevenueXof).toBe(21500000);
    expect(totals.noShowRatePct).toBe(4);
    expect(totals.averageRating).toBe(4.7);

    const crossGuests = aggregateCrossVenueGuests([
      {
        venueId: "v1",
        venueName: "Le Maquis Cocody",
        name: "Awa Koné",
        phoneE164: "+2250701020304",
        emailNormalized: null,
        isVip: true,
        visitsCount: 5,
        spendXof: 280000,
      },
      {
        venueId: "v2",
        venueName: "Beach Club Assinie",
        name: "Awa Koné",
        phoneE164: "+2250701020304",
        emailNormalized: null,
        isVip: false,
        visitsCount: 3,
        spendXof: 410000,
      },
      {
        venueId: "v1",
        venueName: "Le Maquis Cocody",
        name: "Client Unique Lieu",
        phoneE164: "+2250500112233",
        emailNormalized: null,
        isVip: true,
        visitsCount: 8,
        spendXof: 500000,
      },
    ]);

    expect(crossGuests).toHaveLength(1);
    expect(crossGuests[0]?.displayName).toBe("Awa Koné");
    expect(crossGuests[0]?.venuesCount).toBe(2);
    expect(crossGuests[0]?.totalVisitsAcrossGroup).toBe(8);
    expect(crossGuests[0]?.totalSpendAcrossGroupXof).toBe(690000);
    expect(crossGuests[0]?.isVipTagged).toBe(true);
  });
});
