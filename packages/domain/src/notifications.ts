import type { ReservationSource, ReservationState } from "./reservations";

/**
 * Restaurant OS — Domaine pur Notifications, Outbox & Rappel unique (Lot 10 — V4.2).
 *
 * Références normatives strictes :
 * - 08_Paiement_notifications_et_taches.md §5, §6, §7, §9, §10
 * - 09_Plan_de_tests_et_recette.md (NOTIF-001..007)
 * - DEC-033 : un rappel automatique unique par réservation (T-24h sinon T-2h, sinon aucun)
 * - DEC-054 : retries limités du même rappel logique avec anti-doublon
 * - DEC-055 : 3 tentatives max initiale incluse, délais progressifs, stop au début du service
 * - DEC-056 : résultat fournisseur incertain => rapprochement avant nouvel envoi, JAMAIS de retry aveugle
 * - DEC-071 : e-mail primaire, WhatsApp opt-in payé désactivé par défaut, aucun fallback payant automatique
 * - DEC-072 : initial, +5min puis +15min après retry 1, stop début service, rapprochement incertain
 * - DEC-079 : outbox persistée, leasing atomique, relecture des états réels, idempotence
 * - DEC-087 : aucune notification automatique lors d'imports
 */

export const NOTIFICATION_POLICY_V42 = {
  maxAttempts: 3,
  retry1DelayMinutes: 5,
  retry2DelayMinutesAfterRetry1: 15,
  reminderT24hLeadHours: 24,
  reminderT2hLeadHours: 2,
  leaseDurationSeconds: 120,
  maxReconciliationChecksBeforeDeadLetter: 3,
  whatsappEnabledByDefault: false,
  allowAutomaticPaidFallback: false,
  autoSendOnImport: false,
} as const;

export const NOTIFICATION_EVENT_TYPES = [
  "reservation_pending",
  "reservation_confirmed",
  "reservation_rejected",
  "reservation_expired",
  "reservation_canceled",
  "reservation_modified",
  "reservation_reminder",
  "member_invitation",
  "ownership_transfer_requested",
  "ownership_transfer_accepted",
  "ownership_transfer_revoked",
  "ownership_transfer_expired",
  "subscription_trial_ending",
  "subscription_grace_started",
  "subscription_restricted",
  "subscription_renewed",
  "waitlist_joined",
  "waitlist_notified",
  "google_review_request",
  "deposit_paid",
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

export type NotificationEntityType =
  | "reservation"
  | "invitation"
  | "ownership_transfer"
  | "subscription"
  | "reminder_intent"
  | "waitlist_entry"
  | "reservation_deposit";

export type NotificationChannel = "email" | "whatsapp";

export type NotificationOutboxState =
  | "pending"
  | "leased"
  | "delivered"
  | "retry_scheduled"
  | "uncertain_reconcile"
  | "failed_exhausted"
  | "canceled"
  | "dead_letter";

export type ReminderIntentKind = "t_minus_24h" | "t_minus_2h";

export type ReminderIntentState =
  | "scheduled"
  | "sent"
  | "uncertain_reconcile"
  | "failed_exhausted"
  | "canceled"
  | "skipped_past_service";

export type ProviderDeliveryOutcome =
  | "delivered"
  | "failed_confirmed"
  | "uncertain_timeout";

export type ProviderReconciliationStatus =
  | "delivered"
  | "failed_confirmed"
  | "uncertain"
  | "provider_unavailable";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|passwd|hash|authorization|cookie|private_?link|api_?key|totp|backup_?code|signature)/i;

const TOKEN_FRAGMENT_PATTERN = /([#?&](?:token|access_token|secret)=)([^&\s]+)/gi;

/**
 * Contrôle DEC-071 : e-mail primaire ; WhatsApp désactivé par défaut, aucun fallback payant automatique.
 */
export function evaluateNotificationChannelPolicy(params: {
  channel: NotificationChannel;
  whatsappOptInPaidEnabled?: boolean | undefined;
}): { allowed: true; channel: NotificationChannel } | { allowed: false; code: string; reason: string } {
  if (params.channel === "email") {
    return { allowed: true, channel: "email" };
  }
  if (!params.whatsappOptInPaidEnabled) {
    return {
      allowed: false,
      code: "WHATSAPP_DISABLED_BY_DEFAULT",
      reason:
        "Le canal WhatsApp est désactivé par défaut (financement, consentement et activation explicite requis ; aucun fallback payant automatique — DEC-071).",
    };
  }
  return { allowed: true, channel: "whatsapp" };
}

export type UniqueReminderScheduleResult =
  | {
      eligible: true;
      reminderKind: ReminderIntentKind;
      dueAtUtc: Date;
    }
  | {
      eligible: false;
      reason:
        | "too_close_to_service"
        | "reservation_not_eligible_state"
        | "import_auto_notifications_disabled";
    };

/**
 * Règle de planification du rappel unique de réservation (DEC-033, DEC-087, NOTIF-001..003) :
 * - Import sans opt-in explicite : AUCUN rappel automatique (DEC-087)
 * - Seules les réservations en état `confirmed` (ou `pending` avant confirmation, relue avant envoi)
 *   sont admissibles ; annulée / refusée / expirée / terminée / no-show => refusé
 * - `startsAt - now >= 24h` => T-24h uniquement (`NOTIF-001`)
 * - Sinon `startsAt - now >= 2h` => T-2h uniquement (`NOTIF-002`)
 * - Sinon => aucun rappel (`NOTIF-003`)
 */
export function computeUniqueReminderSchedule(params: {
  startsAtUtc: Date;
  nowUtc: Date;
  reservationState: ReservationState;
  source?: ReservationSource;
  explicitImportOptIn?: boolean;
}): UniqueReminderScheduleResult {
  if (params.source === "imported" && !params.explicitImportOptIn) {
    return { eligible: false, reason: "import_auto_notifications_disabled" };
  }

  if (params.reservationState !== "confirmed" && params.reservationState !== "pending") {
    return { eligible: false, reason: "reservation_not_eligible_state" };
  }

  const leadMs = params.startsAtUtc.getTime() - params.nowUtc.getTime();
  const threshold24hMs = NOTIFICATION_POLICY_V42.reminderT24hLeadHours * MS_PER_HOUR;
  const threshold2hMs = NOTIFICATION_POLICY_V42.reminderT2hLeadHours * MS_PER_HOUR;

  if (leadMs >= threshold24hMs) {
    return {
      eligible: true,
      reminderKind: "t_minus_24h",
      dueAtUtc: new Date(params.startsAtUtc.getTime() - threshold24hMs),
    };
  }

  if (leadMs >= threshold2hMs) {
    return {
      eligible: true,
      reminderKind: "t_minus_2h",
      dueAtUtc: new Date(params.startsAtUtc.getTime() - threshold2hMs),
    };
  }

  return { eligible: false, reason: "too_close_to_service" };
}

export type PreSendGuardDecision =
  | { proceed: true }
  | {
      proceed: false;
      reason:
        | "whatsapp_disabled_by_default"
        | "past_service_start"
        | "reservation_canceled_or_invalid"
        | "missing_recipient_channel";
      nextOutboxState: "canceled";
      nextReminderState: "canceled" | "skipped_past_service";
      attemptResultState: "skipped_canceled" | "skipped_past_service";
    };

/**
 * Relecture obligatoire de l'état métier réel et de l'horloge serveur avant CHAQUE tentative
 * (DEC-055, DEC-071, DEC-072, DEC-079, NOTIF-006).
 */
export function evaluatePreSendGuard(params: {
  eventType: NotificationEventType;
  channel: NotificationChannel;
  recipientAddress: string | null;
  nowUtc: Date;
  stopAfterAtUtc: Date | null;
  reservationState?: ReservationState | null;
  whatsappOptInPaidEnabled?: boolean;
}): PreSendGuardDecision {
  const channelCheck = evaluateNotificationChannelPolicy({
    channel: params.channel,
    whatsappOptInPaidEnabled: params.whatsappOptInPaidEnabled,
  });
  if (!channelCheck.allowed) {
    return {
      proceed: false,
      reason: "whatsapp_disabled_by_default",
      nextOutboxState: "canceled",
      nextReminderState: "canceled",
      attemptResultState: "skipped_canceled",
    };
  }

  // Stop strict au début ou au-delà du service (DEC-055, DEC-072)
  if (params.stopAfterAtUtc && params.nowUtc.getTime() >= params.stopAfterAtUtc.getTime()) {
    return {
      proceed: false,
      reason: "past_service_start",
      nextOutboxState: "canceled",
      nextReminderState: "skipped_past_service",
      attemptResultState: "skipped_past_service",
    };
  }

  // Relecture obligatoire de l'état de la réservation pour les rappels (NOTIF-006, 08_Paiement §6)
  if (params.eventType === "reservation_reminder") {
    if (params.reservationState !== "confirmed") {
      return {
        proceed: false,
        reason: "reservation_canceled_or_invalid",
        nextOutboxState: "canceled",
        nextReminderState: "canceled",
        attemptResultState: "skipped_canceled",
      };
    }
  }

  // Pour la demande d'avis Google post-visite, n'envoyer que si la réservation est bien `completed`
  if (
    params.eventType === "google_review_request" &&
    params.reservationState &&
    params.reservationState !== "completed"
  ) {
    return {
      proceed: false,
      reason: "reservation_canceled_or_invalid",
      nextOutboxState: "canceled",
      nextReminderState: "canceled",
      attemptResultState: "skipped_canceled",
    };
  }

  if (!params.recipientAddress || params.recipientAddress.trim().length < 3) {
    return {
      proceed: false,
      reason: "missing_recipient_channel",
      nextOutboxState: "canceled",
      nextReminderState: "canceled",
      attemptResultState: "skipped_canceled",
    };
  }

  return { proceed: true };
}

export interface AttemptTransitionDecision {
  attemptNumber: number;
  nextOutboxState: NotificationOutboxState;
  nextReminderState: ReminderIntentState;
  nextDueAtUtc: Date | null;
  requiresReconciliation: boolean;
  isTechnicalIncident: boolean;
  stoppedByServiceStart: boolean;
}

/**
 * Calcule la transition exacte après une tentative fournisseur (DEC-054, DEC-055, DEC-056, DEC-072, NOTIF-004..007) :
 * - `delivered` => terminé, aucune réémission
 * - `uncertain_timeout` => `uncertain_reconcile` (JAMAIS de retry aveugle — DEC-056, NOTIF-005)
 * - `failed_confirmed` :
 *    - après tentative 1 => retry 1 à +5 min (si < service_start)
 *    - après tentative 2 => retry 2 à +15 min APRÈS retry 1 (si < service_start)
 *    - après tentative 3 => `failed_exhausted` (max 3 tentatives, incident technique — NOTIF-004)
 */
export function evaluateAttemptTransition(params: {
  previousAttempts: number;
  maxAttempts?: number;
  outcome: ProviderDeliveryOutcome;
  nowUtc: Date;
  stopAfterAtUtc: Date | null;
}): AttemptTransitionDecision {
  const maxAttempts = Math.min(
    NOTIFICATION_POLICY_V42.maxAttempts,
    Math.max(1, params.maxAttempts ?? NOTIFICATION_POLICY_V42.maxAttempts),
  );
  const attemptNumber = params.previousAttempts + 1;

  if (params.outcome === "delivered") {
    return {
      attemptNumber,
      nextOutboxState: "delivered",
      nextReminderState: "sent",
      nextDueAtUtc: null,
      requiresReconciliation: false,
      isTechnicalIncident: false,
      stoppedByServiceStart: false,
    };
  }

  if (params.outcome === "uncertain_timeout") {
    return {
      attemptNumber,
      nextOutboxState: "uncertain_reconcile",
      nextReminderState: "uncertain_reconcile",
      nextDueAtUtc: null,
      requiresReconciliation: true,
      isTechnicalIncident: true,
      stoppedByServiceStart: false,
    };
  }

  // Echec confirmé par le fournisseur
  if (attemptNumber >= maxAttempts) {
    return {
      attemptNumber,
      nextOutboxState: "failed_exhausted",
      nextReminderState: "failed_exhausted",
      nextDueAtUtc: null,
      requiresReconciliation: false,
      isTechnicalIncident: true,
      stoppedByServiceStart: false,
    };
  }

  const delayMinutes =
    attemptNumber === 1
      ? NOTIFICATION_POLICY_V42.retry1DelayMinutes
      : NOTIFICATION_POLICY_V42.retry2DelayMinutesAfterRetry1;
  const candidateDueAt = new Date(params.nowUtc.getTime() + delayMinutes * MS_PER_MINUTE);

  if (params.stopAfterAtUtc && candidateDueAt.getTime() >= params.stopAfterAtUtc.getTime()) {
    return {
      attemptNumber,
      nextOutboxState: "canceled",
      nextReminderState: "skipped_past_service",
      nextDueAtUtc: null,
      requiresReconciliation: false,
      isTechnicalIncident: false,
      stoppedByServiceStart: true,
    };
  }

  return {
    attemptNumber,
    nextOutboxState: "retry_scheduled",
    nextReminderState: "scheduled",
    nextDueAtUtc: candidateDueAt,
    requiresReconciliation: false,
    isTechnicalIncident: false,
    stoppedByServiceStart: false,
  };
}

export interface ReconciliationDecision {
  nextOutboxState: NotificationOutboxState;
  nextReminderState: ReminderIntentState;
  nextDueAtUtc: Date | null;
  blindRetryPrevented: boolean;
  isTechnicalIncident: boolean;
  movedToDeadLetter: boolean;
}

/**
 * Évalue le résultat d'un rapprochement serveur `fetchMessageStatus` sur une tâche en état
 * `uncertain_reconcile` (DEC-056, NOTIF-005, NOTIF-007).
 * - `delivered` => confirme l'envoi sans aucun nouvel appel
 * - `failed_confirmed` => autorise le retry suivant selon le budget restant (max 3) et `stopAfterAtUtc`
 * - `uncertain` ou `provider_unavailable` => JAMAIS de retry aveugle ; maintien en rapprochement
 *   puis `dead_letter` si le plafond de contrôles de rapprochement est atteint.
 */
export function evaluateReconciliationDecision(params: {
  attemptsUsed: number;
  maxAttempts?: number;
  reconciliationChecksSoFar: number;
  providerStatus: ProviderReconciliationStatus;
  nowUtc: Date;
  stopAfterAtUtc: Date | null;
}): ReconciliationDecision {
  if (params.providerStatus === "delivered") {
    return {
      nextOutboxState: "delivered",
      nextReminderState: "sent",
      nextDueAtUtc: null,
      blindRetryPrevented: false,
      isTechnicalIncident: false,
      movedToDeadLetter: false,
    };
  }

  if (params.providerStatus === "failed_confirmed") {
    const maxAttempts = Math.min(
      NOTIFICATION_POLICY_V42.maxAttempts,
      Math.max(1, params.maxAttempts ?? NOTIFICATION_POLICY_V42.maxAttempts),
    );
    if (params.attemptsUsed >= maxAttempts) {
      return {
        nextOutboxState: "failed_exhausted",
        nextReminderState: "failed_exhausted",
        nextDueAtUtc: null,
        blindRetryPrevented: false,
        isTechnicalIncident: true,
        movedToDeadLetter: false,
      };
    }

    const delayMinutes =
      params.attemptsUsed <= 1
        ? NOTIFICATION_POLICY_V42.retry1DelayMinutes
        : NOTIFICATION_POLICY_V42.retry2DelayMinutesAfterRetry1;
    const candidateDueAt = new Date(params.nowUtc.getTime() + delayMinutes * MS_PER_MINUTE);

    if (params.stopAfterAtUtc && candidateDueAt.getTime() >= params.stopAfterAtUtc.getTime()) {
      return {
        nextOutboxState: "canceled",
        nextReminderState: "skipped_past_service",
        nextDueAtUtc: null,
        blindRetryPrevented: false,
        isTechnicalIncident: false,
        movedToDeadLetter: false,
      };
    }

    return {
      nextOutboxState: "retry_scheduled",
      nextReminderState: "scheduled",
      nextDueAtUtc: candidateDueAt,
      blindRetryPrevented: false,
      isTechnicalIncident: false,
      movedToDeadLetter: false,
    };
  }

  // `uncertain` ou `provider_unavailable` : INTERDICTION absolue de retry aveugle (DEC-056)
  const nextChecks = params.reconciliationChecksSoFar + 1;
  const moveToDeadLetter =
    nextChecks >= NOTIFICATION_POLICY_V42.maxReconciliationChecksBeforeDeadLetter;

  return {
    nextOutboxState: moveToDeadLetter ? "dead_letter" : "uncertain_reconcile",
    nextReminderState: "uncertain_reconcile",
    nextDueAtUtc: null,
    blindRetryPrevented: true,
    isTechnicalIncident: true,
    movedToDeadLetter: moveToDeadLetter,
  };
}

/**
 * Construit les clés idempotentes déterministes pour l'outbox et les rappels logiques uniques.
 */
export function buildReminderLogicalKey(reservationId: string): string {
  return `reminder:reservation:${reservationId}`;
}

export function buildNotificationEventKey(params: {
  eventType: NotificationEventType;
  entityId: string;
  discriminator?: string;
}): string {
  const suffix = params.discriminator ? `:${params.discriminator}` : "";
  return `notif:${params.eventType}:${params.entityId}${suffix}`;
}

/**
 * Masque une adresse e-mail pour les tableaux/journaux d'observabilité sans fuite excessive.
 */
export function maskRecipientAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const trimmed = address.trim();
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0) return "***";
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const visiblePrefix = local.length <= 2 ? local[0] ?? "*" : local.slice(0, 2);
  return `${visiblePrefix}***@${domain}`;
}

function redactStringValue(value: string): string {
  return value.replace(TOKEN_FRAGMENT_PATTERN, "$1[REDACTED]");
}

/**
 * Expurge récursivement tout secret, jeton privé, mot de passe ou lien privé brut avant
 * persistance dans `payload_redacted` ou journalisation (08_Paiement §5 & §7, 09_Plan_de_tests §4).
 */
export function redactNotificationPayload(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const sanitize = (val: unknown): unknown => {
    if (val === null || val === undefined) return val;
    if (typeof val === "string") return redactStringValue(val);
    if (typeof val === "number" || typeof val === "boolean") return val;
    if (Array.isArray(val)) return val.map((item) => sanitize(item));
    if (typeof val === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (SENSITIVE_KEY_PATTERN.test(k)) {
          out[k] = "[REDACTED]";
        } else {
          out[k] = sanitize(v);
        }
      }
      return out;
    }
    return String(val);
  };

  return sanitize(input) as Record<string, unknown>;
}

export interface NotificationTemplateInput {
  eventType: NotificationEventType;
  restaurantName: string;
  brandLogoUrl?: string | null;
  locale?: "fr" | "en";
  reference?: string | null;
  customerName?: string | null;
  serviceStartLabel?: string | null;
  previousServiceStartLabel?: string | null;
  partySize?: number | null;
  expiresAtLabel?: string | null;
  planCode?: string | null;
  timezone?: string | null;
  publicBookingUrl?: string | null;
  googleReviewUrl?: string | null;
  waitlistPreferredWindow?: string | null;
  depositAmountXof?: number | null;
  depositReference?: string | null;
  depositPaymentMethod?: string | null;
  hasSecurePrivateLink?: boolean;
  /** Optionnel pour l'envoi temps réel uniquement ; JAMAIS copié dans `redactedPreview`. */
  securePrivateLink?: string | null;
  reason?: string | null;
  /** Marque blanche (Pro & Premium) : supprime toute mention de la plateforme DJI' dans l'e-mail client. */
  whiteLabel?: boolean;
}

export interface RenderedNotificationTemplate {
  subject: string;
  textBody: string;
  htmlBody: string;
  /** Aperçu expurgé stockable en journal / UI : zéro secret ou jeton brut. */
  redactedPreview: string;
}

export type EmailBadgeTone = "success" | "amber" | "info" | "danger" | "neutral";

export interface BrandedEmailDetailItem {
  readonly label: string;
  readonly value: string;
  readonly subvalue?: string | null;
  readonly monoPill?: boolean;
}

export interface BrandedEmailHtmlOptions {
  readonly brandTitle: string;
  readonly brandSubtitle: string;
  readonly brandLogoUrl?: string | null;
  readonly locale?: "fr" | "en";
  readonly badgeText: string;
  readonly badgeTone: EmailBadgeTone;
  readonly headline: string;
  readonly introLines: readonly string[];
  readonly details?: readonly BrandedEmailDetailItem[];
  readonly previousSlotLabel?: string | null;
  readonly extraHighlight?: string | null;
  readonly ticketTone?: "warm" | "muted";
  readonly note?: string | null;
  readonly ctaLabel?: string | null;
  readonly ctaUrl?: string | null;
  readonly ctaStyle?: "amber" | "obsidian";
  readonly footerLeft?: string | null;
  readonly footerRight?: string | null;
  readonly whiteLabel?: boolean;
  readonly preheader?: string | null;
}

const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function escapeEmailHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function capitalizeFirst(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function resolveTimezoneCity(timeZone: string | null | undefined): string {
  const tz = (timeZone ?? "").trim();
  if (!tz) return "Abidjan";
  const parts = tz.split("/");
  const last = parts[parts.length - 1] ?? tz;
  return last.replaceAll("_", " ");
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

interface FormattedEmailSlot {
  readonly dateLabel: string;
  readonly timeLabel: string | null;
  readonly fullLabel: string;
  readonly shortLabel: string;
  readonly tzCity: string;
}

function formatEmailSlot(
  raw: string | null | undefined,
  timeZone: string | null | undefined,
  locale: "fr" | "en" = "fr",
): FormattedEmailSlot | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const tz = timeZone?.trim() || "Africa/Abidjan";
  const tzCity = resolveTimezoneCity(tz);
  const intlLocale = locale === "en" ? "en-GB" : "fr-FR";

  if (ISO_TIMESTAMP_PATTERN.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      try {
        const longDate = capitalizeFirst(
          new Intl.DateTimeFormat(intlLocale, {
            timeZone: tz,
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric",
          }).format(parsed),
        );
        const shortDate = new Intl.DateTimeFormat(intlLocale, {
          timeZone: tz,
          weekday: "short",
          day: "numeric",
          month: "short",
        }).format(parsed);
        const rawTime = new Intl.DateTimeFormat(intlLocale, {
          timeZone: tz,
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(parsed);
        const timeLabel = locale === "en" ? rawTime : rawTime.replace(":", "h");
        const joiner = locale === "en" ? "at" : "à";
        return {
          dateLabel: longDate,
          timeLabel,
          fullLabel: `${longDate} ${joiner} ${timeLabel}`,
          shortLabel: `${shortDate} ${joiner} ${timeLabel}`,
          tzCity,
        };
      } catch {
        // Fallback sûr si un fuseau exotique est rejeté par le runtime
      }
    }
  }

  return {
    dateLabel: trimmed,
    timeLabel: null,
    fullLabel: trimmed,
    shortLabel: trimmed,
    tzCity,
  };
}

function resolveBadgeColors(tone: EmailBadgeTone): { bg: string; color: string } {
  switch (tone) {
    case "success":
      return { bg: "#DCFCE7", color: "#166534" };
    case "amber":
      return { bg: "#FEF3C7", color: "#92400E" };
    case "info":
      return { bg: "#DBEAFE", color: "#1E40AF" };
    case "danger":
      return { bg: "#FEE2E2", color: "#991B1B" };
    case "neutral":
    default:
      return { bg: "#E7E5E4", color: "#292524" };
  }
}

/**
 * Génère un e-mail HTML complet Obsidian & Ambre, basé sur des tables inline-CSS
 * compatibles Gmail, Outlook, Apple Mail et mobile, avec échappement XSS strict.
 */
export function renderBrandedEmailHtml(opts: BrandedEmailHtmlOptions): string {
  const title = opts.brandTitle.trim() || "DJI'";
  const monogram = escapeEmailHtml(title.charAt(0).toUpperCase() || "D");
  const safeTitle = escapeEmailHtml(title);
  const safeSubtitle = escapeEmailHtml(opts.brandSubtitle);
  const badgeColors = resolveBadgeColors(opts.badgeTone);
  const safeBadge = escapeEmailHtml(opts.badgeText);
  const safeHeadline = escapeEmailHtml(opts.headline);
  const safePreheader = opts.preheader ? escapeEmailHtml(opts.preheader) : "";
  const safeCtaUrl = safeHttpUrl(opts.ctaUrl);
  const ctaBg = opts.ctaStyle === "obsidian" ? "#181411" : "#D96B00";
  const ticketBg = opts.ticketTone === "muted" ? "#FAF9F7" : "#FFF8F0";
  const ticketBorder = opts.ticketTone === "muted" ? "#E7E5E4" : "#F5DCC2";

  const introHtml = opts.introLines
    .filter((line) => line.trim().length > 0)
    .map(
      (line) =>
        `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#57534E;">${escapeEmailHtml(line)}</p>`,
    )
    .join("");

  let detailsHtml = "";
  if (opts.details && opts.details.length > 0) {
    const rows: string[] = [];
    for (let i = 0; i < opts.details.length; i += 2) {
      const left = opts.details[i];
      const right = opts.details[i + 1];
      const renderCell = (item: BrandedEmailDetailItem | undefined): string => {
        if (!item) return `<td width="50%" style="padding:6px 8px;"></td>`;
        const valHtml = item.monoPill
          ? `<span style="display:inline-block;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;font-weight:700;color:#181411;background-color:#F3E8D2;border:1px solid #E5CFA5;border-radius:6px;padding:3px 9px;letter-spacing:0.04em;">${escapeEmailHtml(item.value)}</span>`
          : `<span style="font-size:14px;font-weight:700;color:#181411;">${escapeEmailHtml(item.value)}</span>${
              item.subvalue
                ? ` <span style="font-size:12px;font-weight:500;color:#78716C;">${escapeEmailHtml(item.subvalue)}</span>`
                : ""
            }`;
        return `<td width="50%" valign="top" style="padding:7px 8px;">
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#9A7B4F;margin-bottom:3px;">${escapeEmailHtml(item.label)}</div>
          <div>${valHtml}</div>
        </td>`;
      };
      rows.push(`<tr>${renderCell(left)}${renderCell(right)}</tr>`);
    }

    const prevSlotPrefix = opts.locale === "en" ? "Previous slot:" : "Ancien cr&eacute;neau :";
    const prevRowHtml = opts.previousSlotLabel
      ? `<tr><td colspan="2" style="padding:10px 8px 4px 8px;border-top:1px dashed #E6D2AE;font-size:12.5px;color:#78716C;">${prevSlotPrefix} <span style="text-decoration:line-through;color:#A8A29E;">${escapeEmailHtml(opts.previousSlotLabel)}</span></td></tr>`
      : "";

    const extraRowHtml = opts.extraHighlight
      ? `<tr><td colspan="2" style="padding:10px 8px 4px 8px;border-top:1px dashed #E6D2AE;font-size:12.5px;color:#92400E;font-weight:600;">${escapeEmailHtml(opts.extraHighlight)}</td></tr>`
      : "";

    detailsHtml = `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0 0 0;background-color:${ticketBg};border:1px solid ${ticketBorder};border-radius:12px;">
        <tr>
          <td style="padding:10px 12px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              ${rows.join("")}
              ${prevRowHtml}
              ${extraRowHtml}
            </table>
          </td>
        </tr>
      </table>`;
  }

  const ctaHtml =
    safeCtaUrl && opts.ctaLabel
      ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0 0 0;">
          <tr>
            <td style="border-radius:10px;background-color:${ctaBg};">
              <a href="${escapeEmailHtml(safeCtaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:10px;">${escapeEmailHtml(opts.ctaLabel)}</a>
            </td>
          </tr>
        </table>`
      : "";

  const noteHtml = opts.note
    ? `<p style="margin:16px 0 0 0;font-size:12.5px;line-height:1.55;color:#78716C;">${escapeEmailHtml(opts.note)}</p>`
    : "";

  const footerLeftHtml = opts.footerLeft
    ? `<span style="font-size:12px;color:#78716C;">${escapeEmailHtml(opts.footerLeft)}</span>`
    : `<span style="font-size:12px;color:#78716C;">${safeTitle}</span>`;

  const safeLogoUrl = safeHttpUrl(opts.brandLogoUrl);
  const isPlatformWordmarkOnly = title.toUpperCase() === "DJI'";
  const headerBrandHtml = isPlatformWordmarkOnly
    ? `<table role="presentation" cellpadding="0" cellspacing="0">
                      <tr>
                        <td valign="middle">
                          ${
                            safeLogoUrl
                              ? `<img src="${escapeEmailHtml(safeLogoUrl)}" width="84" height="26" alt="DJI'" style="display:block;height:26px;width:84px;object-fit:contain;border:0;" />`
                              : `<div style="color:#FFFFFF;font-size:21px;font-weight:800;line-height:1.15;letter-spacing:0.02em;">DJI<span style="color:#FF8604;">'</span></div>`
                          }
                          <div style="color:#C8BBAE;font-size:12px;line-height:1.3;margin-top:4px;">${safeSubtitle}</div>
                        </td>
                      </tr>
                    </table>`
    : `<table role="presentation" cellpadding="0" cellspacing="0">
                      <tr>
                        ${
                          safeLogoUrl
                            ? `<td width="40" height="40" align="center" valign="middle" style="width:40px;height:40px;border-radius:9px;background-color:#FFFFFF;overflow:hidden;padding:2px;">
         <img src="${escapeEmailHtml(safeLogoUrl)}" width="36" height="36" alt="${safeTitle}" style="display:block;width:36px;height:36px;object-fit:contain;border-radius:7px;" />
       </td>`
                            : `<td width="38" height="38" align="center" valign="middle" style="width:38px;height:38px;border-radius:9px;background-color:#FF8604;color:#111111;font-size:17px;font-weight:800;line-height:38px;">
         ${monogram}
       </td>`
                        }
                        <td style="padding-left:12px;" valign="middle">
                          <div style="color:#FFFFFF;font-size:18px;font-weight:700;line-height:1.2;letter-spacing:-0.01em;">${safeTitle}</div>
                          <div style="color:#C8BBAE;font-size:12px;line-height:1.3;margin-top:2px;">${safeSubtitle}</div>
                        </td>
                      </tr>
                    </table>`;

  const htmlLang = opts.locale === "en" ? "en" : "fr";
  const footerRightHtml = opts.footerRight
    ? escapeEmailHtml(opts.footerRight)
    : opts.whiteLabel
      ? ""
      : opts.locale === "en"
        ? "Powered by <strong style=\"color:#181411;\">DJI<span style=\"color:#FF8604;\">'</span></strong>"
        : "Propuls&eacute; par <strong style=\"color:#181411;\">DJI<span style=\"color:#FF8604;\">'</span></strong>";

  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeHeadline}</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F2EC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;color:#1C1917;">
  ${
    safePreheader
      ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>`
      : ""
  }
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F2EC;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#FFFFFF;border:1px solid #E8E1D6;border-radius:14px;overflow:hidden;">
          <!-- En-tête Obsidian -->
          <tr>
            <td style="background-color:#181411;padding:20px 24px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td valign="middle">
                    ${headerBrandHtml}
                  </td>
                  <td align="right" valign="middle" style="padding-left:10px;">
                    <span style="display:inline-block;background-color:${badgeColors.bg};color:${badgeColors.color};font-size:12px;font-weight:700;padding:5px 12px;border-radius:999px;white-space:nowrap;">${safeBadge}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Liseré Orange DJI' -->
          <tr>
            <td style="height:3px;background-color:#FF8604;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <!-- Corps -->
          <tr>
            <td style="padding:24px 24px 22px 24px;">
              <h1 style="margin:0 0 10px 0;font-size:20px;font-weight:700;color:#181411;line-height:1.3;letter-spacing:-0.015em;">${safeHeadline}</h1>
              ${introHtml}
              ${detailsHtml}
              ${ctaHtml}
              ${noteHtml}
            </td>
          </tr>
          <!-- Pied de page -->
          <tr>
            <td style="background-color:#FAF8F5;border-top:1px solid #ECE6DC;padding:14px 24px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td valign="middle">${footerLeftHtml}</td>
                  <td align="right" valign="middle" style="padding-left:12px;font-size:12px;color:#A8A29E;white-space:nowrap;">${footerRightHtml}</td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Modèles de messages sécurisés conformes à 08_Paiement_notifications_et_taches.md §7.
 * Couvre : pending, confirmation, refus/expiration, annulation, modification, rappel unique,
 * invitation (J+7), transfert (48h), essai/grâce/restriction/renouvellement.
 * Produit systématiquement une version texte brut ET un e-mail HTML Obsidian & Ambre.
 */
export function renderNotificationTemplate(
  input: NotificationTemplateInput,
): RenderedNotificationTemplate {
  const locale: "fr" | "en" = input.locale === "en" ? "en" : "fr";
  const isEn = locale === "en";
  const resto = input.restaurantName.trim() || "DJI'";
  const ref = input.reference ? ` (${input.reference})` : "";
  const formattedStart = formatEmailSlot(input.serviceStartLabel, input.timezone, locale);
  const formattedPrev = formatEmailSlot(input.previousServiceStartLabel, input.timezone, locale);
  const formattedExp = formatEmailSlot(input.expiresAtLabel, input.timezone, locale);
  const slot = formattedStart?.fullLabel ?? (isEn ? "confirmed time" : "horaire confirmé");
  const covers = input.partySize
    ? isEn
      ? `${input.partySize} guest${input.partySize > 1 ? "s" : ""}`
      : `${input.partySize} personne${input.partySize > 1 ? "s" : ""}`
    : isEn
      ? "your table"
      : "votre table";

  const reservationDetails: BrandedEmailDetailItem[] = [];
  if (formattedStart) {
    reservationDetails.push({
      label: "Date",
      value: formattedStart.dateLabel,
    });
    if (formattedStart.timeLabel) {
      reservationDetails.push({
        label: isEn ? "Time" : "Heure",
        value: formattedStart.timeLabel,
        subvalue: `(${formattedStart.tzCity})`,
      });
    }
  }
  if (input.partySize) {
    reservationDetails.push({
      label: isEn ? "Guests" : "Couverts",
      value: covers,
    });
  }
  if (input.reference) {
    reservationDetails.push({
      label: isEn ? "Reference" : "Référence",
      value: input.reference,
      monoPill: true,
    });
  }

  let subject: string;
  let bodyCore: string;
  let htmlOpts: BrandedEmailHtmlOptions;

  const manageUrl = safeHttpUrl(input.securePrivateLink);
  const bookingUrl = safeHttpUrl(input.publicBookingUrl);
  const arrivalFooter = input.reference
    ? isEn
      ? `Show reference ${input.reference} upon arrival.`
      : `Présentez la référence ${input.reference} à votre arrivée.`
    : `${resto} · Abidjan`;

  switch (input.eventType) {
    case "reservation_pending": {
      const exp = formattedExp
        ? isEn
          ? ` Automatic expiration: ${formattedExp.fullLabel}.`
          : ` Expiration automatique : ${formattedExp.fullLabel}.`
        : "";
      subject = isEn
        ? `[${resto}] Booking request pending${ref}`
        : `[${resto}] Demande de réservation en attente${ref}`;
      bodyCore = isEn
        ? `Your booking request${ref} for ${covers} (${slot}) is awaiting confirmation from the restaurant.${exp}`
        : `Votre demande de réservation${ref} pour ${covers} (${slot}) est en attente de validation par l'établissement.${exp}`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Table booking" : "Réservation de table",
        badgeText: isEn ? "⏳ Pending" : "⏳ En attente",
        badgeTone: "amber",
        headline: isEn ? "Your booking request has been received" : "Votre demande a bien été reçue",
        introLines: [
          isEn
            ? `Hello, your booking request at ${resto} is being reviewed by the team. You will receive another email once confirmed.`
            : `Bonjour, votre demande de réservation chez ${resto} est en cours de validation par l'équipe. Vous recevrez un nouvel e-mail dès confirmation.`,
        ],
        details: reservationDetails,
        extraHighlight: formattedExp
          ? isEn
            ? `Expires automatically if not confirmed before ${formattedExp.fullLabel}.`
            : `Expiration automatique si non confirmée avant le ${formattedExp.fullLabel}.`
          : null,
        note: input.hasSecurePrivateLink
          ? isEn
            ? "You can track the status of your request anytime via your secure private link."
            : "Vous pouvez suivre l'état de votre demande à tout moment via votre lien privé sécurisé."
          : null,
        ctaLabel: manageUrl
          ? isEn
            ? "Track my request →"
            : "Suivre ma demande →"
          : null,
        ctaUrl: manageUrl,
        ctaStyle: "amber",
        footerLeft: arrivalFooter,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_confirmed": {
      subject = formattedStart
        ? isEn
          ? `[${resto}] Booking confirmed — ${formattedStart.shortLabel}${ref}`
          : `[${resto}] Réservation confirmée — ${formattedStart.shortLabel}${ref}`
        : isEn
          ? `[${resto}] Booking confirmed${ref}`
          : `[${resto}] Réservation confirmée${ref}`;
      bodyCore = isEn
        ? `Your booking${ref} at ${resto} is confirmed for ${covers} (${slot}).`
        : `Votre réservation${ref} chez ${resto} est confirmée pour ${covers} (${slot}).`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Table booking" : "Réservation de table",
        badgeText: isEn ? "✓ Confirmed" : "✓ Confirmée",
        badgeTone: "success",
        headline: isEn ? "Your table is confirmed!" : "Votre table est confirmée !",
        introLines: [
          isEn
            ? `Hello, your reservation at ${resto} is confirmed. The whole team looks forward to welcoming you.`
            : `Bonjour, votre réservation chez ${resto} est bien enregistrée. Toute l'équipe a hâte de vous accueillir.`,
        ],
        details: reservationDetails,
        note: manageUrl
          ? isEn
            ? "Need to modify or cancel? Use the button above with your secure private link."
            : "Besoin de modifier ou d'annuler ? Utilisez le bouton ci-dessus avec votre lien privé sécurisé."
          : input.hasSecurePrivateLink
            ? isEn
              ? "Need to modify or cancel? Use the secure private link shared when you booked."
              : "Besoin de modifier ou d'annuler ? Utilisez le lien privé sécurisé communiqué lors de votre réservation."
            : null,
        ctaLabel: manageUrl
          ? isEn
            ? "Manage my booking →"
            : "Gérer ma réservation →"
          : bookingUrl
            ? isEn
              ? "Restaurant page →"
              : "Page du restaurant →"
            : null,
        ctaUrl: manageUrl ?? bookingUrl,
        ctaStyle: "amber",
        footerLeft: arrivalFooter,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_rejected": {
      subject = isEn
        ? `[${resto}] Booking request not confirmed${ref}`
        : `[${resto}] Demande de réservation non retenue${ref}`;
      bodyCore = isEn
        ? `Your booking request${ref} at ${resto} could not be confirmed.`
        : `Votre demande de réservation${ref} chez ${resto} n'a pas pu être confirmée.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Table booking" : "Réservation de table",
        badgeText: isEn ? "✕ Declined" : "✕ Non retenue",
        badgeTone: "danger",
        headline: isEn ? "Your request could not be confirmed" : "Votre demande n'a pas pu être confirmée",
        introLines: [
          isEn
            ? `Hello, we are sorry: your booking request at ${resto} could not be confirmed for this time slot.`
            : `Bonjour, nous sommes désolés : votre demande de réservation chez ${resto} n'a pas pu être retenue pour ce créneau.`,
        ],
        details: reservationDetails,
        ticketTone: "muted",
        note: isEn
          ? "You can select another available time slot online in a few seconds."
          : "Vous pouvez choisir un autre créneau disponible en ligne en quelques secondes.",
        ctaLabel: bookingUrl
          ? isEn
            ? "Choose another time →"
            : "Choisir un autre créneau →"
          : null,
        ctaUrl: bookingUrl,
        ctaStyle: "obsidian",
        footerLeft: `${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_expired": {
      subject = isEn
        ? `[${resto}] Booking request expired${ref}`
        : `[${resto}] Demande de réservation expirée${ref}`;
      bodyCore = isEn
        ? `Your pending booking request${ref} at ${resto} expired without confirmation.`
        : `Votre demande de réservation en attente${ref} chez ${resto} a expiré sans confirmation.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Table booking" : "Réservation de table",
        badgeText: isEn ? "Expired" : "Expirée",
        badgeTone: "neutral",
        headline: isEn ? "Your booking request has expired" : "Votre demande de réservation a expiré",
        introLines: [
          isEn
            ? `Hello, your pending booking request at ${resto} expired before confirmation.`
            : `Bonjour, votre demande de réservation en attente chez ${resto} a expiré faute de validation dans le délai imparti.`,
        ],
        details: reservationDetails,
        ticketTone: "muted",
        note: isEn
          ? "Feel free to submit a new request for an available time slot."
          : "N'hésitez pas à effectuer une nouvelle demande sur un créneau disponible.",
        ctaLabel: bookingUrl
          ? isEn
            ? "Make a new request →"
            : "Effectuer une nouvelle demande →"
          : null,
        ctaUrl: bookingUrl,
        ctaStyle: "obsidian",
        footerLeft: `${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_canceled": {
      subject = isEn
        ? `[${resto}] Booking canceled${ref}`
        : `[${resto}] Réservation annulée${ref}`;
      bodyCore = isEn
        ? `Your booking${ref} at ${resto} (${slot}) has been canceled.`
        : `Votre réservation${ref} chez ${resto} (${slot}) a bien été annulée.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Table booking" : "Réservation de table",
        badgeText: isEn ? "✕ Canceled" : "✕ Annulée",
        badgeTone: "danger",
        headline: isEn ? "Your booking has been canceled" : "Votre réservation a bien été annulée",
        introLines: [
          isEn
            ? `Hello, your table at ${resto} has been released. We hope to welcome you on another occasion soon.`
            : `Bonjour, votre table chez ${resto} a été libérée. Nous espérons vous accueillir très bientôt à une autre occasion.`,
        ],
        details: reservationDetails,
        ticketTone: "muted",
        note: isEn
          ? "You can book a new date online anytime in seconds."
          : "Vous pouvez réserver une nouvelle date à tout moment en ligne, en quelques secondes.",
        ctaLabel: bookingUrl
          ? isEn
            ? "Book again →"
            : "Réserver à nouveau →"
          : null,
        ctaUrl: bookingUrl,
        ctaStyle: "obsidian",
        footerLeft: `${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_modified": {
      if (formattedPrev) {
        subject = isEn
          ? `[${resto}] Updated time for your booking${ref}`
          : `[${resto}] Nouvel horaire de votre réservation${ref}`;
        bodyCore = isEn
          ? `Your booking${ref} at ${resto} (${covers}) has been rescheduled from ${formattedPrev.fullLabel} to ${slot}. Your private management link remains valid.`
          : `Votre réservation${ref} chez ${resto} (${covers}) a été replanifiée du ${formattedPrev.fullLabel} au ${slot}. Votre lien privé de gestion reste valable.`;
      } else {
        subject = isEn
          ? `[${resto}] Booking updated${ref}`
          : `[${resto}] Réservation modifiée${ref}`;
        bodyCore = isEn
          ? `Your booking${ref} at ${resto} has been updated: ${covers}, ${slot}.`
          : `Votre réservation${ref} chez ${resto} a été mise à jour : ${covers}, ${slot}.`;
      }
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Table booking" : "Réservation de table",
        badgeText: isEn ? "↻ Updated" : "↻ Modifiée",
        badgeTone: "info",
        headline: isEn ? "Your booking has been updated" : "Votre réservation a été mise à jour",
        introLines: [
          isEn
            ? `Hello, the updated details for your table at ${resto} are now saved.`
            : `Bonjour, les nouvelles informations de votre table chez ${resto} sont bien prises en compte.`,
        ],
        details: reservationDetails,
        previousSlotLabel: formattedPrev?.fullLabel ?? null,
        note: isEn
          ? "This new time automatically replaces the previous one. Your private management link remains unchanged."
          : "Ce nouvel horaire remplace automatiquement le précédent. Votre lien privé de gestion reste inchangé.",
        ctaLabel: manageUrl
          ? isEn
            ? "Manage my booking →"
            : "Gérer ma réservation →"
          : bookingUrl
            ? isEn
              ? "Restaurant page →"
              : "Page du restaurant →"
            : null,
        ctaUrl: manageUrl ?? bookingUrl,
        ctaStyle: "amber",
        footerLeft: arrivalFooter,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_reminder": {
      // 08_Paiement §7 : rappel unique — ne pas exposer de données inutiles
      subject = formattedStart
        ? isEn
          ? `[${resto}] Reminder: your table ${formattedStart.shortLabel}${ref}`
          : `[${resto}] Rappel : votre table ${formattedStart.shortLabel}${ref}`
        : isEn
          ? `[${resto}] Booking reminder${ref}`
          : `[${resto}] Rappel de votre réservation${ref}`;
      bodyCore = isEn
        ? `Reminder: your booking${ref} at ${resto} is scheduled for ${slot}.`
        : `Rappel : votre réservation${ref} chez ${resto} est prévue le ${slot}.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Booking reminder" : "Rappel de réservation",
        badgeText: isEn ? "⏰ Reminder" : "⏰ Rappel",
        badgeTone: "amber",
        headline: isEn ? `See you soon at ${resto}!` : `À très bientôt chez ${resto} !`,
        introLines: [
          isEn
            ? "Friendly reminder about your upcoming table reservation. If your plans change, please let the restaurant know in advance."
            : "Petit rappel pour votre table réservée prochainement. Si vos plans changent, pensez à prévenir l'établissement à l'avance.",
        ],
        details: reservationDetails,
        note: input.reference
          ? isEn
            ? `Simply share your name or reference ${input.reference} upon arrival.`
            : `Présentez simplement votre nom ou la référence ${input.reference} à votre arrivée.`
          : isEn
            ? "Simply share your name upon arrival."
            : "Présentez simplement votre nom à votre arrivée.",
        ctaLabel: manageUrl
          ? isEn
            ? "Manage my booking →"
            : "Gérer ma réservation →"
          : null,
        ctaUrl: manageUrl,
        ctaStyle: "obsidian",
        footerLeft: arrivalFooter,
        preheader: bodyCore,
      };
      break;
    }
    case "member_invitation": {
      subject = isEn
        ? `[${resto}] Invitation to join the team`
        : `[${resto}] Invitation à rejoindre l'équipe`;
      bodyCore = isEn
        ? `You have been invited to join ${resto}. This invitation automatically expires in 7 days.`
        : `Vous êtes invité(e) à rejoindre l'espace ${resto}. Cette invitation expire automatiquement sous 7 jours (J+7).`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Team workspace" : "Espace équipe",
        badgeText: isEn ? "Invitation" : "Invitation",
        badgeTone: "amber",
        headline: isEn ? `Join the ${resto} team` : `Rejoignez l'équipe ${resto}`,
        introLines: isEn
          ? [
              `Hello, you are invited to join the ${resto} management workspace on DJI'.`,
              "This invitation remains valid for 7 days.",
            ]
          : [
              `Bonjour, vous êtes invité(e) à rejoindre l'espace de gestion de ${resto} sur DJI'.`,
              "Cette invitation reste valable pendant 7 jours.",
            ],
        footerLeft: isEn ? `${resto} · Team` : `${resto} · Espace équipe`,
        preheader: bodyCore,
      };
      break;
    }
    case "ownership_transfer_requested": {
      subject = isEn
        ? `[${resto}] Ownership transfer request`
        : `[${resto}] Demande de transfert de propriété`;
      bodyCore = isEn
        ? `An ownership transfer request for ${resto} has been initiated. It automatically expires after 48h without authenticated acceptance.`
        : `Une demande de transfert de propriété de ${resto} a été initiée. Elle expire automatiquement sous 48h sans acceptation authentifiée.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Security & ownership" : "Sécurité & propriété",
        badgeText: isEn ? "Action required" : "Action requise",
        badgeTone: "amber",
        headline: isEn ? "Ownership transfer request" : "Demande de transfert de propriété",
        introLines: isEn
          ? [
              `An ownership transfer request for ${resto} has been initiated.`,
              "Without authenticated acceptance within 48 hours, this request will expire automatically.",
            ]
          : [
              `Une demande de transfert de propriété pour l'établissement ${resto} a été initiée.`,
              "Sans acceptation authentifiée sous 48 heures, cette demande expirera automatiquement.",
            ],
        footerLeft: isEn ? `${resto} · Security` : `${resto} · Sécurité`,
        preheader: bodyCore,
      };
      break;
    }
    case "ownership_transfer_accepted": {
      subject = isEn
        ? `[${resto}] Ownership transfer completed`
        : `[${resto}] Transfert de propriété finalisé`;
      bodyCore = isEn
        ? `The ownership transfer for ${resto} has been accepted and finalized.`
        : `Le transfert de propriété de l'établissement ${resto} a été accepté et finalisé.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Security & ownership" : "Sécurité & propriété",
        badgeText: isEn ? "✓ Completed" : "✓ Finalisé",
        badgeTone: "success",
        headline: isEn ? "Ownership transfer completed" : "Transfert de propriété finalisé",
        introLines: [
          isEn
            ? `The ownership transfer for ${resto} has been accepted and recorded.`
            : `Le transfert de propriété de l'établissement ${resto} a bien été accepté et enregistré.`,
        ],
        footerLeft: isEn ? `${resto} · Security` : `${resto} · Sécurité`,
        preheader: bodyCore,
      };
      break;
    }
    case "ownership_transfer_revoked": {
      subject = isEn
        ? `[${resto}] Ownership transfer request revoked`
        : `[${resto}] Demande de transfert de propriété révoquée`;
      bodyCore = isEn
        ? `The ownership transfer request for ${resto} has been revoked. The primary owner remains unchanged.`
        : `La demande de transfert de propriété de ${resto} a été révoquée. Le propriétaire principal reste inchangé.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Security & ownership" : "Sécurité & propriété",
        badgeText: isEn ? "Revoked" : "Révoqué",
        badgeTone: "neutral",
        headline: isEn ? "Ownership transfer revoked" : "Transfert de propriété révoqué",
        introLines: [
          isEn
            ? `The ownership transfer request for ${resto} has been canceled. The primary owner remains unchanged.`
            : `La demande de transfert de propriété de ${resto} a été annulée. Le propriétaire principal reste inchangé.`,
        ],
        footerLeft: isEn ? `${resto} · Security` : `${resto} · Sécurité`,
        preheader: bodyCore,
      };
      break;
    }
    case "ownership_transfer_expired": {
      subject = isEn
        ? `[${resto}] Ownership transfer request expired`
        : `[${resto}] Demande de transfert de propriété expirée`;
      bodyCore = isEn
        ? `The ownership transfer request for ${resto} expired after 48h. The primary owner remains unchanged.`
        : `La demande de transfert de propriété de ${resto} a expiré après 48h. Le propriétaire principal reste inchangé.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Security & ownership" : "Sécurité & propriété",
        badgeText: isEn ? "Expired" : "Expiré",
        badgeTone: "neutral",
        headline: isEn ? "Ownership transfer expired" : "Demande de transfert expirée",
        introLines: [
          isEn
            ? `The ownership transfer request for ${resto} expired after 48 hours. The primary owner remains unchanged.`
            : `La demande de transfert de propriété de ${resto} a expiré au bout de 48 heures. Le propriétaire principal reste inchangé.`,
        ],
        footerLeft: isEn ? `${resto} · Security` : `${resto} · Sécurité`,
        preheader: bodyCore,
      };
      break;
    }
    case "subscription_trial_ending": {
      subject = isEn
        ? `[${resto}] Your Pro trial is ending soon`
        : `[${resto}] Fin prochaine de votre essai Pro`;
      bodyCore = isEn
        ? `Your 14-day Pro trial is ending soon. Without payment, new bookings will be paused while existing reservations remain manageable.`
        : `Votre période d'essai Pro de 14 jours arrive bientôt à échéance. Sans règlement, les nouvelles réservations seront suspendues tout en gardant vos réservations existantes gérables.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "DJI' Subscription" : "Abonnement DJI'",
        badgeText: isEn ? "Trial ending" : "Fin d'essai",
        badgeTone: "amber",
        headline: isEn ? "Your Pro trial is ending soon" : "Votre essai Pro se termine bientôt",
        introLines: isEn
          ? [
              `Your 14-day free trial for ${resto} is nearing expiration.`,
              "Activate your subscription to keep receiving new bookings without interruption (existing bookings always remain accessible).",
            ]
          : [
              `Votre période d'essai gratuit de 14 jours pour ${resto} arrive bientôt à échéance.`,
              "Pensez à activer votre abonnement pour continuer à recevoir de nouvelles réservations sans interruption (vos réservations existantes restent toujours accessibles).",
            ],
        footerLeft: isEn ? `${resto} · Subscription` : `${resto} · Abonnement`,
        preheader: bodyCore,
      };
      break;
    }
    case "subscription_grace_started": {
      subject = isEn
        ? `[${resto}] 72-hour grace period active`
        : `[${resto}] Période de grâce de 72h activée`;
      bodyCore = isEn
        ? `Your subscription cycle (${input.planCode ?? "subscription"}) has ended. You have a 72-hour grace period to complete payment.`
        : `Votre cycle d'abonnement (${input.planCode ?? "abonnement"}) est arrivé à échéance. Vous disposez d'une période de grâce de 72 heures pour régulariser.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "DJI' Subscription" : "Abonnement DJI'",
        badgeText: isEn ? "72h grace" : "Grâce 72h",
        badgeTone: "amber",
        headline: isEn ? "Subscription payment required" : "Régularisation d'abonnement requise",
        introLines: isEn
          ? [
              `Your monthly cycle (${(input.planCode ?? "subscription").toUpperCase()}) for ${resto} has reached renewal.`,
              "You have a 72-hour grace period to settle your payment without service interruption.",
            ]
          : [
              `Votre cycle mensuel (${(input.planCode ?? "abonnement").toUpperCase()}) pour ${resto} est arrivé à échéance.`,
              "Vous disposez d'une période de grâce de 72 heures pour effectuer votre règlement sans coupure de service.",
            ],
        footerLeft: isEn ? `${resto} · Subscription` : `${resto} · Abonnement`,
        preheader: bodyCore,
      };
      break;
    }
    case "subscription_restricted": {
      subject = isEn
        ? `[${resto}] Restricted mode active on your subscription`
        : `[${resto}] Mode restreint actif sur votre abonnement`;
      bodyCore = isEn
        ? `The grace period has ended: new bookings are paused until payment, while your existing bookings remain fully manageable.`
        : `La période de grâce est écoulée : la création de nouvelles réservations est bloquée jusqu'à régularisation, mais vos réservations existantes restent gérables.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "DJI' Subscription" : "Abonnement DJI'",
        badgeText: isEn ? "Restricted" : "Mode restreint",
        badgeTone: "danger",
        headline: isEn ? "New bookings paused" : "Nouvelles réservations suspendues",
        introLines: isEn
          ? [
              `The grace period for ${resto}'s subscription has ended.`,
              "New reservations are paused until payment is completed, while all existing reservations and your data remain accessible.",
            ]
          : [
              `La période de grâce de votre abonnement pour ${resto} est terminée.`,
              "La prise de nouvelles réservations est suspendue jusqu'au règlement, mais toutes vos réservations existantes et vos données restent accessibles.",
            ],
        footerLeft: isEn ? `${resto} · Subscription` : `${resto} · Abonnement`,
        preheader: bodyCore,
      };
      break;
    }
    case "subscription_renewed": {
      subject = isEn
        ? `[${resto}] Subscription renewal confirmed`
        : `[${resto}] Renouvellement d'abonnement confirmé`;
      bodyCore = isEn
        ? `Your ${input.planCode ?? ""} subscription for ${resto} is active following server payment confirmation.`
        : `Votre abonnement ${input.planCode ?? ""} pour ${resto} est actif suite à la confirmation serveur de votre règlement.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "DJI' Subscription" : "Abonnement DJI'",
        badgeText: isEn ? "✓ Active" : "✓ Actif",
        badgeTone: "success",
        headline: isEn ? "Your subscription has been renewed!" : "Votre abonnement est renouvelé !",
        introLines: [
          isEn
            ? `Thank you! Your payment for ${resto} has been confirmed. Your ${(input.planCode ?? "").toUpperCase()} plan is active for a new monthly cycle.`
            : `Merci ! Votre règlement pour ${resto} a bien été confirmé. Votre formule ${(input.planCode ?? "").toUpperCase()} est active pour un nouveau cycle mensuel.`,
        ],
        details: input.planCode
          ? [{ label: isEn ? "Active plan" : "Formule active", value: input.planCode.toUpperCase() }]
          : [],
        footerLeft: isEn ? `${resto} · Subscription` : `${resto} · Abonnement`,
        preheader: bodyCore,
      };
      break;
    }
    case "waitlist_joined": {
      const prefWindow = input.waitlistPreferredWindow?.trim() || null;
      const wlDetails: BrandedEmailDetailItem[] = [];
      if (formattedStart) {
        wlDetails.push({ label: "Date", value: formattedStart.dateLabel });
      }
      if (prefWindow) {
        wlDetails.push({ label: isEn ? "Preferred slot" : "Créneau souhaité", value: prefWindow });
      }
      if (input.partySize) {
        wlDetails.push({ label: isEn ? "Guests" : "Couverts", value: covers });
      }
      if (input.reference) {
        wlDetails.push({ label: isEn ? "Reference" : "Référence", value: input.reference, monoPill: true });
      }
      subject = isEn
        ? `[${resto}] You're on the waitlist${ref}`
        : `[${resto}] Inscription sur la liste d'attente${ref}`;
      bodyCore = isEn
        ? `Your waitlist request${ref} at ${resto} for ${covers} (${slot}${prefWindow ? ` · ${prefWindow}` : ""}) is registered. We will notify you immediately if a table opens up.`
        : `Votre inscription sur la liste d'attente${ref} chez ${resto} pour ${covers} (${slot}${prefWindow ? ` · ${prefWindow}` : ""}) est bien enregistrée. Nous vous préviendrons dès qu'une table se libère.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Priority waitlist" : "Liste d'attente prioritaire",
        badgeText: isEn ? "⏳ On waitlist" : "⏳ Liste d'attente",
        badgeTone: "amber",
        headline: isEn
          ? "You are registered on the waitlist"
          : "Vous êtes inscrit(e) sur la liste d'attente",
        introLines: [
          isEn
            ? `Hello${input.customerName ? ` ${input.customerName}` : ""}, we have recorded your waitlist request at ${resto}. You will receive an alert as soon as a table matching your party opens up.`
            : `Bonjour${input.customerName ? ` ${input.customerName}` : ""}, votre demande sur la liste d'attente de ${resto} est bien prise en compte. Vous serez alerté(e) en priorité dès qu'une table se libère.`,
        ],
        details: wlDetails,
        footerLeft: `${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "waitlist_notified": {
      const prefWindow = input.waitlistPreferredWindow?.trim() || null;
      const wlDetails: BrandedEmailDetailItem[] = [];
      if (formattedStart) {
        wlDetails.push({ label: "Date", value: formattedStart.dateLabel });
      }
      if (prefWindow) {
        wlDetails.push({ label: isEn ? "Requested slot" : "Créneau demandé", value: prefWindow });
      }
      if (input.partySize) {
        wlDetails.push({ label: isEn ? "Guests" : "Couverts", value: covers });
      }
      if (input.reference) {
        wlDetails.push({ label: isEn ? "Reference" : "Référence", value: input.reference, monoPill: true });
      }
      subject = isEn
        ? `[${resto}] A table just opened up!${ref}`
        : `[${resto}] Bonne nouvelle : une table s'est libérée !${ref}`;
      bodyCore = isEn
        ? `Good news! A table for ${covers} just opened up at ${resto} (${slot}). Book online now before the slot fills up.`
        : `Bonne nouvelle ! Une table pour ${covers} vient de se libérer chez ${resto} (${slot}). Réservez vite votre créneau en ligne.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Table available" : "Table disponible",
        badgeText: isEn ? "✓ Table open" : "✓ Table libérée",
        badgeTone: "success",
        headline: isEn
          ? "A table just opened up for you!"
          : "Une table vient de se libérer pour vous !",
        introLines: [
          isEn
            ? `Hello${input.customerName ? ` ${input.customerName}` : ""}, a table matching your waitlist request at ${resto} is now available.`
            : `Bonjour${input.customerName ? ` ${input.customerName}` : ""}, une table correspondant à votre demande chez ${resto} vient de se libérer.`,
        ],
        details: wlDetails,
        ctaLabel: bookingUrl
          ? isEn
            ? "Book my table now →"
            : "Réserver ma table maintenant →"
          : null,
        ctaUrl: bookingUrl,
        ctaStyle: "amber",
        note: isEn
          ? "Tables are confirmed on a first-come, first-served basis."
          : "Les tables libérées sont attribuées aux premières confirmations enregistrées.",
        footerLeft: `${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "google_review_request": {
      const reviewUrl = safeHttpUrl(input.googleReviewUrl);
      subject = isEn
        ? `[${resto}] Thank you for dining with us! ★`
        : `[${resto}] Merci pour votre visite ! ★`;
      bodyCore = isEn
        ? `Thank you for dining at ${resto}! Your feedback means a lot to our team.${reviewUrl ? ` Share your review on Google: ${reviewUrl}` : ""}`
        : `Merci d'avoir partagé un moment chez ${resto} ! Votre avis compte énormément pour toute notre équipe.${reviewUrl ? ` Partagez votre avis sur Google : ${reviewUrl}` : ""}`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Guest experience" : "Votre expérience",
        badgeText: isEn ? "★ Thank you" : "★ Merci",
        badgeTone: "amber",
        headline: isEn
          ? `How was your experience at ${resto}?`
          : `Comment s'est passée votre visite chez ${resto} ?`,
        introLines: [
          isEn
            ? `Hello${input.customerName ? ` ${input.customerName}` : ""}, thank you for choosing ${resto}. It was a pleasure welcoming you!`
            : `Bonjour${input.customerName ? ` ${input.customerName}` : ""}, toute l'équipe de ${resto} vous remercie chaleureusement pour votre visite !`,
          isEn
            ? "If you enjoyed your meal and our hospitality, leaving a quick review on Google takes less than 30 seconds and helps our team tremendously."
            : "Si vous avez apprécié votre repas et notre accueil, un court avis sur Google prend moins de 30 secondes et aide énormément notre établissement.",
        ],
        ctaLabel: reviewUrl
          ? isEn
            ? "Leave a Google review ★"
            : "Laisser un avis sur Google ★"
          : bookingUrl
            ? isEn
              ? "Book again →"
              : "Réserver à nouveau →"
            : null,
        ctaUrl: reviewUrl ?? bookingUrl,
        ctaStyle: "amber",
        footerLeft: isEn ? `Thank you · ${resto}` : `Merci de votre confiance · ${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "deposit_paid": {
      const amountFormatted =
        typeof input.depositAmountXof === "number" && input.depositAmountXof > 0
          ? `${String(Math.round(input.depositAmountXof)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} FCFA`
          : "FCFA";
      const methodUpper = (input.depositPaymentMethod ?? "Mobile Money").toUpperCase();
      const depDetails: BrandedEmailDetailItem[] = [
        ...reservationDetails,
        {
          label: isEn ? "Deposit paid" : "Acompte réglé",
          value: amountFormatted,
          subvalue: `(${methodUpper})`,
        },
      ];
      if (input.depositReference) {
        depDetails.push({
          label: isEn ? "Receipt #" : "N° reçu acompte",
          value: input.depositReference,
          monoPill: true,
        });
      }
      subject = isEn
        ? `[${resto}] Deposit received & table confirmed (${amountFormatted})${ref}`
        : `[${resto}] Acompte reçu & table confirmée (${amountFormatted})${ref}`;
      bodyCore = isEn
        ? `We have received your ${amountFormatted} Mobile Money deposit for your reservation${ref} at ${resto} (${covers}, ${slot}). Your table is confirmed!`
        : `Votre acompte Mobile Money de ${amountFormatted} pour votre réservation${ref} chez ${resto} (${covers}, ${slot}) a bien été confirmé. Votre table est garantie !`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: isEn ? "Deposit receipt & confirmation" : "Reçu d'acompte & confirmation",
        badgeText: isEn ? "✓ Deposit paid" : "✓ Acompte payé",
        badgeTone: "success",
        headline: isEn
          ? "Deposit received — your table is guaranteed!"
          : "Acompte reçu — votre table est garantie !",
        introLines: [
          isEn
            ? `Hello${input.customerName ? ` ${input.customerName}` : ""}, your ${amountFormatted} deposit at ${resto} has been verified. This amount will be deducted according to the restaurant's policy upon arrival.`
            : `Bonjour${input.customerName ? ` ${input.customerName}` : ""}, votre acompte de ${amountFormatted} chez ${resto} a bien été validé. Ce montant sera pris en compte lors de votre venue.`,
        ],
        details: depDetails,
        ctaLabel: manageUrl
          ? isEn
            ? "View my booking →"
            : "Voir ma réservation →"
          : bookingUrl
            ? isEn
              ? "Restaurant page →"
              : "Page du restaurant →"
            : null,
        ctaUrl: manageUrl ?? bookingUrl,
        ctaStyle: "amber",
        footerLeft: arrivalFooter,
        preheader: bodyCore,
      };
      break;
    }
  }

  const privateLinkLine =
    input.securePrivateLink && input.eventType === "reservation_confirmed"
      ? isEn
        ? `\nManage your reservation via your secure private link: ${input.securePrivateLink}`
        : `\nGérez votre réservation via votre lien privé sécurisé : ${input.securePrivateLink}`
      : input.hasSecurePrivateLink
        ? isEn
          ? "\nA private management link was shared with you when booking."
          : "\nUn lien privé de gestion vous a été communiqué lors de la réservation."
        : "";

  const redactedPreview = redactStringValue(bodyCore).slice(0, 280);
  return {
    subject,
    textBody: `${bodyCore}${privateLinkLine}`,
    htmlBody: renderBrandedEmailHtml({
      ...htmlOpts,
      ...(input.brandLogoUrl !== undefined ? { brandLogoUrl: input.brandLogoUrl } : {}),
      ...(input.whiteLabel ? { whiteLabel: true } : {}),
      locale,
    }),
    redactedPreview,
  };
}
