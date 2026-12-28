import { z } from "zod";

/**
 * Contrats REST /api/v1 du Lot 10 (L10) — Notifications, Outbox transactionnelle & Rappels uniques.
 * Références : 08_Paiement_notifications_et_taches.md §5-7, 09_Plan_de_tests (NOTIF-001..007),
 *              DEC-033, DEC-054, DEC-055, DEC-056, DEC-071, DEC-072, DEC-079, DEC-087.
 */

export const notificationEventTypeSchema = z.enum([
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
]);

export const notificationChannelSchema = z.enum(["email", "whatsapp"]);

export const notificationOutboxStateSchema = z.enum([
  "pending",
  "leased",
  "delivered",
  "retry_scheduled",
  "uncertain_reconcile",
  "failed_exhausted",
  "canceled",
  "dead_letter",
]);

export const reminderIntentKindSchema = z.enum(["t_minus_24h", "t_minus_2h"]);

export const reminderIntentStateSchema = z.enum([
  "scheduled",
  "sent",
  "uncertain_reconcile",
  "failed_exhausted",
  "canceled",
  "skipped_past_service",
]);

export const notificationAttemptResultStateSchema = z.enum([
  "delivered",
  "failed_confirmed",
  "uncertain_timeout",
  "skipped_canceled",
  "skipped_past_service",
]);

export type NotificationEventTypeDto = z.infer<typeof notificationEventTypeSchema>;
export type NotificationChannelDto = z.infer<typeof notificationChannelSchema>;
export type NotificationOutboxStateDto = z.infer<typeof notificationOutboxStateSchema>;
export type ReminderIntentKindDto = z.infer<typeof reminderIntentKindSchema>;
export type ReminderIntentStateDto = z.infer<typeof reminderIntentStateSchema>;
export type NotificationAttemptResultStateDto = z.infer<
  typeof notificationAttemptResultStateSchema
>;

// --- 1. GET /api/v1/restaurants/{restaurantId}/notifications ---

export const notificationsListQuerySchema = z.object({
  state: z.union([z.literal("all"), notificationOutboxStateSchema]).optional().default("all"),
  eventType: z.union([z.literal("all"), notificationEventTypeSchema]).optional().default("all"),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export type NotificationsListQuery = z.infer<typeof notificationsListQuerySchema>;

export interface NotificationAttemptDto {
  id: string;
  attemptNumber: number;
  startedAt: string;
  finishedAt: string | null;
  resultState: NotificationAttemptResultStateDto;
  providerName: string;
  providerRef: string | null;
  errorCode: string | null;
  metadataRedacted: Record<string, unknown>;
}

export interface NotificationOutboxItemDto {
  id: string;
  eventKey: string;
  eventType: NotificationEventTypeDto;
  entityType: string;
  entityId: string;
  channel: NotificationChannelDto;
  recipientMasked: string | null;
  dueAt: string;
  stopAfterAt: string | null;
  state: NotificationOutboxStateDto;
  attempts: number;
  maxAttempts: number;
  providerRef: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  reconciliationChecks: number;
  deliveredAt: string | null;
  payloadRedacted: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  attemptHistory: NotificationAttemptDto[];
}

export interface ReminderIntentDto {
  id: string;
  reservationId: string;
  reservationReference: string;
  reservationState: string;
  customerName: string;
  outboxId: string | null;
  reminderKind: ReminderIntentKindDto;
  dueAt: string;
  serviceStart: string;
  state: ReminderIntentStateDto;
  providerChannel: NotificationChannelDto;
  logicalKey: string;
  attempts: number;
  maxAttempts: number;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationIncidentDto {
  outboxId: string;
  eventKey: string;
  eventType: NotificationEventTypeDto;
  entityId: string;
  state: "uncertain_reconcile" | "failed_exhausted" | "dead_letter";
  attempts: number;
  maxAttempts: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  reconciliationChecks: number;
  reservationPreservedNotice: string;
  updatedAt: string;
}

export interface NotificationsStatsDto {
  scheduledReminders: number;
  deliveredCount: number;
  uncertainCount: number;
  retryScheduledCount: number;
  failedExhaustedCount: number;
  deadLetterCount: number;
  canceledCount: number;
  incidentsCount: number;
}

export interface NotificationsChannelStatusDto {
  email: {
    enabled: boolean;
    providerMode: "local_email_simulator" | "brevo" | "disabled";
    label: string;
  };
  whatsapp: {
    enabled: false;
    paidFallbackBlocked: true;
    reason: string;
  };
}

export interface NotificationsOverviewData {
  restaurantId: string;
  restaurantName: string;
  timezone: string;
  channels: NotificationsChannelStatusDto;
  stats: NotificationsStatsDto;
  reminders: ReminderIntentDto[];
  outbox: NotificationOutboxItemDto[];
  incidents: NotificationIncidentDto[];
  permissions: {
    canProcessOutbox: boolean;
    canScheduleReminders: boolean;
  };
  simulatorAllowed: boolean;
}

// --- 2. POST /api/v1/restaurants/{restaurantId}/notifications/process ---

export const processNotificationsBodySchema = z.object({
  limit: z.number().int().min(1).max(50).optional().default(20),
  mode: z.enum(["process_due", "reconcile_uncertain", "all"]).optional().default("all"),
  outboxId: z.string().uuid("Identifiant outbox invalide.").optional(),
  nowOverrideIso: z.string().datetime({ offset: true }).optional(),
  simulateOutcome: z
    .enum(["delivered", "failed_confirmed", "uncertain_timeout", "provider_unavailable"])
    .optional(),
  reconcileOutcome: z
    .enum(["delivered", "failed_confirmed", "uncertain", "provider_unavailable"])
    .optional(),
});

export type ProcessNotificationsBody = z.infer<typeof processNotificationsBodySchema>;

export interface ProcessNotificationItemResultDto {
  outboxId: string;
  eventKey: string;
  eventType: NotificationEventTypeDto;
  action:
    | "delivered"
    | "retry_scheduled"
    | "uncertain_reconcile"
    | "failed_exhausted"
    | "canceled"
    | "dead_letter"
    | "reconciled_delivered"
    | "reconciled_retry_scheduled"
    | "reconciled_still_uncertain"
    | "reconciled_dead_letter"
    | "provider_unavailable_incident";
  attempts: number;
  providerRef: string | null;
  errorCode: string | null;
}

export interface ProcessNotificationsResponseData {
  workerLeaseOwner: string;
  processedCount: number;
  deliveredCount: number;
  retryScheduledCount: number;
  uncertainCount: number;
  failedExhaustedCount: number;
  canceledOrSkippedCount: number;
  reconciledCount: number;
  results: ProcessNotificationItemResultDto[];
}

// --- 3. POST /api/v1/restaurants/{restaurantId}/notifications/reminders/{reservationId}/schedule ---

export const scheduleReminderBodySchema = z.object({
  channel: notificationChannelSchema.optional().default("email"),
  explicitImportOptIn: z.boolean().optional().default(false),
  nowOverrideIso: z.string().datetime({ offset: true }).optional(),
});

export type ScheduleReminderBody = z.infer<typeof scheduleReminderBodySchema>;

export interface ScheduleReminderResponseData {
  scheduled: boolean;
  idempotentReplay: boolean;
  reason: string;
  reminder: ReminderIntentDto | null;
  outboxId: string | null;
}
