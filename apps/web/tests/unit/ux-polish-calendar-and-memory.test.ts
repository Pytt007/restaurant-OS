import { liveFloorTableItemSchema } from "@ros/contracts";
import { describe, expect, it } from "vitest";
import {
  GUEST_CONTACT_MEMORY_KEY,
  buildGoogleCalendarUrl,
  buildReservationIcsContent,
  loadSavedGuestContact,
  persistOrClearGuestContact,
} from "../../src/lib/guest-calendar-and-memory";

describe("Pack Finition UX 10/10 — Calendrier .ics/Google, Se souvenir de moi & Libre jusqu'à HH:MM", () => {
  it("génère une invitation .ics RFC 5545 et un lien Google Calendar sans aucun jeton privé (DEC-069)", () => {
    const ics = buildReservationIcsContent(
      {
        reference: "ROS-7K9P2M4Q",
        restaurantName: "Le Lagon d'Ébène",
        startsAtIso: "2026-12-31T20:00:00.000Z",
        endsAtIso: "2026-12-31T21:30:00.000Z",
        partySize: 4,
        serviceName: "Dîner",
        locale: "fr",
      },
      new Date("2026-12-31T14:00:00.000Z"),
    );

    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("DTSTART:20261231T200000Z");
    expect(ics).toContain("DTEND:20261231T213000Z");
    expect(ics).toContain("ROS-7K9P2M4Q");
    expect(ics).toContain("TRIGGER:-PT2H");
    expect(ics).not.toContain("#token=");

    const gcal = buildGoogleCalendarUrl({
      reference: "ROS-7K9P2M4Q",
      restaurantName: "Le Lagon d'Ébène",
      startsAtIso: "2026-12-31T20:00:00.000Z",
      endsAtIso: "2026-12-31T21:30:00.000Z",
      partySize: 4,
      serviceName: "Dîner",
      locale: "en",
    });
    expect(gcal).toContain("https://calendar.google.com/calendar/render?");
    expect(gcal).toContain("20261231T200000Z%2F20261231T213000Z");
    expect(gcal).toContain("ROS-7K9P2M4Q");
    expect(gcal).not.toContain("token");
  });

  it("mémorise et efface proprement les coordonnées opt-in du convive", () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    expect(loadSavedGuestContact(mockStorage)).toBeNull();

    persistOrClearGuestContact(
      true,
      {
        name: "  Awa Koné  ",
        phone: " +2250701020304 ",
        email: "awa@example.ci",
      },
      mockStorage,
    );
    expect(store.has(GUEST_CONTACT_MEMORY_KEY)).toBe(true);
    expect(loadSavedGuestContact(mockStorage)).toEqual({
      name: "Awa Koné",
      phone: "+2250701020304",
      email: "awa@example.ci",
    });

    persistOrClearGuestContact(
      false,
      { name: "Awa Koné", phone: "+2250701020304", email: "" },
      mockStorage,
    );
    expect(loadSavedGuestContact(mockStorage)).toBeNull();
  });

  it("accepte nextReservationAt et nextReservationPartySize sur les tables du Live Service", () => {
    const parsed = liveFloorTableItemSchema.safeParse({
      id: "33333333-2222-4333-8444-555555555555",
      zoneId: "22222222-2222-4333-8444-555555555555",
      zoneName: "Terrasse",
      label: "T4",
      minCapacity: 2,
      maxCapacity: 4,
      shape: "rect",
      posX: 120,
      posY: 140,
      width: 150,
      height: 96,
      liveStatus: "free",
      elapsedSeatedMinutes: null,
      activeReservationId: null,
      blockReason: null,
      nextReservationAt: "2026-12-31T21:15:00.000Z",
      nextReservationPartySize: 4,
    });
    expect(parsed.success).toBe(true);
  });
});
