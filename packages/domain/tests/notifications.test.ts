import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_POLICY_V42,
  buildNotificationEventKey,
  buildReminderLogicalKey,
  computeUniqueReminderSchedule,
  evaluateAttemptTransition,
  evaluateNotificationChannelPolicy,
  evaluatePreSendGuard,
  evaluateReconciliationDecision,
  maskRecipientAddress,
  redactNotificationPayload,
  renderNotificationTemplate,
} from "../src/notifications";

describe("@ros/domain — Lot 10 Notifications, Outbox & Rappel unique (NOTIF-001..007)", () => {
  const baseNow = new Date("2026-11-28T10:00:00.000Z");

  it("NOTIF-001 (DEC-033) : réservation à T+30h => rappel unique prévu à T-24h uniquement", () => {
    const startsAt = new Date(baseNow.getTime() + 30 * 60 * 60 * 1000);
    const res = computeUniqueReminderSchedule({
      startsAtUtc: startsAt,
      nowUtc: baseNow,
      reservationState: "confirmed",
      source: "public",
    });

    expect(res.eligible).toBe(true);
    if (res.eligible) {
      expect(res.reminderKind).toBe("t_minus_24h");
      expect(res.dueAtUtc.toISOString()).toBe(
        new Date(startsAt.getTime() - 24 * 60 * 60 * 1000).toISOString(),
      );
    }
  });

  it("NOTIF-001 borne exacte : réservation à exactement T+24h => T-24h immédiatement due", () => {
    const startsAt = new Date(baseNow.getTime() + 24 * 60 * 60 * 1000);
    const res = computeUniqueReminderSchedule({
      startsAtUtc: startsAt,
      nowUtc: baseNow,
      reservationState: "confirmed",
    });

    expect(res.eligible).toBe(true);
    if (res.eligible) {
      expect(res.reminderKind).toBe("t_minus_24h");
      expect(res.dueAtUtc.toISOString()).toBe(baseNow.toISOString());
    }
  });

  it("NOTIF-002 (DEC-033) : réservation à T+8h => rappel unique prévu à T-2h uniquement", () => {
    const startsAt = new Date(baseNow.getTime() + 8 * 60 * 60 * 1000);
    const res = computeUniqueReminderSchedule({
      startsAtUtc: startsAt,
      nowUtc: baseNow,
      reservationState: "confirmed",
    });

    expect(res.eligible).toBe(true);
    if (res.eligible) {
      expect(res.reminderKind).toBe("t_minus_2h");
      expect(res.dueAtUtc.toISOString()).toBe(
        new Date(startsAt.getTime() - 2 * 60 * 60 * 1000).toISOString(),
      );
    }
  });

  it("NOTIF-003 (DEC-033) : réservation à T+1h (< 2h) => aucun rappel programmé", () => {
    const startsAt = new Date(baseNow.getTime() + 60 * 60 * 1000);
    const res = computeUniqueReminderSchedule({
      startsAtUtc: startsAt,
      nowUtc: baseNow,
      reservationState: "confirmed",
    });

    expect(res).toEqual({
      eligible: false,
      reason: "too_close_to_service",
    });
  });

  it("DEC-087 : aucune planification automatique lors d'un import sauf opt-in explicite séparé", () => {
    const startsAt = new Date(baseNow.getTime() + 30 * 60 * 60 * 1000);
    const blocked = computeUniqueReminderSchedule({
      startsAtUtc: startsAt,
      nowUtc: baseNow,
      reservationState: "confirmed",
      source: "imported",
    });
    expect(blocked).toEqual({
      eligible: false,
      reason: "import_auto_notifications_disabled",
    });

    const explicit = computeUniqueReminderSchedule({
      startsAtUtc: startsAt,
      nowUtc: baseNow,
      reservationState: "confirmed",
      source: "imported",
      explicitImportOptIn: true,
    });
    expect(explicit.eligible).toBe(true);
  });

  it("NOTIF-004 (DEC-054, DEC-055, DEC-072) : max 3 tentatives initiale incluse (+5min puis +15min après retry 1) puis arrêt", () => {
    const serviceStart = new Date("2026-11-29T19:00:00.000Z");

    // Tentative 1 -> échec confirmé => retry 1 à +5min
    const t1 = new Date("2026-11-28T19:00:00.000Z");
    const d1 = evaluateAttemptTransition({
      previousAttempts: 0,
      outcome: "failed_confirmed",
      nowUtc: t1,
      stopAfterAtUtc: serviceStart,
    });
    expect(d1.attemptNumber).toBe(1);
    expect(d1.nextOutboxState).toBe("retry_scheduled");
    expect(d1.nextDueAtUtc?.toISOString()).toBe("2026-11-28T19:05:00.000Z");

    // Tentative 2 (retry 1 à +5min) -> échec confirmé => retry 2 à +15min APRÈS retry 1 (19:20)
    const t2 = new Date("2026-11-28T19:05:00.000Z");
    const d2 = evaluateAttemptTransition({
      previousAttempts: 1,
      outcome: "failed_confirmed",
      nowUtc: t2,
      stopAfterAtUtc: serviceStart,
    });
    expect(d2.attemptNumber).toBe(2);
    expect(d2.nextOutboxState).toBe("retry_scheduled");
    expect(d2.nextDueAtUtc?.toISOString()).toBe("2026-11-28T19:20:00.000Z");

    // Tentative 3 (retry 2) -> échec confirmé => arrêt définitif failed_exhausted
    const t3 = new Date("2026-11-28T19:20:00.000Z");
    const d3 = evaluateAttemptTransition({
      previousAttempts: 2,
      outcome: "failed_confirmed",
      nowUtc: t3,
      stopAfterAtUtc: serviceStart,
    });
    expect(d3.attemptNumber).toBe(3);
    expect(d3.nextOutboxState).toBe("failed_exhausted");
    expect(d3.nextReminderState).toBe("failed_exhausted");
    expect(d3.nextDueAtUtc).toBeNull();
    expect(d3.isTechnicalIncident).toBe(true);
  });

  it("DEC-055 / DEC-072 : stop strict au début du service (aucun retry programmé >= service_start)", () => {
    const serviceStart = new Date("2026-11-28T19:00:00.000Z");
    // Tentative 1 échoue à 18:57 => +5min serait 19:02 >= serviceStart => stoppé immédiatement
    const d1 = evaluateAttemptTransition({
      previousAttempts: 0,
      outcome: "failed_confirmed",
      nowUtc: new Date("2026-11-28T18:57:00.000Z"),
      stopAfterAtUtc: serviceStart,
    });
    expect(d1.nextOutboxState).toBe("canceled");
    expect(d1.nextReminderState).toBe("skipped_past_service");
    expect(d1.stoppedByServiceStart).toBe(true);
    expect(d1.nextDueAtUtc).toBeNull();

    // Garde pré-envoi exactement à l'heure de début du service
    const guard = evaluatePreSendGuard({
      eventType: "reservation_reminder",
      channel: "email",
      recipientAddress: "client@example.com",
      nowUtc: serviceStart,
      stopAfterAtUtc: serviceStart,
      reservationState: "confirmed",
    });
    expect(guard.proceed).toBe(false);
    if (!guard.proceed) {
      expect(guard.reason).toBe("past_service_start");
      expect(guard.nextReminderState).toBe("skipped_past_service");
    }
  });

  it("NOTIF-005 (DEC-056) : timeout fournisseur incertain => uncertain_reconcile et JAMAIS de retry aveugle", () => {
    const serviceStart = new Date("2026-11-29T19:00:00.000Z");
    const d = evaluateAttemptTransition({
      previousAttempts: 0,
      outcome: "uncertain_timeout",
      nowUtc: baseNow,
      stopAfterAtUtc: serviceStart,
    });
    expect(d.nextOutboxState).toBe("uncertain_reconcile");
    expect(d.requiresReconciliation).toBe(true);
    expect(d.nextDueAtUtc).toBeNull();

    // Rapprochement toujours incertain => aucun retry aveugle
    const recStillUncertain = evaluateReconciliationDecision({
      attemptsUsed: 1,
      reconciliationChecksSoFar: 0,
      providerStatus: "uncertain",
      nowUtc: new Date(baseNow.getTime() + 60_000),
      stopAfterAtUtc: serviceStart,
    });
    expect(recStillUncertain.nextOutboxState).toBe("uncertain_reconcile");
    expect(recStillUncertain.blindRetryPrevented).toBe(true);
    expect(recStillUncertain.nextDueAtUtc).toBeNull();

    // Après 3 rapprochements impossibles => dead_letter sans jamais relancer l'envoi
    const recDeadLetter = evaluateReconciliationDecision({
      attemptsUsed: 1,
      reconciliationChecksSoFar: NOTIFICATION_POLICY_V42.maxReconciliationChecksBeforeDeadLetter - 1,
      providerStatus: "provider_unavailable",
      nowUtc: new Date(baseNow.getTime() + 180_000),
      stopAfterAtUtc: serviceStart,
    });
    expect(recDeadLetter.nextOutboxState).toBe("dead_letter");
    expect(recDeadLetter.movedToDeadLetter).toBe(true);
    expect(recDeadLetter.blindRetryPrevented).toBe(true);

    // Si le fournisseur confirme `delivered` => terminé sans doublon
    const recDelivered = evaluateReconciliationDecision({
      attemptsUsed: 1,
      reconciliationChecksSoFar: 0,
      providerStatus: "delivered",
      nowUtc: new Date(baseNow.getTime() + 60_000),
      stopAfterAtUtc: serviceStart,
    });
    expect(recDelivered.nextOutboxState).toBe("delivered");
    expect(recDelivered.nextReminderState).toBe("sent");

    // Si le fournisseur confirme `failed_confirmed` => planifie retry 1 (+5min)
    const recFailed = evaluateReconciliationDecision({
      attemptsUsed: 1,
      reconciliationChecksSoFar: 0,
      providerStatus: "failed_confirmed",
      nowUtc: new Date("2026-11-28T10:02:00.000Z"),
      stopAfterAtUtc: serviceStart,
    });
    expect(recFailed.nextOutboxState).toBe("retry_scheduled");
    expect(recFailed.nextDueAtUtc?.toISOString()).toBe("2026-11-28T10:07:00.000Z");
  });

  it("NOTIF-006 : réservation annulée, refusée ou expirée stoppe toute tentative de rappel", () => {
    const serviceStart = new Date("2026-11-29T19:00:00.000Z");
    for (const state of ["canceled", "rejected", "expired", "pending"] as const) {
      const guard = evaluatePreSendGuard({
        eventType: "reservation_reminder",
        channel: "email",
        recipientAddress: "client@example.com",
        nowUtc: baseNow,
        stopAfterAtUtc: serviceStart,
        reservationState: state,
      });
      expect(guard.proceed).toBe(false);
      if (!guard.proceed) {
        expect(guard.reason).toBe("reservation_canceled_or_invalid");
        expect(guard.nextOutboxState).toBe("canceled");
      }
    }
  });

  it("DEC-071 : WhatsApp désactivé par défaut et aucun fallback payant automatique", () => {
    expect(NOTIFICATION_POLICY_V42.whatsappEnabledByDefault).toBe(false);
    expect(NOTIFICATION_POLICY_V42.allowAutomaticPaidFallback).toBe(false);

    const wa = evaluateNotificationChannelPolicy({ channel: "whatsapp" });
    expect(wa.allowed).toBe(false);
    if (!wa.allowed) {
      expect(wa.code).toBe("WHATSAPP_DISABLED_BY_DEFAULT");
    }

    const email = evaluateNotificationChannelPolicy({ channel: "email" });
    expect(email).toEqual({ allowed: true, channel: "email" });
  });

  it("expurge systématiquement tous les secrets/jetons et génère tous les modèles V4.2 §7 sans fuite", () => {
    const secretToken = "raw-secret-token-9999999999abcdef";
    const redacted = redactNotificationPayload({
      reference: "ROS-AB12CD34",
      privateToken: secretToken,
      nested: {
        privateLink: `https://ros.local/reservations/ROS-AB12CD34#token=${secretToken}`,
        note: `Voir https://ros.local/r#token=${secretToken}`,
        api_key: "super-secret",
      },
    });
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain(secretToken);
    expect(serialized).not.toContain("super-secret");
    expect(serialized).toContain("[REDACTED]");

    expect(maskRecipientAddress("aminata.kone@example.ci")).toBe("am***@example.ci");
    expect(buildReminderLogicalKey("11111111-1111-4111-8111-111111111111")).toBe(
      "reminder:reservation:11111111-1111-4111-8111-111111111111",
    );
    expect(
      buildNotificationEventKey({
        eventType: "reservation_confirmed",
        entityId: "11111111-1111-4111-8111-111111111111",
      }),
    ).toBe("notif:reservation_confirmed:11111111-1111-4111-8111-111111111111");

    for (const eventType of NOTIFICATION_EVENT_TYPES) {
      const rendered = renderNotificationTemplate({
        eventType,
        restaurantName: "Maquis Ébène",
        reference: "ROS-1020",
        serviceStartLabel: "28 nov. 19:00",
        partySize: 4,
        expiresAtLabel: "28 nov. 18:30",
        planCode: "PRO",
        hasSecurePrivateLink: true,
        securePrivateLink: `https://ros.local/reservations/ROS-1020#token=${secretToken}`,
      });
      expect(rendered.subject.length).toBeGreaterThan(5);
      expect(rendered.textBody.length).toBeGreaterThan(10);
      expect(rendered.htmlBody).toContain("<!DOCTYPE html>");
      expect(rendered.htmlBody).toContain("#181411");
      expect(rendered.htmlBody).toContain("#FF8604");
      expect(rendered.redactedPreview).not.toContain(secretToken);
    }
  });

  it("formate les dates ISO en français lisible et échappe strictement le HTML dans htmlBody", () => {
    const rendered = renderNotificationTemplate({
      eventType: "reservation_confirmed",
      restaurantName: `Cyborga <script>alert("xss")</script>`,
      reference: "ROS-B65UKHS3",
      serviceStartLabel: "2026-12-29T20:00:00.000Z",
      timezone: "Africa/Abidjan",
      partySize: 2,
      publicBookingUrl: "https://app.restaurant-os.example/r/cyborga",
      hasSecurePrivateLink: true,
    });

    expect(rendered.textBody).not.toContain("T20:00:00.000Z");
    expect(rendered.textBody).toContain("20h00");
    expect(rendered.textBody).toContain("29");
    expect(rendered.htmlBody).toContain("20h00");
    expect(rendered.htmlBody).toContain("Abidjan");
    expect(rendered.htmlBody).toContain("ROS-B65UKHS3");
    expect(rendered.htmlBody).toContain("2 personnes");
    expect(rendered.htmlBody).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(rendered.htmlBody).not.toContain("<script>");
  });

  it("affiche le logo du restaurant dans l'en-tête e-mail si URL HTTP(S) valide et retombe sur le monogramme sinon", () => {
    const withLogo = renderNotificationTemplate({
      eventType: "reservation_confirmed",
      restaurantName: "Maquis Ébène",
      brandLogoUrl: "https://app.djidedi.com/api/v1/public/restaurants/maquis-ebene/logo?v=1730000000",
      reference: "ROS-LOGO01",
      serviceStartLabel: "2026-12-29T20:00:00.000Z",
      timezone: "Africa/Abidjan",
      partySize: 4,
    });
    expect(withLogo.htmlBody).toContain(
      '<img src="https://app.djidedi.com/api/v1/public/restaurants/maquis-ebene/logo?v=1730000000"',
    );

    const unsafeLogo = renderNotificationTemplate({
      eventType: "reservation_confirmed",
      restaurantName: "Maquis Ébène",
      brandLogoUrl: "javascript:alert(1)",
      reference: "ROS-LOGO02",
      serviceStartLabel: "2026-12-29T20:00:00.000Z",
      timezone: "Africa/Abidjan",
      partySize: 4,
    });
    expect(unsafeLogo.htmlBody).not.toContain("javascript:alert");
    expect(unsafeLogo.htmlBody).not.toContain("<img ");
    expect(unsafeLogo.htmlBody).toContain("#FF8604");

    const platformWordmarkOnly = renderNotificationTemplate({
      eventType: "reservation_confirmed",
      restaurantName: "DJI'",
      reference: "ROS-DJI001",
      serviceStartLabel: "2026-12-29T20:00:00.000Z",
      timezone: "Africa/Abidjan",
      partySize: 2,
    });
    expect(platformWordmarkOnly.htmlBody).not.toContain('width="38" height="38"');
    expect(platformWordmarkOnly.htmlBody).toContain("DJI<span style=\"color:#FF8604;\">'</span>");
  });

  it("rend les e-mails clients en anglais complet lorsque locale='en' est demandé", () => {
    const confirmedEn = renderNotificationTemplate({
      eventType: "reservation_confirmed",
      locale: "en",
      restaurantName: "Maquis Ébène",
      reference: "ROS-EN001",
      serviceStartLabel: "2026-12-29T20:00:00.000Z",
      timezone: "Africa/Abidjan",
      partySize: 3,
      publicBookingUrl: "https://app.djidedi.com/r/maquis-ebene",
    });

    expect(confirmedEn.subject).toContain("Booking confirmed");
    expect(confirmedEn.textBody).toContain("3 guests");
    expect(confirmedEn.htmlBody).toContain('<html lang="en">');
    expect(confirmedEn.htmlBody).toContain("Your table is confirmed!");
    expect(confirmedEn.htmlBody).toContain("Powered by");
    expect(confirmedEn.htmlBody).toContain("20:00");

    const modifiedEn = renderNotificationTemplate({
      eventType: "reservation_modified",
      locale: "en",
      restaurantName: "Maquis Ébène",
      reference: "ROS-EN002",
      previousServiceStartLabel: "2026-12-29T19:00:00.000Z",
      serviceStartLabel: "2026-12-29T20:30:00.000Z",
      timezone: "Africa/Abidjan",
      partySize: 2,
    });
    expect(modifiedEn.subject).toContain("Updated time for your booking");
    expect(modifiedEn.htmlBody).toContain("Previous slot:");
  });

  it("génère les e-mails Vague 1 (liste d'attente & avis Google post-visite) en FR et EN", () => {
    const wlJoined = renderNotificationTemplate({
      eventType: "waitlist_joined",
      restaurantName: "Maquis Ébène",
      reference: "WL-AB12CD34",
      serviceStartLabel: "2026-12-30",
      waitlistPreferredWindow: "Dîner · 20h00",
      partySize: 4,
    });
    expect(wlJoined.subject).toContain("Inscription sur la liste d'attente");
    expect(wlJoined.htmlBody).toContain("WL-AB12CD34");
    expect(wlJoined.htmlBody).toContain("Dîner · 20h00");

    const wlNotifiedEn = renderNotificationTemplate({
      eventType: "waitlist_notified",
      locale: "en",
      restaurantName: "Maquis Ébène",
      reference: "WL-AB12CD34",
      serviceStartLabel: "2026-12-30",
      partySize: 4,
      publicBookingUrl: "https://app.djidedi.com/r/maquis-ebene",
    });
    expect(wlNotifiedEn.subject).toContain("A table just opened up!");
    expect(wlNotifiedEn.htmlBody).toContain("Book my table now");

    const reviewFr = renderNotificationTemplate({
      eventType: "google_review_request",
      restaurantName: "Maquis Ébène",
      customerName: "Awa",
      googleReviewUrl: "https://g.page/r/maquis-ebene/review",
    });
    expect(reviewFr.subject).toContain("Merci pour votre visite");
    expect(reviewFr.htmlBody).toContain("https://g.page/r/maquis-ebene/review");
    expect(reviewFr.htmlBody).toContain("Laisser un avis sur Google");

    const depositPaidFr = renderNotificationTemplate({
      eventType: "deposit_paid",
      restaurantName: "Maquis Ébène",
      customerName: "Awa",
      reference: "ROS-DEP001",
      serviceStartLabel: "2026-12-31T20:00:00.000Z",
      timezone: "Africa/Abidjan",
      partySize: 8,
      depositAmountXof: 40000,
      depositReference: "DEP-88776655",
      depositPaymentMethod: "wave",
    });
    expect(depositPaidFr.subject).toContain("40 000 FCFA");
    expect(depositPaidFr.htmlBody).toContain("DEP-88776655");
    expect(depositPaidFr.htmlBody).toContain("WAVE");
  });
});
