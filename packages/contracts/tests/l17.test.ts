import { describe, expect, it } from "vitest";
import {
  createMenuCategoryBodySchema,
  createMenuItemBodySchema,
  createPublicEventBookingBodySchema,
  createRestaurantEventBodySchema,
  createWalkInBodySchema,
  putDigitalMenuSettingsBodySchema,
  putGuestPreorderBodySchema,
  quickCheckInCodeBodySchema,
} from "../src/l17";

describe("Contrats Vague 4 (Lot 17 — Menu QR, Événements Mobile Money & Live Service)", () => {
  it("valide une catégorie et un plat de la carte digitale avec tags alimentaires", () => {
    const cat = createMenuCategoryBodySchema.parse({
      nameFr: "Grillades & Poissons Braisés",
      nameEn: "Charcoal Grills & Fish",
      sortOrder: 1,
    });
    expect(cat.nameFr).toBe("Grillades & Poissons Braisés");
    expect(cat.isActive).toBe(true);

    const item = createMenuItemBodySchema.parse({
      categoryId: "11111111-1111-4111-8111-111111111111",
      nameFr: "Bar braisé entier & attiéké d'Abidjan",
      nameEn: "Whole grilled sea bass & Abidjan attieke",
      priceXof: "14500",
      dietaryTags: ["signature", "seafood", "gluten_free"],
    });
    expect(item.priceXof).toBe(14500);
    expect(item.dietaryTags).toEqual(["signature", "seafood", "gluten_free"]);
    expect(item.isAvailable).toBe(true);
  });

  it("valide une pré-commande client rattachée à une réservation", () => {
    const preorder = putGuestPreorderBodySchema.parse({
      items: [
        {
          menuItemId: "22222222-2222-4222-8222-222222222222",
          quantity: 2,
          guestNote: "Sauce piment à part svp",
        },
      ],
    });
    expect(preorder.items).toHaveLength(1);
    expect(preorder.items[0]?.quantity).toBe(2);

    const settings = putDigitalMenuSettingsBodySchema.parse({
      digitalMenuEnabled: true,
      preorderEnabled: true,
      menuHighlightNote: "Tous nos prix sont affichés en FCFA TTC.",
    });
    expect(settings.preorderEnabled).toBe(true);
  });

  it("valide la création d'un événement et la réservation d'un billet Mobile Money", () => {
    const ev = createRestaurantEventBodySchema.parse({
      titleFr: "Grand Brunch Lagune & Live Acoustique",
      category: "brunch",
      startsAt: "2027-01-10T11:30:00+00:00",
      endsAt: "2027-01-10T16:00:00+00:00",
      capacitySeats: 80,
      pricePerGuestXof: 25000,
      prepaymentRequired: true,
      dressCode: "Chic décontracté",
    });
    expect(ev.pricePerGuestXof).toBe(25000);
    expect(ev.capacitySeats).toBe(80);

    const booking = createPublicEventBookingBodySchema.parse({
      seatsCount: 4,
      name: "Awa Koné",
      phone: "+225 07 08 09 10 11",
      paymentMethod: "wave",
    });
    expect(booking.phone).toBe("+2250708091011");
    expect(booking.paymentMethod).toBe("wave");
  });

  it("valide un walk-in express et un check-in rapide par code ROS/EVT en Mode Salle", () => {
    const walkIn = createWalkInBodySchema.parse({
      partySize: 3,
      guestName: "Client Passage Terrasse",
    });
    expect(walkIn.partySize).toBe(3);
    expect(walkIn.durationMinutes).toBe(90);

    const scan = quickCheckInCodeBodySchema.parse({
      code: "EVT-9K3P7W2Q",
      seatImmediately: true,
    });
    expect(scan.code).toBe("EVT-9K3P7W2Q");
    expect(scan.seatImmediately).toBe(true);
  });
});
