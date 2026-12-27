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
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

export type NotificationEntityType =
  | "reservation"
  | "invitation"
  | "ownership_transfer"
  | "subscription"
  | "reminder_intent";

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
  reference?: string | null;
  customerName?: string | null;
  serviceStartLabel?: string | null;
  previousServiceStartLabel?: string | null;
  partySize?: number | null;
  expiresAtLabel?: string | null;
  planCode?: string | null;
  timezone?: string | null;
  publicBookingUrl?: string | null;
  hasSecurePrivateLink?: boolean;
  /** Optionnel pour l'envoi temps réel uniquement ; JAMAIS copié dans `redactedPreview`. */
  securePrivateLink?: string | null;
  reason?: string | null;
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
): FormattedEmailSlot | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const tz = timeZone?.trim() || "Africa/Abidjan";
  const tzCity = resolveTimezoneCity(tz);

  if (ISO_TIMESTAMP_PATTERN.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      try {
        const longDate = capitalizeFirst(
          new Intl.DateTimeFormat("fr-FR", {
            timeZone: tz,
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric",
          }).format(parsed),
        );
        const shortDate = new Intl.DateTimeFormat("fr-FR", {
          timeZone: tz,
          weekday: "short",
          day: "numeric",
          month: "short",
        }).format(parsed);
        const rawTime = new Intl.DateTimeFormat("fr-FR", {
          timeZone: tz,
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(parsed);
        const timeLabel = rawTime.replace(":", "h");
        return {
          dateLabel: longDate,
          timeLabel,
          fullLabel: `${longDate} à ${timeLabel}`,
          shortLabel: `${shortDate} à ${timeLabel}`,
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
  const title = opts.brandTitle.trim() || "DJI'DÈDI";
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

    const prevRowHtml = opts.previousSlotLabel
      ? `<tr><td colspan="2" style="padding:10px 8px 4px 8px;border-top:1px dashed #E6D2AE;font-size:12.5px;color:#78716C;">Ancien cr&eacute;neau : <span style="text-decoration:line-through;color:#A8A29E;">${escapeEmailHtml(opts.previousSlotLabel)}</span></td></tr>`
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

  const footerRightHtml = opts.footerRight
    ? escapeEmailHtml(opts.footerRight)
    : "Propuls&eacute; par <strong style=\"color:#181411;\">DJI<span style=\"color:#FF8604;\">'</span>D&Egrave;DI</strong>";

  return `<!DOCTYPE html>
<html lang="fr">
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
                    <table role="presentation" cellpadding="0" cellspacing="0">
                      <tr>
                        <td width="38" height="38" align="center" valign="middle" style="width:38px;height:38px;border-radius:9px;background-color:#FF8604;color:#111111;font-size:17px;font-weight:800;line-height:38px;">
                          ${monogram}
                        </td>
                        <td style="padding-left:12px;" valign="middle">
                          <div style="color:#FFFFFF;font-size:18px;font-weight:700;line-height:1.2;letter-spacing:-0.01em;">${safeTitle}</div>
                          <div style="color:#C8BBAE;font-size:12px;line-height:1.3;margin-top:2px;">${safeSubtitle}</div>
                        </td>
                      </tr>
                    </table>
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
  const resto = input.restaurantName.trim() || "DJI'DÈDI";
  const ref = input.reference ? ` (${input.reference})` : "";
  const formattedStart = formatEmailSlot(input.serviceStartLabel, input.timezone);
  const formattedPrev = formatEmailSlot(input.previousServiceStartLabel, input.timezone);
  const formattedExp = formatEmailSlot(input.expiresAtLabel, input.timezone);
  const slot = formattedStart?.fullLabel ?? "horaire confirmé";
  const covers = input.partySize
    ? `${input.partySize} personne${input.partySize > 1 ? "s" : ""}`
    : "votre table";

  const reservationDetails: BrandedEmailDetailItem[] = [];
  if (formattedStart) {
    reservationDetails.push({
      label: "Date",
      value: formattedStart.dateLabel,
    });
    if (formattedStart.timeLabel) {
      reservationDetails.push({
        label: "Heure",
        value: formattedStart.timeLabel,
        subvalue: `(${formattedStart.tzCity})`,
      });
    }
  }
  if (input.partySize) {
    reservationDetails.push({
      label: "Couverts",
      value: covers,
    });
  }
  if (input.reference) {
    reservationDetails.push({
      label: "Référence",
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
    ? `Présentez la référence ${input.reference} à votre arrivée.`
    : `${resto} · Abidjan`;

  switch (input.eventType) {
    case "reservation_pending": {
      const exp = formattedExp ? ` Expiration automatique : ${formattedExp.fullLabel}.` : "";
      subject = `[${resto}] Demande de réservation en attente${ref}`;
      bodyCore = `Votre demande de réservation${ref} pour ${covers} (${slot}) est en attente de validation par l'établissement.${exp}`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Réservation de table",
        badgeText: "⏳ En attente",
        badgeTone: "amber",
        headline: "Votre demande a bien été reçue",
        introLines: [
          `Bonjour, votre demande de réservation chez ${resto} est en cours de validation par l'équipe. Vous recevrez un nouvel e-mail dès confirmation.`,
        ],
        details: reservationDetails,
        extraHighlight: formattedExp
          ? `Expiration automatique si non confirmée avant le ${formattedExp.fullLabel}.`
          : null,
        note: input.hasSecurePrivateLink
          ? "Vous pouvez suivre l'état de votre demande à tout moment via votre lien privé sécurisé."
          : null,
        ctaLabel: manageUrl ? "Suivre ma demande →" : null,
        ctaUrl: manageUrl,
        ctaStyle: "amber",
        footerLeft: arrivalFooter,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_confirmed": {
      subject = formattedStart
        ? `[${resto}] Réservation confirmée — ${formattedStart.shortLabel}${ref}`
        : `[${resto}] Réservation confirmée${ref}`;
      bodyCore = `Votre réservation${ref} chez ${resto} est confirmée pour ${covers} (${slot}).`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Réservation de table",
        badgeText: "✓ Confirmée",
        badgeTone: "success",
        headline: "Votre table est confirmée !",
        introLines: [
          `Bonjour, votre réservation chez ${resto} est bien enregistrée. Toute l'équipe a hâte de vous accueillir.`,
        ],
        details: reservationDetails,
        note: manageUrl
          ? "Besoin de modifier ou d'annuler ? Utilisez le bouton ci-dessus avec votre lien privé sécurisé."
          : input.hasSecurePrivateLink
            ? "Besoin de modifier ou d'annuler ? Utilisez le lien privé sécurisé communiqué lors de votre réservation."
            : null,
        ctaLabel: manageUrl
          ? "Gérer ma réservation →"
          : bookingUrl
            ? "Page du restaurant →"
            : null,
        ctaUrl: manageUrl ?? bookingUrl,
        ctaStyle: "amber",
        footerLeft: arrivalFooter,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_rejected": {
      subject = `[${resto}] Demande de réservation non retenue${ref}`;
      bodyCore = `Votre demande de réservation${ref} chez ${resto} n'a pas pu être confirmée.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Réservation de table",
        badgeText: "✕ Non retenue",
        badgeTone: "danger",
        headline: "Votre demande n'a pas pu être confirmée",
        introLines: [
          `Bonjour, nous sommes désolés : votre demande de réservation chez ${resto} n'a pas pu être retenue pour ce créneau.`,
        ],
        details: reservationDetails,
        ticketTone: "muted",
        note: "Vous pouvez choisir un autre créneau disponible en ligne en quelques secondes.",
        ctaLabel: bookingUrl ? "Choisir un autre créneau →" : null,
        ctaUrl: bookingUrl,
        ctaStyle: "obsidian",
        footerLeft: `${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_expired": {
      subject = `[${resto}] Demande de réservation expirée${ref}`;
      bodyCore = `Votre demande de réservation en attente${ref} chez ${resto} a expiré sans confirmation.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Réservation de table",
        badgeText: "Expirée",
        badgeTone: "neutral",
        headline: "Votre demande de réservation a expiré",
        introLines: [
          `Bonjour, votre demande de réservation en attente chez ${resto} a expiré faute de validation dans le délai imparti.`,
        ],
        details: reservationDetails,
        ticketTone: "muted",
        note: "N'hésitez pas à effectuer une nouvelle demande sur un créneau disponible.",
        ctaLabel: bookingUrl ? "Effectuer une nouvelle demande →" : null,
        ctaUrl: bookingUrl,
        ctaStyle: "obsidian",
        footerLeft: `${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_canceled": {
      subject = `[${resto}] Réservation annulée${ref}`;
      bodyCore = `Votre réservation${ref} chez ${resto} (${slot}) a bien été annulée.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Réservation de table",
        badgeText: "✕ Annulée",
        badgeTone: "danger",
        headline: "Votre réservation a bien été annulée",
        introLines: [
          `Bonjour, votre table chez ${resto} a été libérée. Nous espérons vous accueillir très bientôt à une autre occasion.`,
        ],
        details: reservationDetails,
        ticketTone: "muted",
        note: "Vous pouvez réserver une nouvelle date à tout moment en ligne, en quelques secondes.",
        ctaLabel: bookingUrl ? "Réserver à nouveau →" : null,
        ctaUrl: bookingUrl,
        ctaStyle: "obsidian",
        footerLeft: `${resto}`,
        preheader: bodyCore,
      };
      break;
    }
    case "reservation_modified": {
      if (formattedPrev) {
        subject = `[${resto}] Nouvel horaire de votre réservation${ref}`;
        bodyCore = `Votre réservation${ref} chez ${resto} (${covers}) a été replanifiée du ${formattedPrev.fullLabel} au ${slot}. Votre lien privé de gestion reste valable.`;
      } else {
        subject = `[${resto}] Réservation modifiée${ref}`;
        bodyCore = `Votre réservation${ref} chez ${resto} a été mise à jour : ${covers}, ${slot}.`;
      }
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Réservation de table",
        badgeText: "↻ Modifiée",
        badgeTone: "info",
        headline: "Votre réservation a été mise à jour",
        introLines: [
          `Bonjour, les nouvelles informations de votre table chez ${resto} sont bien prises en compte.`,
        ],
        details: reservationDetails,
        previousSlotLabel: formattedPrev?.fullLabel ?? null,
        note: "Ce nouvel horaire remplace automatiquement le précédent. Votre lien privé de gestion reste inchangé.",
        ctaLabel: manageUrl
          ? "Gérer ma réservation →"
          : bookingUrl
            ? "Page du restaurant →"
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
        ? `[${resto}] Rappel : votre table ${formattedStart.shortLabel}${ref}`
        : `[${resto}] Rappel de votre réservation${ref}`;
      bodyCore = `Rappel : votre réservation${ref} chez ${resto} est prévue le ${slot}.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Rappel de réservation",
        badgeText: "⏰ Rappel",
        badgeTone: "amber",
        headline: `À très bientôt chez ${resto} !`,
        introLines: [
          "Petit rappel pour votre table réservée prochainement. Si vos plans changent, pensez à prévenir l'établissement à l'avance.",
        ],
        details: reservationDetails,
        note: input.reference
          ? `Présentez simplement votre nom ou la référence ${input.reference} à votre arrivée.`
          : "Présentez simplement votre nom à votre arrivée.",
        ctaLabel: manageUrl ? "Gérer ma réservation →" : null,
        ctaUrl: manageUrl,
        ctaStyle: "obsidian",
        footerLeft: arrivalFooter,
        preheader: bodyCore,
      };
      break;
    }
    case "member_invitation": {
      subject = `[${resto}] Invitation à rejoindre l'équipe`;
      bodyCore = `Vous êtes invité(e) à rejoindre l'espace ${resto}. Cette invitation expire automatiquement sous 7 jours (J+7).`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Espace équipe",
        badgeText: "Invitation",
        badgeTone: "amber",
        headline: `Rejoignez l'équipe ${resto}`,
        introLines: [
          `Bonjour, vous êtes invité(e) à rejoindre l'espace de gestion de ${resto} sur DJI'DÈDI.`,
          "Cette invitation reste valable pendant 7 jours.",
        ],
        footerLeft: `${resto} · Espace équipe`,
        preheader: bodyCore,
      };
      break;
    }
    case "ownership_transfer_requested": {
      subject = `[${resto}] Demande de transfert de propriété`;
      bodyCore = `Une demande de transfert de propriété de ${resto} a été initiée. Elle expire automatiquement sous 48h sans acceptation authentifiée.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Sécurité & propriété",
        badgeText: "Action requise",
        badgeTone: "amber",
        headline: "Demande de transfert de propriété",
        introLines: [
          `Une demande de transfert de propriété pour l'établissement ${resto} a été initiée.`,
          "Sans acceptation authentifiée sous 48 heures, cette demande expirera automatiquement.",
        ],
        footerLeft: `${resto} · Sécurité`,
        preheader: bodyCore,
      };
      break;
    }
    case "ownership_transfer_accepted": {
      subject = `[${resto}] Transfert de propriété finalisé`;
      bodyCore = `Le transfert de propriété de l'établissement ${resto} a été accepté et finalisé.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Sécurité & propriété",
        badgeText: "✓ Finalisé",
        badgeTone: "success",
        headline: "Transfert de propriété finalisé",
        introLines: [
          `Le transfert de propriété de l'établissement ${resto} a bien été accepté et enregistré.`,
        ],
        footerLeft: `${resto} · Sécurité`,
        preheader: bodyCore,
      };
      break;
    }
    case "ownership_transfer_revoked": {
      subject = `[${resto}] Demande de transfert de propriété révoquée`;
      bodyCore = `La demande de transfert de propriété de ${resto} a été révoquée. Le propriétaire principal reste inchangé.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Sécurité & propriété",
        badgeText: "Révoqué",
        badgeTone: "neutral",
        headline: "Transfert de propriété révoqué",
        introLines: [
          `La demande de transfert de propriété de ${resto} a été annulée. Le propriétaire principal reste inchangé.`,
        ],
        footerLeft: `${resto} · Sécurité`,
        preheader: bodyCore,
      };
      break;
    }
    case "ownership_transfer_expired": {
      subject = `[${resto}] Demande de transfert de propriété expirée`;
      bodyCore = `La demande de transfert de propriété de ${resto} a expiré après 48h. Le propriétaire principal reste inchangé.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Sécurité & propriété",
        badgeText: "Expiré",
        badgeTone: "neutral",
        headline: "Demande de transfert expirée",
        introLines: [
          `La demande de transfert de propriété de ${resto} a expiré au bout de 48 heures. Le propriétaire principal reste inchangé.`,
        ],
        footerLeft: `${resto} · Sécurité`,
        preheader: bodyCore,
      };
      break;
    }
    case "subscription_trial_ending": {
      subject = `[${resto}] Fin prochaine de votre essai Pro`;
      bodyCore = `Votre période d'essai Pro de 14 jours arrive bientôt à échéance. Sans règlement, les nouvelles réservations seront suspendues tout en gardant vos réservations existantes gérables.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Abonnement DJI'DÈDI",
        badgeText: "Fin d'essai",
        badgeTone: "amber",
        headline: "Votre essai Pro se termine bientôt",
        introLines: [
          `Votre période d'essai gratuit de 14 jours pour ${resto} arrive bientôt à échéance.`,
          "Pensez à activer votre abonnement pour continuer à recevoir de nouvelles réservations sans interruption (vos réservations existantes restent toujours accessibles).",
        ],
        footerLeft: `${resto} · Abonnement`,
        preheader: bodyCore,
      };
      break;
    }
    case "subscription_grace_started": {
      subject = `[${resto}] Période de grâce de 72h activée`;
      bodyCore = `Votre cycle d'abonnement (${input.planCode ?? "abonnement"}) est arrivé à échéance. Vous disposez d'une période de grâce de 72 heures pour régulariser.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Abonnement DJI'DÈDI",
        badgeText: "Grâce 72h",
        badgeTone: "amber",
        headline: "Régularisation d'abonnement requise",
        introLines: [
          `Votre cycle mensuel (${(input.planCode ?? "abonnement").toUpperCase()}) pour ${resto} est arrivé à échéance.`,
          "Vous disposez d'une période de grâce de 72 heures pour effectuer votre règlement sans coupure de service.",
        ],
        footerLeft: `${resto} · Abonnement`,
        preheader: bodyCore,
      };
      break;
    }
    case "subscription_restricted": {
      subject = `[${resto}] Mode restreint actif sur votre abonnement`;
      bodyCore = `La période de grâce est écoulée : la création de nouvelles réservations est bloquée jusqu'à régularisation, mais vos réservations existantes restent gérables.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Abonnement DJI'DÈDI",
        badgeText: "Mode restreint",
        badgeTone: "danger",
        headline: "Nouvelles réservations suspendues",
        introLines: [
          `La période de grâce de votre abonnement pour ${resto} est terminée.`,
          "La prise de nouvelles réservations est suspendue jusqu'au règlement, mais toutes vos réservations existantes et vos données restent accessibles.",
        ],
        footerLeft: `${resto} · Abonnement`,
        preheader: bodyCore,
      };
      break;
    }
    case "subscription_renewed": {
      subject = `[${resto}] Renouvellement d'abonnement confirmé`;
      bodyCore = `Votre abonnement ${input.planCode ?? ""} pour ${resto} est actif suite à la confirmation serveur de votre règlement.`;
      htmlOpts = {
        brandTitle: resto,
        brandSubtitle: "Abonnement DJI'DÈDI",
        badgeText: "✓ Actif",
        badgeTone: "success",
        headline: "Votre abonnement est renouvelé !",
        introLines: [
          `Merci ! Votre règlement pour ${resto} a bien été confirmé. Votre formule ${(input.planCode ?? "").toUpperCase()} est active pour un nouveau cycle mensuel.`,
        ],
        details: input.planCode
          ? [{ label: "Formule active", value: input.planCode.toUpperCase() }]
          : [],
        footerLeft: `${resto} · Abonnement`,
        preheader: bodyCore,
      };
      break;
    }
  }

  const privateLinkLine =
    input.securePrivateLink && input.eventType === "reservation_confirmed"
      ? `\nGérez votre réservation via votre lien privé sécurisé : ${input.securePrivateLink}`
      : input.hasSecurePrivateLink
        ? "\nUn lien privé de gestion vous a été communiqué lors de la réservation."
        : "";

  const redactedPreview = redactStringValue(bodyCore).slice(0, 280);
  return {
    subject,
    textBody: `${bodyCore}${privateLinkLine}`,
    htmlBody: renderBrandedEmailHtml(htmlOpts),
    redactedPreview,
  };
}
