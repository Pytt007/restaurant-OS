import { describe, expect, it } from "vitest";
import {
  rescheduleReservationBodySchema,
  updateReservationBodySchema,
} from "@ros/contracts";
import { renderNotificationTemplate } from "@ros/domain";
import { reservationActionLabel } from "../../src/components/l06/reservation-format";
import {
  extractInvitationToken,
  sanitizeRelativeNextPath,
} from "../../src/lib/invitation-client";
import {
  extractDetailedApiErrorMessage,
  validatePhoneInputFr,
} from "../../src/lib/phone-validation";
import {
  ReservationEngineError,
  resolveMatchingServiceWindows,
} from "../../src/lib/reservation-engine";

describe("UAT Final P0/P1 — Helpers sécurité invitations, téléphone +225/international & chevauchement de services", () => {
  describe("P0-2 — Sécurité redirection ?next= et extraction de jeton", () => {
    it("autorise uniquement les chemins relatifs internes et rejette tout open-redirect", () => {
      expect(sanitizeRelativeNextPath("/invitations/rejoindre", "/app")).toBe(
        "/invitations/rejoindre",
      );
      expect(sanitizeRelativeNextPath("/app/reservations?state=pending", "/app")).toBe(
        "/app/reservations?state=pending",
      );
      expect(sanitizeRelativeNextPath("//evil.example/steal", "/app")).toBe("/app");
      expect(sanitizeRelativeNextPath("https://evil.example", "/app")).toBe("/app");
      expect(sanitizeRelativeNextPath("javascript:alert(1)", "/app")).toBe("/app");
      expect(sanitizeRelativeNextPath("/\\evil.example", "/app")).toBe("/app");
      expect(sanitizeRelativeNextPath("/invitations/rejoindre\r\nSet-Cookie:a=b", "/app")).toBe(
        "/app",
      );
      expect(sanitizeRelativeNextPath(null, "/app")).toBe("/app");
    });

    it("extrait proprement un jeton depuis un fragment #token=, un chemin /invitations/ ou un jeton brut", () => {
      const sample = "a".repeat(64);
      expect(extractInvitationToken(`#token=${sample}`)).toBe(sample);
      expect(
        extractInvitationToken(`https://app.example.ci/invitations/rejoindre#token=${sample}`),
      ).toBe(sample);
      expect(extractInvitationToken(`/invitations/${sample}`)).toBe(sample);
      expect(extractInvitationToken(sample)).toBe(sample);
      expect(extractInvitationToken("/invitations/rejoindre")).toBeNull();
      expect(extractInvitationToken("court")).toBeNull();
    });
  });

  describe("P1-4 — Validation téléphone contextualisée (+225 & international E.164)", () => {
    it("accepte les numéros ivoiriens et internationaux valides (avec ou sans espaces/tirets)", () => {
      expect(validatePhoneInputFr("+2250701020304")).toEqual({
        valid: true,
        normalized: "+2250701020304",
      });
      expect(validatePhoneInputFr("+225 07 01 02 03 04")).toEqual({
        valid: true,
        normalized: "+2250701020304",
      });
      expect(validatePhoneInputFr("+33 6 12 34 56 78")).toEqual({
        valid: true,
        normalized: "+33612345678",
      });
      expect(validatePhoneInputFr("+221-77-123-45-67")).toEqual({
        valid: true,
        normalized: "+221771234567",
      });
      expect(validatePhoneInputFr("+1 (415) 555-2671")).toEqual({
        valid: true,
        normalized: "+14155552671",
      });
    });

    it("explique clairement le préfixe +225 pour les formats locaux ivoiriens et le préfixe 00", () => {
      const localCi = validatePhoneInputFr("07 01 02 03 04");
      expect(localCi.valid).toBe(false);
      if (!localCi.valid) {
        expect(localCi.message).toContain("+225");
        expect(localCi.suggestion).toBe("+2250701020304");
      }

      const prefix00 = validatePhoneInputFr("002250701020304");
      expect(prefix00.valid).toBe(false);
      if (!prefix00.valid) {
        expect(prefix00.message).toContain("00");
        expect(prefix00.suggestion).toBe("+2250701020304");
      }

      const missingPlus = validatePhoneInputFr("2250701020304");
      expect(missingPlus.valid).toBe(false);
      if (!missingPlus.valid) {
        expect(missingPlus.message).toContain("+");
        expect(missingPlus.suggestion).toBe("+2250701020304");
      }
    });

    it("restitue les détails champ par champ des erreurs API INVALID_INPUT", () => {
      const msg = extractDetailedApiErrorMessage(
        {
          code: "INVALID_INPUT",
          message: "Requête invalide.",
          details: [{ field: "phone", reason: "Numéro de téléphone international requis (+225…)." }],
        },
        "Fallback",
      );
      expect(msg).toContain("+225");
      expect(msg).not.toBe("Requête invalide.");
    });
  });

  describe("P1-3 — Fenêtres de services qui se chevauchent", () => {
    const schedules = [
      {
        id: "svc-diner",
        weekday: 5, // Vendredi
        serviceName: "Dîner",
        localStart: "18:30",
        localEnd: "23:00",
        durationMinutes: 120,
        slotStepMinutes: 15,
        isActive: true,
      },
      {
        id: "svc-lounge",
        weekday: 5, // Vendredi (traverse minuit)
        serviceName: "Soirée Lounge",
        localStart: "22:00",
        localEnd: "01:00",
        durationMinutes: 90,
        slotStepMinutes: 15,
        isActive: true,
      },
    ] as const;
    // 2026-12-04 est un vendredi (UTC = Africa/Abidjan)
    const nowUtc = new Date("2026-12-01T12:00:00.000Z");

    it("sélectionne Soirée Lounge à 22:00 même si Dîner (120 min) dépasse 23:00", () => {
      const wins = resolveMatchingServiceWindows({
        startsAtUtc: new Date("2026-12-04T22:00:00.000Z"),
        timeZone: "Africa/Abidjan",
        nowUtc,
        schedules,
        exceptions: [],
      });
      expect(wins.map((w) => w.serviceId)).toEqual(["svc-lounge"]);
      expect(wins[0]?.durationMinutes).toBe(90);
    });

    it("sélectionne Dîner à 20:00 et Soirée Lounge après minuit à 23:30", () => {
      const diner = resolveMatchingServiceWindows({
        startsAtUtc: new Date("2026-12-04T20:00:00.000Z"),
        timeZone: "Africa/Abidjan",
        nowUtc,
        schedules,
        exceptions: [],
      });
      expect(diner.map((w) => w.serviceId)).toEqual(["svc-diner"]);

      const lateLounge = resolveMatchingServiceWindows({
        startsAtUtc: new Date("2026-12-04T23:30:00.000Z"),
        timeZone: "Africa/Abidjan",
        nowUtc,
        schedules,
        exceptions: [],
      });
      expect(lateLounge.map((w) => w.serviceId)).toEqual(["svc-lounge"]);
    });

    it("rejette toujours RES-003 si aucune fenêtre chevauchante ne couvre la durée complète", () => {
      expect(() =>
        resolveMatchingServiceWindows({
          startsAtUtc: new Date("2026-12-05T00:00:00.000Z"),
          timeZone: "Africa/Abidjan",
          nowUtc,
          schedules,
          exceptions: [],
        }),
      ).toThrowError(ReservationEngineError);
    });
  });

  describe("Finalisation UAT — Contrats replanification, traductions françaises & template notification", () => {
    it("valide rescheduleReservationBodySchema et retire startsAt de updateReservationBodySchema", () => {
      const valid = rescheduleReservationBodySchema.safeParse({
        expectedVersion: 1,
        startsAt: "2026-12-10T19:30:00.000Z",
        partySize: 4,
        reason: "Demande client par téléphone",
      });
      expect(valid.success).toBe(true);

      const missingVersion = rescheduleReservationBodySchema.safeParse({
        startsAt: "2026-12-10T19:30:00.000Z",
      });
      expect(missingVersion.success).toBe(false);

      const patchParsed = updateReservationBodySchema.safeParse({
        expectedVersion: 1,
        partySize: 3,
        startsAt: "2026-12-10T19:30:00.000Z",
      });
      expect(patchParsed.success).toBe(true);
      if (patchParsed.success) {
        expect("startsAt" in patchParsed.data).toBe(false);
      }
    });

    it("traduit tous les libellés d'actions de réservation en français sans jargon anglais", () => {
      expect(reservationActionLabel("confirm")).toBe("Confirmation");
      expect(reservationActionLabel("reject")).toBe("Refus");
      expect(reservationActionLabel("cancel")).toBe("Annulation");
      expect(reservationActionLabel("check-in")).toBe("Arrivée enregistrée");
      expect(reservationActionLabel("seat")).toBe("Placement à table");
      expect(reservationActionLabel("complete")).toBe("Clôture du service");
      expect(reservationActionLabel("no-show")).toBe("Déclaration no-show");
    });

    it("génère un e-mail local reservation_modified clair avec ancien et nouvel horaire", () => {
      const tpl = renderNotificationTemplate({
        eventType: "reservation_modified",
        restaurantName: "La Lagune",
        reference: "ROS-2026-ABCDEF",
        partySize: 4,
        serviceStartLabel: "10 déc. 2026 à 20:00",
        previousServiceStartLabel: "9 déc. 2026 à 19:00",
      });
      expect(tpl.subject).toContain("Nouvel horaire");
      expect(tpl.textBody).toContain("9 déc. 2026 à 19:00");
      expect(tpl.textBody).toContain("10 déc. 2026 à 20:00");
      expect(tpl.textBody).toContain("ROS-2026-ABCDEF");
    });
  });
});
