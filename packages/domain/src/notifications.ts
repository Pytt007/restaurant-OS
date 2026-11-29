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
  hasSecurePrivateLink?: boolean;
  /** Optionnel pour l'envoi temps réel uniquement ; JAMAIS copié dans `redactedPreview`. */
  securePrivateLink?: string | null;
  reason?: string | null;
}

export interface RenderedNotificationTemplate {
  subject: string;
  textBody: string;
  /** Aperçu expurgé stockable en journal / UI : zéro secret ou jeton brut. */
  redactedPreview: string;
}

/**
 * Modèles de messages sécurisés conformes à 08_Paiement_notifications_et_taches.md §7.
 * Couvre : pending, confirmation, refus/expiration, annulation, modification, rappel unique,
 * invitation (J+7), transfert (48h), essai/grâce/restriction/renouvellement.
 */
export function renderNotificationTemplate(
  input: NotificationTemplateInput,
): RenderedNotificationTemplate {
  const resto = input.restaurantName.trim() || "Restaurant OS";
  const ref = input.reference ? ` (${input.reference})` : "";
  const slot = input.serviceStartLabel ?? "horaire confirmé";
  const covers = input.partySize ? `${input.partySize} couvert(s)` : "votre table";

  let subject: string;
  let bodyCore: string;

  switch (input.eventType) {
    case "reservation_pending": {
      const exp = input.expiresAtLabel ? ` Expiration automatique : ${input.expiresAtLabel}.` : "";
      subject = `[${resto}] Demande de réservation en attente${ref}`;
      bodyCore = `Votre demande de réservation${ref} pour ${covers} (${slot}) est en attente de validation par l'établissement.${exp}`;
      break;
    }
    case "reservation_confirmed": {
      subject = `[${resto}] Réservation confirmée${ref}`;
      bodyCore = `Votre réservation${ref} chez ${resto} est confirmée pour ${covers} (${slot}).`;
      break;
    }
    case "reservation_rejected": {
      subject = `[${resto}] Demande de réservation non retenue${ref}`;
      bodyCore = `Votre demande de réservation${ref} chez ${resto} n'a pas pu être confirmée.`;
      break;
    }
    case "reservation_expired": {
      subject = `[${resto}] Demande de réservation expirée${ref}`;
      bodyCore = `Votre demande de réservation en attente${ref} chez ${resto} a expiré sans confirmation.`;
      break;
    }
    case "reservation_canceled": {
      subject = `[${resto}] Réservation annulée${ref}`;
      bodyCore = `Votre réservation${ref} chez ${resto} (${slot}) a bien été annulée.`;
      break;
    }
    case "reservation_modified": {
      if (input.previousServiceStartLabel) {
        subject = `[${resto}] Nouvel horaire de votre réservation${ref}`;
        bodyCore = `Votre réservation${ref} chez ${resto} (${covers}) a été replanifiée du ${input.previousServiceStartLabel} au ${slot}. Votre lien privé de gestion reste valable.`;
      } else {
        subject = `[${resto}] Réservation modifiée${ref}`;
        bodyCore = `Votre réservation${ref} chez ${resto} a été mise à jour : ${covers}, ${slot}.`;
      }
      break;
    }
    case "reservation_reminder": {
      // 08_Paiement §7 : rappel unique — ne pas exposer de données inutiles
      subject = `[${resto}] Rappel de votre réservation${ref}`;
      bodyCore = `Rappel : votre réservation${ref} chez ${resto} est prévue le ${slot}.`;
      break;
    }
    case "member_invitation": {
      subject = `[${resto}] Invitation à rejoindre l'équipe`;
      bodyCore = `Vous êtes invité(e) à rejoindre l'espace ${resto}. Cette invitation expire automatiquement sous 7 jours (J+7).`;
      break;
    }
    case "ownership_transfer_requested": {
      subject = `[${resto}] Demande de transfert de propriété`;
      bodyCore = `Une demande de transfert de propriété de ${resto} a été initiée. Elle expire automatiquement sous 48h sans acceptation authentifiée.`;
      break;
    }
    case "ownership_transfer_accepted": {
      subject = `[${resto}] Transfert de propriété finalisé`;
      bodyCore = `Le transfert de propriété de l'établissement ${resto} a été accepté et finalisé.`;
      break;
    }
    case "ownership_transfer_revoked": {
      subject = `[${resto}] Demande de transfert de propriété révoquée`;
      bodyCore = `La demande de transfert de propriété de ${resto} a été révoquée. Le propriétaire principal reste inchangé.`;
      break;
    }
    case "ownership_transfer_expired": {
      subject = `[${resto}] Demande de transfert de propriété expirée`;
      bodyCore = `La demande de transfert de propriété de ${resto} a expiré après 48h. Le propriétaire principal reste inchangé.`;
      break;
    }
    case "subscription_trial_ending": {
      subject = `[${resto}] Fin prochaine de votre essai Pro`;
      bodyCore = `Votre période d'essai Pro de 14 jours arrive bientôt à échéance. Sans règlement, les nouvelles réservations seront suspendues tout en gardant vos réservations existantes gérables.`;
      break;
    }
    case "subscription_grace_started": {
      subject = `[${resto}] Période de grâce de 72h activée`;
      bodyCore = `Votre cycle d'abonnement (${input.planCode ?? "abonnement"}) est arrivé à échéance. Vous disposez d'une période de grâce de 72 heures pour régulariser.`;
      break;
    }
    case "subscription_restricted": {
      subject = `[${resto}] Mode restreint actif sur votre abonnement`;
      bodyCore = `La période de grâce est écoulée : la création de nouvelles réservations est bloquée jusqu'à régularisation, mais vos réservations existantes restent gérables.`;
      break;
    }
    case "subscription_renewed": {
      subject = `[${resto}] Renouvellement d'abonnement confirmé`;
      bodyCore = `Votre abonnement ${input.planCode ?? ""} pour ${resto} est actif suite à la confirmation serveur de votre règlement.`;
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
    redactedPreview,
  };
}
