import {
  createMenuItemBodySchema,
  createPublicEventBookingBodySchema,
  createWalkInBodySchema,
  liveServiceSnapshotSchema,
} from "@ros/contracts";
import { describe, expect, it } from "vitest";
import { formatXofPrice } from "../../src/components/PublicDigitalMenuView";
import { buildPublicDigitalMenuUrl } from "../../src/lib/digital-menu-engine";

describe("Vague 4 — Carte QR, Événements Mobile Money & Mode Salle Live Service", () => {
  it("construit l'URL publique de la carte digitale QR et formate les montants FCFA", () => {
    const url = buildPublicDigitalMenuUrl("le-lagoon-cocody");
    expect(url).toContain("/r/le-lagoon-cocody/carte");

    expect(formatXofPrice(0)).toBe("Offert");
    expect(formatXofPrice(14500)).toMatch(/14\s*500 FCFA/);
  });

  it("valide les contrats du Mode Salle Live Service ouverts à toutes les formules", () => {
    const walkIn = createWalkInBodySchema.safeParse({
      partySize: 4,
      guestName: "Passage Terrasse",
      durationMinutes: 90,
    });
    expect(walkIn.success).toBe(true);

    const snapshot = liveServiceSnapshotSchema.safeParse({
      restaurant: {
        id: "11111111-2222-4333-8444-555555555555",
        name: "Le Lagoon Cocody",
        slug: "le-lagoon-cocody",
        timezone: "Africa/Abidjan",
      },
      localDate: "2026-12-29",
      nowIso: "2026-12-29T19:30:00.000Z",
      kpis: {
        seatedGuests: 12,
        seatedTables: 3,
        freeTables: 8,
        upcomingArrivals: 5,
        vipOrAllergyAlerts: 2,
        waitingListCount: 1,
      },
      zones: [
        {
          id: "22222222-2222-4333-8444-555555555555",
          name: "Terrasse Lagune",
          planWidth: 1000,
          planHeight: 620,
        },
      ],
      tables: [
        {
          id: "33333333-2222-4333-8444-555555555555",
          zoneId: "22222222-2222-4333-8444-555555555555",
          zoneName: "Terrasse Lagune",
          label: "T1",
          minCapacity: 2,
          maxCapacity: 4,
          shape: "round",
          posX: 80,
          posY: 80,
          width: 140,
          height: 96,
          liveStatus: "seated",
          elapsedSeatedMinutes: 34,
          activeReservationId: "44444444-2222-4333-8444-555555555555",
          blockReason: null,
        },
      ],
      reservations: [
        {
          id: "44444444-2222-4333-8444-555555555555",
          publicReference: "ROS-8K3P9W2Q",
          version: 2,
          state: "seated",
          source: "public",
          partySize: 4,
          serviceName: "Dîner",
          startsAt: "2026-12-29T19:00:00.000Z",
          endsAt: "2026-12-29T20:30:00.000Z",
          guestName: "Awa Koné",
          guestPhone: "+2250701020304",
          crmTags: ["vip", "allergies"],
          dietaryNotes: "Allergie arachide",
          notes: null,
          tableIds: ["33333333-2222-4333-8444-555555555555"],
          tableLabels: ["T1"],
          depositState: "paid",
          depositAmountXof: 20000,
          preorderItemsCount: 2,
          preorderSummary: "2× Bar braisé entier",
          eventTicketCode: "EVT-9M4N7P2K",
          eventTitle: "Soirée Acoustique Lagune",
          eventTicketState: "checked_in",
        },
      ],
      permissions: {
        canSeatAndCheckIn: true,
        canCreateWalkIn: true,
      },
    });
    expect(snapshot.success).toBe(true);
  });

  it("rejette les prix négatifs ou numéros invalides sur la billetterie Mobile Money", () => {
    expect(
      createMenuItemBodySchema.safeParse({
        categoryId: "11111111-2222-4333-8444-555555555555",
        nameFr: "Plat invalide",
        priceXof: -500,
      }).success,
    ).toBe(false);

    expect(
      createPublicEventBookingBodySchema.safeParse({
        seatsCount: 2,
        name: "Awa Koné",
        phone: "numero-invalide",
        paymentMethod: "wave",
      }).success,
    ).toBe(false);
  });
});
