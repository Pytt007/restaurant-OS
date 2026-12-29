import "server-only";
import { randomUUID } from "node:crypto";
import {
  getActiveEmailProvider,
  isLocalEmailSimulatorAllowed,
  resolveEmailChannelMetadata,
} from "@/lib/email-provider";
import { isWhiteLabelGuestMessagingEnabled } from "@/lib/platform-messaging-quota";
import {
  buildAbsoluteRestaurantLogoUrl,
  isMissingLogoColumnError,
} from "@/lib/restaurant-logo";
import type {
  NotificationAttemptDto,
  NotificationIncidentDto,
  NotificationOutboxItemDto,
  NotificationsOverviewData,
  ProcessNotificationItemResultDto,
  ProcessNotificationsResponseData,
  ReminderIntentDto,
  ScheduleReminderResponseData,
} from "@ros/contracts";
import { withTenantTransaction, type Pool, type PoolClient } from "@ros/db";
import {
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
  type NotificationChannel,
  type NotificationEntityType,
  type NotificationEventType,
  type NotificationOutboxState,
  type ReminderIntentKind,
  type ReminderIntentState,
  type ReservationSource,
  type ReservationState,
} from "@ros/domain";
import { createLogger } from "@ros/observability";
import {
  EmailProviderUnavailableError,
  type NotificationEmailProviderPort,
  type SimulatedEmailOutcome,
  type SimulatedReconciliationStatus,
} from "@ros/providers";

const logger = createLogger();

export class NotificationEngineError extends Error {
  readonly status: number;
  readonly code: "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "BUSINESS_RULE";

  constructor(
    status: number,
    code: NotificationEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "NotificationEngineError";
    this.status = status;
    this.code = code;
  }
}

export interface EnqueueOutboxParams {
  restaurantId: string;
  eventKey: string;
  eventType: NotificationEventType;
  entityType: NotificationEntityType;
  entityId: string;
  channel?: NotificationChannel;
  recipientAddress: string | null;
  dueAtUtc?: Date;
  stopAfterAtUtc?: Date | null;
  payload: Record<string, unknown>;
  maxAttempts?: number;
}

/**
 * Insère une tâche dans `notification_outbox` au sein de la transaction métier courante
 * (idempotent via `UNIQUE(event_key)`). Le payload est systématiquement expurgé avant écriture.
 * Aucun appel fournisseur n'intervient dans la transaction (`08_Paiement §5`, `DEC-079`).
 */
export async function enqueueNotificationOutboxInTx(
  client: PoolClient,
  params: EnqueueOutboxParams,
): Promise<{ id: string; inserted: boolean }> {
  const channel: NotificationChannel = params.channel ?? "email";
  const channelPolicy = evaluateNotificationChannelPolicy({ channel });
  if (!channelPolicy.allowed) {
    throw new NotificationEngineError(422, "BUSINESS_RULE", channelPolicy.reason);
  }

  const dueAt = params.dueAtUtc ?? new Date();
  const maxAttempts = Math.min(
    NOTIFICATION_POLICY_V42.maxAttempts,
    Math.max(1, params.maxAttempts ?? NOTIFICATION_POLICY_V42.maxAttempts),
  );
  const safePayload = redactNotificationPayload(params.payload);

  const insertedRes = await client.query<{ id: string }>(
    `INSERT INTO notification_outbox (
       restaurant_id, event_key, event_type, entity_type, entity_id,
       channel, recipient_address, due_at, stop_after_at, state,
       attempts, max_attempts, payload_redacted
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, 'pending', 0, $10, $11::jsonb)
     ON CONFLICT (event_key) DO NOTHING
     RETURNING id`,
    [
      params.restaurantId,
      params.eventKey,
      params.eventType,
      params.entityType,
      params.entityId,
      channel,
      params.recipientAddress?.trim() || null,
      dueAt.toISOString(),
      params.stopAfterAtUtc ? params.stopAfterAtUtc.toISOString() : null,
      maxAttempts,
      JSON.stringify(safePayload),
    ],
  );

  if (insertedRes.rows[0]) {
    return { id: insertedRes.rows[0].id, inserted: true };
  }

  const existing = await client.query<{ id: string }>(
    `SELECT id FROM notification_outbox WHERE restaurant_id = $1 AND event_key = $2 LIMIT 1`,
    [params.restaurantId, params.eventKey],
  );
  return { id: existing.rows[0]!.id, inserted: false };
}

interface ReminderRowJoined {
  id: string;
  reservation_id: string;
  public_reference: string;
  reservation_state: ReservationState;
  customer_name: string;
  outbox_id: string | null;
  reminder_kind: ReminderIntentKind;
  due_at: Date;
  service_start: Date;
  state: ReminderIntentState;
  provider_channel: NotificationChannel;
  logical_key: string;
  attempts: number;
  last_error_code: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapReminderRow(r: ReminderRowJoined): ReminderIntentDto {
  return {
    id: r.id,
    reservationId: r.reservation_id,
    reservationReference: r.public_reference,
    reservationState: r.reservation_state,
    customerName: r.customer_name,
    outboxId: r.outbox_id,
    reminderKind: r.reminder_kind,
    dueAt: new Date(r.due_at).toISOString(),
    serviceStart: new Date(r.service_start).toISOString(),
    state: r.state,
    providerChannel: r.provider_channel,
    logicalKey: r.logical_key,
    attempts: Number(r.attempts),
    maxAttempts: NOTIFICATION_POLICY_V42.maxAttempts,
    lastErrorCode: r.last_error_code,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function loadReminderDtoByReservationInTx(
  client: PoolClient,
  restaurantId: string,
  reservationId: string,
): Promise<ReminderIntentDto | null> {
  const res = await client.query<ReminderRowJoined>(
    `SELECT ri.id, ri.reservation_id, r.public_reference, r.state AS reservation_state,
            c.name AS customer_name, ri.outbox_id, ri.reminder_kind, ri.due_at,
            ri.service_start, ri.state, ri.provider_channel, ri.logical_key,
            ri.attempts, ri.last_error_code, ri.created_at, ri.updated_at
     FROM reminder_intents ri
     INNER JOIN reservations r ON r.id = ri.reservation_id AND r.restaurant_id = ri.restaurant_id
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE ri.restaurant_id = $1 AND ri.reservation_id = $2
     LIMIT 1`,
    [restaurantId, reservationId],
  );
  return res.rows[0] ? mapReminderRow(res.rows[0]) : null;
}

/**
 * Planification idempotente d'un rappel logique unique pour une réservation (`UNIQUE(reservation_id)`).
 * Respecte strictement `NOTIF-001..003`, `DEC-033`, `DEC-071`, `DEC-087`.
 */
export async function scheduleUniqueReminderInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    reservationId: string;
    channel?: NotificationChannel;
    explicitImportOptIn?: boolean;
    locale?: "fr" | "en";
    nowUtc?: Date;
  },
): Promise<{ httpStatus: 200 | 201; data: ScheduleReminderResponseData }> {
  const nowUtc = params.nowUtc ?? new Date();
  const channel: NotificationChannel = params.channel ?? "email";

  const channelPolicy = evaluateNotificationChannelPolicy({ channel });
  if (!channelPolicy.allowed) {
    throw new NotificationEngineError(422, "BUSINESS_RULE", channelPolicy.reason);
  }

  const resRow = await client.query<{
    id: string;
    public_reference: string;
    service_start: Date;
    party_size: number;
    state: ReservationState;
    source: ReservationSource;
    customer_name: string;
    customer_email: string | null;
    restaurant_name: string;
    timezone: string;
  }>(
    `SELECT r.id, r.public_reference, r.service_start, r.party_size, r.state, r.source,
            c.name AS customer_name, c.email_normalized AS customer_email,
            rest.name AS restaurant_name, rest.timezone
     FROM reservations r
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     INNER JOIN restaurants rest ON rest.id = r.restaurant_id
     WHERE r.id = $1 AND r.restaurant_id = $2
     FOR UPDATE OF r`,
    [params.reservationId, params.restaurantId],
  );

  const reservation = resRow.rows[0];
  if (!reservation) {
    throw new NotificationEngineError(404, "NOT_FOUND", "Réservation introuvable.");
  }

  // Vérifie si un rappel logique unique existe déjà (idempotence stricte UNIQUE(reservation_id))
  const existingReminder = await loadReminderDtoByReservationInTx(
    client,
    params.restaurantId,
    reservation.id,
  );
  if (existingReminder) {
    return {
      httpStatus: 200,
      data: {
        scheduled: existingReminder.state === "scheduled" || existingReminder.state === "sent",
        idempotentReplay: true,
        reason: "already_scheduled",
        reminder: existingReminder,
        outboxId: existingReminder.outboxId,
      },
    };
  }

  const schedule = computeUniqueReminderSchedule({
    startsAtUtc: new Date(reservation.service_start),
    nowUtc,
    reservationState: reservation.state,
    source: reservation.source,
    explicitImportOptIn: Boolean(params.explicitImportOptIn),
  });

  if (!schedule.eligible) {
    return {
      httpStatus: 200,
      data: {
        scheduled: false,
        idempotentReplay: false,
        reason: schedule.reason,
        reminder: null,
        outboxId: null,
      },
    };
  }

  const logicalKey = buildReminderLogicalKey(reservation.id);
  const eventKey = buildNotificationEventKey({
    eventType: "reservation_reminder",
    entityId: reservation.id,
  });

  const outbox = await enqueueNotificationOutboxInTx(client, {
    restaurantId: params.restaurantId,
    eventKey,
    eventType: "reservation_reminder",
    entityType: "reservation",
    entityId: reservation.id,
    channel,
    recipientAddress: reservation.customer_email,
    dueAtUtc: schedule.dueAtUtc,
    stopAfterAtUtc: new Date(reservation.service_start),
    payload: {
      restaurantName: reservation.restaurant_name,
      reference: reservation.public_reference,
      serviceStartIso: new Date(reservation.service_start).toISOString(),
      timezone: reservation.timezone,
      partySize: Number(reservation.party_size),
      reminderKind: schedule.reminderKind,
      ...(params.locale ? { locale: params.locale } : {}),
    },
  });

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO reminder_intents (
       restaurant_id, reservation_id, outbox_id, reminder_kind,
       due_at, service_start, state, provider_channel, logical_key, attempts
     )
     VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, 'scheduled', $7, $8, 0)
     ON CONFLICT (reservation_id) DO NOTHING
     RETURNING id`,
    [
      params.restaurantId,
      reservation.id,
      outbox.id,
      schedule.reminderKind,
      schedule.dueAtUtc.toISOString(),
      new Date(reservation.service_start).toISOString(),
      channel,
      logicalKey,
    ],
  );

  const reminderDto = await loadReminderDtoByReservationInTx(
    client,
    params.restaurantId,
    reservation.id,
  );
  const createdNow = Boolean(inserted.rows[0]);

  return {
    httpStatus: createdNow ? 201 : 200,
    data: {
      scheduled: true,
      idempotentReplay: !createdNow,
      reason: createdNow ? schedule.reminderKind : "already_scheduled",
      reminder: reminderDto,
      outboxId: reminderDto?.outboxId ?? outbox.id,
    },
  };
}

/**
 * Annule immédiatement les rappels et tâches outbox en attente d'une réservation annulée/refusée/expirée
 * (`NOTIF-006`, `08_Paiement §6`).
 */
export async function cancelPendingReservationRemindersInTx(
  client: PoolClient,
  restaurantId: string,
  reservationId: string,
  reasonCode: string,
): Promise<void> {
  await client.query(
    `UPDATE reminder_intents
     SET state = 'canceled', last_error_code = $3, updated_at = now()
     WHERE restaurant_id = $1
       AND reservation_id = $2
       AND state = 'scheduled'`,
    [restaurantId, reservationId, reasonCode],
  );

  await client.query(
    `UPDATE notification_outbox
     SET state = 'canceled',
         last_error_code = $3,
         lease_owner = NULL,
         lease_until = NULL,
         updated_at = now()
     WHERE restaurant_id = $1
       AND entity_type = 'reservation'
       AND entity_id = $2
       AND event_type = 'reservation_reminder'
       AND state IN ('pending', 'retry_scheduled', 'leased', 'uncertain_reconcile')`,
    [restaurantId, reservationId, reasonCode],
  );
}

/**
 * Synchronisation atomique des rappels et notification locale lors d'une replanification (`/reschedule`) :
 * - Annule immédiatement tout ancien rappel en attente / leasé / en retry.
 * - Si la réservation est `confirmed` (hors import sans opt-in) et éligible T-24h / T-2h sur le nouvel horaire,
 *   crée une nouvelle tâche outbox de rappel et met à jour atomiquement l'intention unique `reminder_intents`.
 * - Sinon (ex. `pending` ou nouvel horaire < 2h), marque l'intention de rappel `canceled`.
 * - Enqueue une notification locale `reservation_modified` dans l'outbox (sans appel fournisseur dans la tx).
 */
export async function rescheduleReservationNotificationsNonBlockingInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    restaurantName: string;
    timezone: string;
    reservationId: string;
    publicReference: string;
    reservationState: ReservationState;
    source: ReservationSource;
    previousServiceStartUtc: Date;
    newServiceStartUtc: Date;
    previousServiceName: string;
    newServiceName: string;
    partySize: number;
    newVersion: number;
    customerEmail: string | null;
    nowUtc: Date;
  },
): Promise<void> {
  await client.query("SAVEPOINT sp_l10_reschedule_hook");
  try {
    // 1. Annule systématiquement tout ancien rappel outbox en attente / en cours
    await client.query(
      `UPDATE notification_outbox
       SET state = 'canceled',
           last_error_code = 'reservation_rescheduled',
           lease_owner = NULL,
           lease_until = NULL,
           updated_at = now()
       WHERE restaurant_id = $1
         AND entity_type = 'reservation'
         AND entity_id = $2
         AND event_type = 'reservation_reminder'
         AND state IN ('pending', 'retry_scheduled', 'leased', 'uncertain_reconcile')`,
      [params.restaurantId, params.reservationId],
    );

    // 2. Recalcule l'éligibilité du rappel unique sur le nouvel horaire (DEC-033, DEC-087)
    const schedule = computeUniqueReminderSchedule({
      startsAtUtc: params.newServiceStartUtc,
      nowUtc: params.nowUtc,
      reservationState: params.reservationState,
      source: params.source,
    });

    if (params.reservationState === "confirmed" && params.customerEmail && schedule.eligible) {
      const reminderEventKey = buildNotificationEventKey({
        eventType: "reservation_reminder",
        entityId: params.reservationId,
        discriminator: `reschedule-v${params.newVersion}`,
      });
      const outbox = await enqueueNotificationOutboxInTx(client, {
        restaurantId: params.restaurantId,
        eventKey: reminderEventKey,
        eventType: "reservation_reminder",
        entityType: "reservation",
        entityId: params.reservationId,
        channel: "email",
        recipientAddress: params.customerEmail,
        dueAtUtc: schedule.dueAtUtc,
        stopAfterAtUtc: params.newServiceStartUtc,
        payload: {
          restaurantName: params.restaurantName,
          reference: params.publicReference,
          serviceStartIso: params.newServiceStartUtc.toISOString(),
          timezone: params.timezone,
          partySize: params.partySize,
          reminderKind: schedule.reminderKind,
          rescheduledFromIso: params.previousServiceStartUtc.toISOString(),
        },
      });

      const logicalKey = buildReminderLogicalKey(params.reservationId);
      await client.query(
        `INSERT INTO reminder_intents (
           restaurant_id, reservation_id, outbox_id, reminder_kind,
           due_at, service_start, state, provider_channel, logical_key, attempts, last_error_code
         )
         VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, 'scheduled', 'email', $7, 0, NULL)
         ON CONFLICT (reservation_id)
         DO UPDATE SET
           outbox_id = EXCLUDED.outbox_id,
           reminder_kind = EXCLUDED.reminder_kind,
           due_at = EXCLUDED.due_at,
           service_start = EXCLUDED.service_start,
           state = 'scheduled',
           attempts = 0,
           last_error_code = NULL,
           updated_at = now()`,
        [
          params.restaurantId,
          params.reservationId,
          outbox.id,
          schedule.reminderKind,
          schedule.dueAtUtc.toISOString(),
          params.newServiceStartUtc.toISOString(),
          logicalKey,
        ],
      );
    } else {
      await client.query(
        `UPDATE reminder_intents
         SET state = 'canceled',
             outbox_id = NULL,
             last_error_code = 'reservation_rescheduled',
             updated_at = now()
         WHERE restaurant_id = $1
           AND reservation_id = $2
           AND state NOT IN ('sent', 'canceled', 'skipped_past_service')`,
        [params.restaurantId, params.reservationId],
      );
    }

    // 3. Notification locale de changement d'horaire dans l'outbox (hors import auto DEC-087)
    if (params.source !== "imported" && params.customerEmail) {
      const modEventKey = buildNotificationEventKey({
        eventType: "reservation_modified",
        entityId: params.reservationId,
        discriminator: `reschedule-v${params.newVersion}`,
      });
      await enqueueNotificationOutboxInTx(client, {
        restaurantId: params.restaurantId,
        eventKey: modEventKey,
        eventType: "reservation_modified",
        entityType: "reservation",
        entityId: params.reservationId,
        channel: "email",
        recipientAddress: params.customerEmail,
        dueAtUtc: params.nowUtc,
        stopAfterAtUtc: params.newServiceStartUtc,
        payload: {
          restaurantName: params.restaurantName,
          reference: params.publicReference,
          previousServiceStartIso: params.previousServiceStartUtc.toISOString(),
          serviceStartIso: params.newServiceStartUtc.toISOString(),
          previousServiceName: params.previousServiceName,
          newServiceName: params.newServiceName,
          timezone: params.timezone,
          partySize: params.partySize,
          hasSecurePrivateLink: true,
        },
      });
    }

    await client.query("RELEASE SAVEPOINT sp_l10_reschedule_hook");
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT sp_l10_reschedule_hook").catch(() => undefined);
    logger.warn("Echec non-bloquant lors de la synchronisation notifications/rappels de replanification", {
      context: {
        restaurantId: params.restaurantId,
        reservationId: params.reservationId,
        errorName: err instanceof Error ? err.name : "UnknownError",
      },
    });
  }
}

/**
 * Hook transactionnel NON-BLOQUANT appelé par le moteur de réservation (NOTIF-007, DEC-087).
 * Protégé par un `SAVEPOINT` PostgreSQL : un échec technique de notification n'annule ni ne
 * bloque JAMAIS la réservation métier !
 */
export async function enqueueReservationLifecycleNonBlockingInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    restaurantName: string;
    timezone: string;
    reservationId: string;
    publicReference: string;
    reservationState: ReservationState;
    source: ReservationSource;
    serviceStartUtc: Date;
    partySize: number;
    expiresAtUtc: Date | null;
    customerEmail: string | null;
    eventType:
      | "reservation_pending"
      | "reservation_confirmed"
      | "reservation_rejected"
      | "reservation_expired"
      | "reservation_canceled"
      | "reservation_modified";
    versionDiscriminator?: string;
    locale?: "fr" | "en";
    nowUtc: Date;
  },
): Promise<void> {
  // DEC-087 : aucune notification automatique lors d'imports
  if (params.source === "imported") {
    return;
  }

  await client.query("SAVEPOINT sp_l10_notif_hook");
  try {
    if (
      params.eventType === "reservation_canceled" ||
      params.eventType === "reservation_rejected" ||
      params.eventType === "reservation_expired"
    ) {
      await cancelPendingReservationRemindersInTx(
        client,
        params.restaurantId,
        params.reservationId,
        `reservation_${params.reservationState}`,
      );
    }

    if (params.customerEmail) {
      const eventKey = buildNotificationEventKey({
        eventType: params.eventType,
        entityId: params.reservationId,
        ...(params.versionDiscriminator ? { discriminator: params.versionDiscriminator } : {}),
      });
      await enqueueNotificationOutboxInTx(client, {
        restaurantId: params.restaurantId,
        eventKey,
        eventType: params.eventType,
        entityType: "reservation",
        entityId: params.reservationId,
        channel: "email",
        recipientAddress: params.customerEmail,
        dueAtUtc: params.nowUtc,
        stopAfterAtUtc:
          params.eventType === "reservation_pending" ? params.expiresAtUtc ?? params.serviceStartUtc : null,
        payload: {
          restaurantName: params.restaurantName,
          reference: params.publicReference,
          serviceStartIso: params.serviceStartUtc.toISOString(),
          timezone: params.timezone,
          partySize: params.partySize,
          expiresAtIso: params.expiresAtUtc ? params.expiresAtUtc.toISOString() : null,
          hasSecurePrivateLink: params.eventType === "reservation_confirmed",
          ...(params.locale ? { locale: params.locale } : {}),
        },
      });
    }

    // Planifie automatiquement le rappel unique dès que la réservation est confirmée (DEC-033)
    if (params.eventType === "reservation_confirmed" && params.customerEmail) {
      await scheduleUniqueReminderInTx(client, {
        restaurantId: params.restaurantId,
        reservationId: params.reservationId,
        channel: "email",
        ...(params.locale ? { locale: params.locale } : {}),
        nowUtc: params.nowUtc,
      });
    }

    await client.query("RELEASE SAVEPOINT sp_l10_notif_hook");
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT sp_l10_notif_hook").catch(() => undefined);
    // NOTIF-007 : incident technique journalisé, réservation métier strictement conservée
    logger.warn("Echec non-bloquant lors de l'enqueue notification outbox (NOTIF-007)", {
      context: {
        restaurantId: params.restaurantId,
        reservationId: params.reservationId,
        eventType: params.eventType,
        errorName: err instanceof Error ? err.name : "UnknownError",
      },
    });
  }
}

/**
 * Hook transactionnel NON-BLOQUANT (Vague 1) : programme automatiquement un e-mail unique
 * de demande d'avis Google post-visite dès qu'une réservation passe en `completed`,
 * si l'établissement a activé l'option et renseigné une URL HTTPS Google valide.
 */
export async function enqueueGoogleReviewRequestNonBlockingInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    restaurantName: string;
    timezone: string;
    reservationId: string;
    publicReference: string;
    source: ReservationSource;
    customerName: string;
    customerEmail: string | null;
    nowUtc: Date;
  },
): Promise<void> {
  if (params.source === "imported" || !params.customerEmail) {
    return;
  }

  await client.query("SAVEPOINT sp_l16_google_review_hook");
  try {
    const colRes = await client.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM pg_attribute
         WHERE attrelid = to_regclass('public.restaurants')
           AND attname = 'google_review_enabled'
           AND NOT attisdropped
       ) AS ok`,
    );
    if (!colRes.rows[0]?.ok) {
      await client.query("RELEASE SAVEPOINT sp_l16_google_review_hook");
      return;
    }

    const filterColRes = await client.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM pg_attribute
         WHERE attrelid = to_regclass('public.restaurants')
           AND attname = 'review_filter_enabled'
           AND NOT attisdropped
       ) AS ok`,
    );
    const hasFilterCol = Boolean(filterColRes.rows[0]?.ok);

    const cfgRes = await client.query<{
      slug: string | null;
      google_review_enabled: boolean;
      google_review_url: string | null;
      google_review_delay_hours: number;
      review_filter_enabled?: boolean;
    }>(
      hasFilterCol
        ? `SELECT slug, google_review_enabled, google_review_url, google_review_delay_hours, review_filter_enabled
           FROM restaurants
           WHERE id = $1
           LIMIT 1`
        : `SELECT slug, google_review_enabled, google_review_url, google_review_delay_hours
           FROM restaurants
           WHERE id = $1
           LIMIT 1`,
      [params.restaurantId],
    );
    const cfg = cfgRes.rows[0];
    if (!cfg?.google_review_enabled) {
      await client.query("RELEASE SAVEPOINT sp_l16_google_review_hook");
      return;
    }

    const appBaseUrl =
      process.env.APP_URL?.trim().replace(/\/+$/, "") ||
      process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") ||
      "";
    const directGoogleUrl =
      cfg.google_review_url?.trim() && /^https:\/\/\S+$/i.test(cfg.google_review_url.trim())
        ? cfg.google_review_url.trim()
        : null;
    const useSmartFilter = Boolean(cfg.review_filter_enabled ?? false);
    const smartFilterUrl =
      useSmartFilter && cfg.slug && /^https?:\/\/\S+$/i.test(appBaseUrl)
        ? `${appBaseUrl}/r/${encodeURIComponent(cfg.slug)}/avis?ref=${encodeURIComponent(params.publicReference)}`
        : null;
    const reviewUrl = smartFilterUrl ?? directGoogleUrl;
    if (!reviewUrl) {
      await client.query("RELEASE SAVEPOINT sp_l16_google_review_hook");
      return;
    }

    const delayHours = Math.max(0, Math.min(24, Number(cfg.google_review_delay_hours ?? 2)));
    const dueAtUtc = new Date(params.nowUtc.getTime() + delayHours * 60 * 60 * 1000);
    const eventKey = buildNotificationEventKey({
      eventType: "google_review_request",
      entityId: params.reservationId,
    });

    await enqueueNotificationOutboxInTx(client, {
      restaurantId: params.restaurantId,
      eventKey,
      eventType: "google_review_request",
      entityType: "reservation",
      entityId: params.reservationId,
      channel: "email",
      recipientAddress: params.customerEmail,
      dueAtUtc,
      stopAfterAtUtc: null,
      payload: {
        restaurantName: params.restaurantName,
        reference: params.publicReference,
        customerName: params.customerName,
        timezone: params.timezone,
        googleReviewUrl: reviewUrl,
      },
    });

    await client.query("RELEASE SAVEPOINT sp_l16_google_review_hook");
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT sp_l16_google_review_hook").catch(() => undefined);
    logger.warn("Echec non-bloquant lors de la planification d'avis Google post-visite", {
      context: {
        restaurantId: params.restaurantId,
        reservationId: params.reservationId,
        errorName: err instanceof Error ? err.name : "UnknownError",
      },
    });
  }
}

interface LeasedOutboxJob {
  id: string;
  eventKey: string;
  eventType: NotificationEventType;
  entityType: NotificationEntityType;
  entityId: string;
  channel: NotificationChannel;
  recipientAddress: string | null;
  dueAt: Date;
  stopAfterAt: Date | null;
  previousState: NotificationOutboxState;
  attempts: number;
  maxAttempts: number;
  providerRef: string | null;
  reconciliationChecks: number;
  payloadRedacted: Record<string, unknown>;
}

/**
 * Traitement atomique d'un lot outbox pour un restaurant (DEC-054..056, DEC-072, DEC-079, NOTIF-004..007) :
 *   1. Transaction 1 : leasing atomique `FOR UPDATE SKIP LOCKED` avec `lease_owner` + `lease_until`
 *   2. Hors transaction : relecture état réel réservation + appel simulateur local (`sendNotification` ou `fetchMessageStatus`)
 *   3. Transaction 2 : insertion append-only `notification_attempts` + mise à jour `notification_outbox` + sync `reminder_intents`
 */
export async function processDueNotificationOutbox(
  pool: Pool,
  params: {
    restaurantId: string;
    limit?: number;
    mode?: "process_due" | "reconcile_uncertain" | "all";
    outboxId?: string | undefined;
    nowUtc?: Date;
    workerLeaseOwner?: string;
    simulateOutcome?: SimulatedEmailOutcome | undefined;
    reconcileOutcome?: SimulatedReconciliationStatus | undefined;
    emailProvider?: NotificationEmailProviderPort;
  },
): Promise<ProcessNotificationsResponseData> {
  const provider = params.emailProvider ?? getActiveEmailProvider();
  const nowUtc = params.nowUtc ?? new Date();
  const limit = Math.min(50, Math.max(1, params.limit ?? 20));
  const mode = params.mode ?? "all";
  const workerLeaseOwner =
    params.workerLeaseOwner?.trim() || `local-worker-${randomUUID().slice(0, 8)}`;
  const leaseUntil = new Date(
    nowUtc.getTime() + NOTIFICATION_POLICY_V42.leaseDurationSeconds * 1000,
  );

  // --- Phase 1 : Leasing atomique FOR UPDATE SKIP LOCKED ---
  const leasedJobs = await withTenantTransaction(pool, params.restaurantId, async (client) => {
    const modeCondition =
      mode === "reconcile_uncertain"
        ? `state = 'uncertain_reconcile' AND (lease_until IS NULL OR lease_until <= $2::timestamptz)`
        : mode === "process_due"
          ? `(
               (state IN ('pending', 'retry_scheduled') AND due_at <= $2::timestamptz)
               OR (state = 'leased' AND lease_until <= $2::timestamptz)
             )`
          : `(
               (state IN ('pending', 'retry_scheduled') AND due_at <= $2::timestamptz)
               OR (state = 'leased' AND lease_until <= $2::timestamptz)
               OR (state = 'uncertain_reconcile' AND (lease_until IS NULL OR lease_until <= $2::timestamptz))
             )`;

    const queryParams: unknown[] = [params.restaurantId, nowUtc.toISOString(), limit];
    let filterOutboxSql = "";
    if (params.outboxId) {
      queryParams.push(params.outboxId);
      filterOutboxSql = ` AND id = $${queryParams.length}::uuid`;
    }

    const selected = await client.query<{
      id: string;
      event_key: string;
      event_type: NotificationEventType;
      entity_type: NotificationEntityType;
      entity_id: string;
      channel: NotificationChannel;
      recipient_address: string | null;
      due_at: Date;
      stop_after_at: Date | null;
      state: NotificationOutboxState;
      attempts: number;
      max_attempts: number;
      provider_ref: string | null;
      reconciliation_checks: number;
      payload_redacted: Record<string, unknown>;
    }>(
      `SELECT id, event_key, event_type, entity_type, entity_id, channel,
              recipient_address, due_at, stop_after_at, state, attempts, max_attempts,
              provider_ref, reconciliation_checks, payload_redacted
       FROM notification_outbox
       WHERE restaurant_id = $1
         AND (${modeCondition})
         ${filterOutboxSql}
       ORDER BY due_at ASC, created_at ASC
       LIMIT $3
       FOR UPDATE SKIP LOCKED`,
      queryParams,
    );

    const jobs: LeasedOutboxJob[] = [];
    for (const row of selected.rows) {
      const nextLeaseState =
        row.state === "uncertain_reconcile" ? "uncertain_reconcile" : "leased";
      await client.query(
        `UPDATE notification_outbox
         SET state = $3,
             lease_owner = $4,
             lease_until = $5::timestamptz,
             updated_at = now()
         WHERE id = $1 AND restaurant_id = $2`,
        [row.id, params.restaurantId, nextLeaseState, workerLeaseOwner, leaseUntil.toISOString()],
      );

      jobs.push({
        id: row.id,
        eventKey: row.event_key,
        eventType: row.event_type,
        entityType: row.entity_type,
        entityId: row.entity_id,
        channel: row.channel,
        recipientAddress: row.recipient_address,
        dueAt: new Date(row.due_at),
        stopAfterAt: row.stop_after_at ? new Date(row.stop_after_at) : null,
        previousState: row.state,
        attempts: Number(row.attempts),
        maxAttempts: Number(row.max_attempts),
        providerRef: row.provider_ref,
        reconciliationChecks: Number(row.reconciliation_checks),
        payloadRedacted: row.payload_redacted ?? {},
      });
    }

    return jobs;
  });

  const results: ProcessNotificationItemResultDto[] = [];
  let deliveredCount = 0;
  let retryScheduledCount = 0;
  let uncertainCount = 0;
  let failedExhaustedCount = 0;
  let canceledOrSkippedCount = 0;
  let reconciledCount = 0;

  // --- Phase 2 & 3 : Exécution HORS transaction + persistance atomique ---
  for (const job of leasedJobs) {
    // Relecture fraîche de l'état réel en base (outbox lease + restaurant + réservation — anti-course P1-7)
    const liveContext = await withTenantTransaction(
      pool,
      params.restaurantId,
      async (client) => {
        const outboxRes = await client.query<{
          state: NotificationOutboxState;
          lease_owner: string | null;
        }>(
          `SELECT state, lease_owner
           FROM notification_outbox
           WHERE id = $1 AND restaurant_id = $2
           LIMIT 1`,
          [job.id, params.restaurantId],
        );

        type RestNotifRow = {
          name: string;
          timezone: string;
          slug: string | null;
          current_plan_code: string;
          logo_updated_at?: Date | null;
        };
        let restRes;
        try {
          restRes = await client.query<RestNotifRow>(
            `SELECT name, timezone, slug, current_plan_code, logo_updated_at FROM restaurants WHERE id = $1 LIMIT 1`,
            [params.restaurantId],
          );
        } catch (err) {
          if (!isMissingLogoColumnError(err)) throw err;
          restRes = await client.query<RestNotifRow>(
            `SELECT name, timezone, slug, current_plan_code FROM restaurants WHERE id = $1 LIMIT 1`,
            [params.restaurantId],
          );
        }
        let reservationState: ReservationState | null = null;
        let reservationStart: Date | null = null;
        let reservationRef: string | null = null;
        let partySize: number | null = null;

        if (job.entityType === "reservation") {
          const rRes = await client.query<{
            state: ReservationState;
            service_start: Date;
            public_reference: string;
            party_size: number;
          }>(
            `SELECT state, service_start, public_reference, party_size
             FROM reservations
             WHERE id = $1 AND restaurant_id = $2
             LIMIT 1`,
            [job.entityId, params.restaurantId],
          );
          if (rRes.rows[0]) {
            reservationState = rRes.rows[0].state;
            reservationStart = new Date(rRes.rows[0].service_start);
            reservationRef = rRes.rows[0].public_reference;
            partySize = Number(rRes.rows[0].party_size);
          }
        }

        return {
          outboxState: outboxRes.rows[0]?.state ?? null,
          outboxLeaseOwner: outboxRes.rows[0]?.lease_owner ?? null,
          restaurantName: restRes.rows[0]?.name ?? "DJI'DÈDI",
          restaurantSlug: restRes.rows[0]?.slug ?? null,
          currentPlanCode: restRes.rows[0]?.current_plan_code ?? "starter",
          logoUpdatedAt: restRes.rows[0]?.logo_updated_at ?? null,
          timezone: restRes.rows[0]?.timezone ?? "Africa/Abidjan",
          reservationState,
          reservationStart,
          reservationRef,
          partySize,
        };
      },
      { readOnly: true },
    );

    const expectedLeaseState: NotificationOutboxState =
      job.previousState === "uncertain_reconcile" ? "uncertain_reconcile" : "leased";

    // Garde anti-course P1-7 : si une transition concurrente a annulé la tâche ou révoqué notre bail
    // entre Phase 1 et Phase 2, ne jamais appeler le fournisseur ni réécrire l'état.
    if (
      liveContext.outboxState !== expectedLeaseState ||
      liveContext.outboxLeaseOwner !== workerLeaseOwner
    ) {
      canceledOrSkippedCount += 1;
      results.push({
        outboxId: job.id,
        eventKey: job.eventKey,
        eventType: job.eventType,
        action: "canceled",
        attempts: job.attempts,
        providerRef: job.providerRef,
        errorCode:
          liveContext.outboxState === "canceled"
            ? "canceled_concurrently"
            : "lease_lost_before_send",
      });
      continue;
    }

    const effectiveStopAfter =
      job.eventType === "reservation_reminder"
        ? liveContext.reservationStart ?? job.stopAfterAt
        : job.stopAfterAt;

    // --- Cas A : Rapprochement fournisseur sur statut `uncertain_reconcile` (DEC-056, NOTIF-005) ---
    if (job.previousState === "uncertain_reconcile") {
      reconciledCount += 1;
      const providerRef = job.providerRef ?? `missing-ref-${job.id}`;
      const statusRes = await provider.fetchMessageStatus(providerRef, params.reconcileOutcome);
      const rawDecision = evaluateReconciliationDecision({
        attemptsUsed: job.attempts,
        maxAttempts: job.maxAttempts,
        reconciliationChecksSoFar: job.reconciliationChecks,
        providerStatus: statusRes.status,
        nowUtc,
        stopAfterAtUtc: effectiveStopAfter,
      });

      // P1-7 : ne jamais replanifier un retry de rappel si la réservation n'est plus `confirmed`
      const decision =
        job.eventType === "reservation_reminder" &&
        rawDecision.nextOutboxState === "retry_scheduled" &&
        liveContext.reservationState !== "confirmed"
          ? {
              ...rawDecision,
              nextOutboxState: "canceled" as const,
              nextReminderState: "canceled" as const,
              nextDueAtUtc: null,
            }
          : rawDecision;

      await withTenantTransaction(pool, params.restaurantId, async (client) => {
        const nextPayload = redactNotificationPayload({
          ...job.payloadRedacted,
          lastReconciliation: {
            checkedAtIso: nowUtc.toISOString(),
            providerStatus: statusRes.status,
            blindRetryPrevented: decision.blindRetryPrevented,
          },
        });

        const updOutbox = await client.query<{ state: NotificationOutboxState }>(
          `UPDATE notification_outbox
           SET state = $3,
               due_at = COALESCE($4::timestamptz, due_at),
               reconciliation_checks = reconciliation_checks + 1,
               last_error_code = $5,
               last_error_message = $6,
               delivered_at = CASE WHEN $3 = 'delivered' THEN $7::timestamptz ELSE delivered_at END,
               payload_redacted = $8::jsonb,
               lease_owner = NULL,
               lease_until = NULL,
               updated_at = now()
           WHERE id = $1
             AND restaurant_id = $2
             AND state = 'uncertain_reconcile'
             AND lease_owner = $9
           RETURNING state`,
          [
            job.id,
            params.restaurantId,
            decision.nextOutboxState,
            decision.nextDueAtUtc ? decision.nextDueAtUtc.toISOString() : null,
            decision.nextOutboxState === "delivered" ? null : statusRes.errorCode ?? statusRes.status,
            decision.blindRetryPrevented
              ? "Statut fournisseur incertain non confirmé : aucun retry aveugle effectué (DEC-056)."
              : null,
            nowUtc.toISOString(),
            JSON.stringify(nextPayload),
            workerLeaseOwner,
          ],
        );

        if (job.eventType === "reservation_reminder" && (updOutbox.rowCount ?? 0) > 0) {
          await client.query(
            `UPDATE reminder_intents
             SET state = $3,
                 last_error_code = $4,
                 updated_at = now()
             WHERE restaurant_id = $1
               AND reservation_id = $2
               AND state NOT IN ('canceled', 'skipped_past_service')`,
            [
              params.restaurantId,
              job.entityId,
              decision.nextReminderState,
              decision.nextOutboxState === "delivered" ? null : statusRes.errorCode ?? statusRes.status,
            ],
          );
        }
      });

      const action: ProcessNotificationItemResultDto["action"] =
        decision.nextOutboxState === "delivered"
          ? "reconciled_delivered"
          : decision.nextOutboxState === "retry_scheduled"
            ? "reconciled_retry_scheduled"
            : decision.nextOutboxState === "dead_letter"
              ? "reconciled_dead_letter"
              : "reconciled_still_uncertain";

      if (decision.nextOutboxState === "delivered") deliveredCount += 1;
      else if (decision.nextOutboxState === "retry_scheduled") retryScheduledCount += 1;
      else if (decision.nextOutboxState === "uncertain_reconcile") uncertainCount += 1;
      else if (decision.nextOutboxState === "failed_exhausted") failedExhaustedCount += 1;
      else if (decision.nextOutboxState === "canceled") canceledOrSkippedCount += 1;

      results.push({
        outboxId: job.id,
        eventKey: job.eventKey,
        eventType: job.eventType,
        action,
        attempts: job.attempts,
        providerRef: job.providerRef,
        errorCode: decision.nextOutboxState === "delivered" ? null : statusRes.errorCode ?? null,
      });
      continue;
    }

    // --- Cas B : Garde pré-envoi sur l'état métier réel (NOTIF-006, DEC-055, DEC-071, DEC-072) ---
    const guard = evaluatePreSendGuard({
      eventType: job.eventType,
      channel: job.channel,
      recipientAddress: job.recipientAddress,
      nowUtc,
      stopAfterAtUtc: effectiveStopAfter,
      reservationState: liveContext.reservationState,
    });

    if (!guard.proceed) {
      await withTenantTransaction(pool, params.restaurantId, async (client) => {
        await client.query(
          `UPDATE notification_outbox
           SET state = $3,
               last_error_code = $4,
               last_error_message = $5,
               lease_owner = NULL,
               lease_until = NULL,
               updated_at = now()
           WHERE id = $1
             AND restaurant_id = $2
             AND state = 'leased'
             AND lease_owner = $6`,
          [
            job.id,
            params.restaurantId,
            guard.nextOutboxState,
            guard.reason,
            guard.reason === "past_service_start"
              ? "Envoi stoppé : début du service atteint ou dépassé (DEC-055, DEC-072)."
              : guard.reason === "reservation_canceled_or_invalid"
                ? "Envoi annulé : réservation annulée, refusée, expirée, clôturée ou non confirmée (NOTIF-006)."
                : "Envoi annulé par politique de canal ou destinataire manquant.",
            workerLeaseOwner,
          ],
        );

        if (job.eventType === "reservation_reminder") {
          await client.query(
            `UPDATE reminder_intents
             SET state = $3,
                 last_error_code = $4,
                 updated_at = now()
             WHERE restaurant_id = $1
               AND reservation_id = $2
               AND state NOT IN ('sent', 'canceled', 'skipped_past_service')`,
            [params.restaurantId, job.entityId, guard.nextReminderState, guard.reason],
          );
        }
      });

      canceledOrSkippedCount += 1;
      results.push({
        outboxId: job.id,
        eventKey: job.eventKey,
        eventType: job.eventType,
        action: "canceled",
        attempts: job.attempts,
        providerRef: job.providerRef,
        errorCode: guard.reason,
      });
      continue;
    }

    // --- Cas C : Rendu sécurisé & appel fournisseur e-mail HORS transaction DB ---
    const appBaseUrl = process.env.APP_URL?.trim().replace(/\/+$/, "") ?? "";
    const publicBookingUrl =
      liveContext.restaurantSlug && /^https?:\/\//i.test(appBaseUrl)
        ? `${appBaseUrl}/r/${encodeURIComponent(liveContext.restaurantSlug)}`
        : null;
    const brandLogoUrl = liveContext.restaurantSlug
      ? buildAbsoluteRestaurantLogoUrl(
          appBaseUrl,
          liveContext.restaurantSlug,
          liveContext.logoUpdatedAt,
        )
      : null;

    const rendered = renderNotificationTemplate({
      eventType: job.eventType,
      restaurantName: liveContext.restaurantName,
      brandLogoUrl,
      whiteLabel: isWhiteLabelGuestMessagingEnabled(liveContext.currentPlanCode),
      locale: job.payloadRedacted.locale === "en" ? "en" : "fr",
      reference:
        liveContext.reservationRef ??
        (typeof job.payloadRedacted.reference === "string" ? job.payloadRedacted.reference : null),
      customerName:
        typeof job.payloadRedacted.customerName === "string"
          ? job.payloadRedacted.customerName
          : null,
      serviceStartLabel: liveContext.reservationStart
        ? liveContext.reservationStart.toISOString()
        : typeof job.payloadRedacted.serviceStartIso === "string"
          ? job.payloadRedacted.serviceStartIso
          : null,
      previousServiceStartLabel:
        typeof job.payloadRedacted.previousServiceStartIso === "string"
          ? job.payloadRedacted.previousServiceStartIso
          : null,
      partySize:
        liveContext.partySize ??
        (typeof job.payloadRedacted.partySize === "number" ? job.payloadRedacted.partySize : null),
      expiresAtLabel:
        typeof job.payloadRedacted.expiresAtIso === "string"
          ? job.payloadRedacted.expiresAtIso
          : null,
      planCode:
        typeof job.payloadRedacted.planCode === "string" ? job.payloadRedacted.planCode : null,
      timezone: liveContext.timezone,
      publicBookingUrl,
      googleReviewUrl:
        typeof job.payloadRedacted.googleReviewUrl === "string"
          ? job.payloadRedacted.googleReviewUrl
          : null,
      waitlistPreferredWindow:
        typeof job.payloadRedacted.waitlistPreferredWindow === "string"
          ? job.payloadRedacted.waitlistPreferredWindow
          : null,
      depositAmountXof:
        typeof job.payloadRedacted.depositAmountXof === "number"
          ? job.payloadRedacted.depositAmountXof
          : null,
      depositReference:
        typeof job.payloadRedacted.depositReference === "string"
          ? job.payloadRedacted.depositReference
          : null,
      depositPaymentMethod:
        typeof job.payloadRedacted.depositPaymentMethod === "string"
          ? job.payloadRedacted.depositPaymentMethod
          : null,
      hasSecurePrivateLink: Boolean(job.payloadRedacted.hasSecurePrivateLink),
    });

    const startedAt = nowUtc;
    const nextAttemptNumber = job.attempts + 1;
    let deliveryOutcome: "delivered" | "failed_confirmed" | "uncertain_timeout" = "delivered";
    let attemptProviderRef: string | null = null;
    let errorCode: string | null = null;
    let errorMessage: string | null = null;
    let providerDownIncident = false;

    try {
      const sendRes = await provider.sendNotification({
        idempotencyKey: `${job.eventKey}:attempt:${nextAttemptNumber}`,
        to: job.recipientAddress!,
        subject: rendered.subject,
        textBody: rendered.textBody,
        htmlBody: rendered.htmlBody,
        simulateOutcome: params.simulateOutcome,
      });
      deliveryOutcome = sendRes.deliveryOutcome;
      attemptProviderRef = sendRes.providerRef;
      errorCode = sendRes.errorCode ?? null;
      if (deliveryOutcome === "uncertain_timeout") {
        errorMessage =
          "Réponse fournisseur incertaine (timeout) : rapprochement serveur obligatoire avant tout retry (DEC-056).";
      } else if (deliveryOutcome === "failed_confirmed") {
        errorMessage = "Échec d'envoi confirmé par le fournisseur local simulé.";
      }
    } catch (err) {
      if (err instanceof EmailProviderUnavailableError) {
        providerDownIncident = true;
        deliveryOutcome = "failed_confirmed";
        errorCode = err.code;
        errorMessage =
          "Fournisseur e-mail indisponible : incident technique journalisé, réservation métier strictement conservée (NOTIF-007).";
      } else {
        throw err;
      }
    }

    const finishedAt = nowUtc;
    const transition = evaluateAttemptTransition({
      previousAttempts: job.attempts,
      maxAttempts: job.maxAttempts,
      outcome: deliveryOutcome,
      nowUtc: finishedAt,
      stopAfterAtUtc: effectiveStopAfter,
    });

    // --- Persistance atomique du résultat + journal append-only `notification_attempts` ---
    // Garde anti-course P1-7 : ne jamais écraser un état `canceled` posé concurremment par une
    // transition métier pendant l'appel fournisseur (revival de retry strictement impossible).
    const persistedOutboxState: NotificationOutboxState | null = await withTenantTransaction(
      pool,
      params.restaurantId,
      async (client) => {
      await client.query(
        `INSERT INTO notification_attempts (
           restaurant_id, outbox_id, attempt_number, started_at, finished_at,
           result_state, provider_name, provider_ref, error_code, metadata_redacted
         )
         VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7, $8, $9, $10::jsonb)
         ON CONFLICT (outbox_id, attempt_number) DO NOTHING`,
        [
          params.restaurantId,
          job.id,
          transition.attemptNumber,
          startedAt.toISOString(),
          finishedAt.toISOString(),
          deliveryOutcome,
          provider.providerName,
          attemptProviderRef,
          errorCode,
          JSON.stringify(
            redactNotificationPayload({
              preview: rendered.redactedPreview,
              providerUnavailable: providerDownIncident,
              stoppedByServiceStart: transition.stoppedByServiceStart,
            }),
          ),
        ],
      );

      // Si une transition concurrente a basculé la réservation vers un état non-confirmed
      // pendant l'appel fournisseur et que la tentative a échoué, annuler plutôt que replanifier.
      let effectiveNextOutboxState = transition.nextOutboxState;
      let effectiveNextReminderState = transition.nextReminderState;
      let effectiveNextDueAt = transition.nextDueAtUtc;

      if (
        job.eventType === "reservation_reminder" &&
        effectiveNextOutboxState === "retry_scheduled"
      ) {
        const resNow = await client.query<{ state: ReservationState }>(
          `SELECT state FROM reservations WHERE id = $1 AND restaurant_id = $2 LIMIT 1`,
          [job.entityId, params.restaurantId],
        );
        if (resNow.rows[0]?.state !== "confirmed") {
          effectiveNextOutboxState = "canceled";
          effectiveNextReminderState = "canceled";
          effectiveNextDueAt = null;
        }
      }

      const outboxUpd = await client.query<{ state: NotificationOutboxState }>(
        `UPDATE notification_outbox
         SET state = $3,
             attempts = $4,
             due_at = COALESCE($5::timestamptz, due_at),
             provider_ref = COALESCE($6, provider_ref),
             last_error_code = $7,
             last_error_message = $8,
             delivered_at = CASE WHEN $3 = 'delivered' THEN $9::timestamptz ELSE delivered_at END,
             lease_owner = NULL,
             lease_until = NULL,
             updated_at = now()
         WHERE id = $1
           AND restaurant_id = $2
           AND state = 'leased'
           AND lease_owner = $10
         RETURNING state`,
        [
          job.id,
          params.restaurantId,
          effectiveNextOutboxState,
          transition.attemptNumber,
          effectiveNextDueAt ? effectiveNextDueAt.toISOString() : null,
          attemptProviderRef,
          effectiveNextOutboxState === "delivered" ? null : errorCode,
          effectiveNextOutboxState === "delivered" ? null : errorMessage,
          finishedAt.toISOString(),
          workerLeaseOwner,
        ],
      );

      const nextState = outboxUpd.rows[0]?.state ?? null;

      if (job.eventType === "reservation_reminder" && nextState !== null) {
        await client.query(
          `UPDATE reminder_intents
           SET state = $3,
               attempts = $4,
               due_at = COALESCE($5::timestamptz, due_at),
               last_error_code = $6,
               updated_at = now()
           WHERE restaurant_id = $1
             AND reservation_id = $2
             AND state NOT IN ('canceled', 'skipped_past_service')`,
          [
            params.restaurantId,
            job.entityId,
            effectiveNextReminderState,
            transition.attemptNumber,
            effectiveNextDueAt ? effectiveNextDueAt.toISOString() : null,
            effectiveNextOutboxState === "delivered" ? null : errorCode,
          ],
        );
      }

      return nextState;
    },
    );

    const finalOutboxState: NotificationOutboxState = persistedOutboxState ?? "canceled";

    if (finalOutboxState === "delivered") deliveredCount += 1;
    else if (finalOutboxState === "retry_scheduled") retryScheduledCount += 1;
    else if (finalOutboxState === "uncertain_reconcile") uncertainCount += 1;
    else if (finalOutboxState === "failed_exhausted") failedExhaustedCount += 1;
    else if (finalOutboxState === "canceled") canceledOrSkippedCount += 1;

    const action: ProcessNotificationItemResultDto["action"] =
      persistedOutboxState === null
        ? "canceled"
        : providerDownIncident
          ? "provider_unavailable_incident"
          : finalOutboxState === "delivered"
            ? "delivered"
            : finalOutboxState === "retry_scheduled"
              ? "retry_scheduled"
              : finalOutboxState === "uncertain_reconcile"
                ? "uncertain_reconcile"
                : finalOutboxState === "failed_exhausted"
                  ? "failed_exhausted"
                  : "canceled";

    results.push({
      outboxId: job.id,
      eventKey: job.eventKey,
      eventType: job.eventType,
      action,
      attempts: transition.attemptNumber,
      providerRef: attemptProviderRef,
      errorCode,
    });
  }

  return {
    workerLeaseOwner,
    processedCount: results.length,
    deliveredCount,
    retryScheduledCount,
    uncertainCount,
    failedExhaustedCount,
    canceledOrSkippedCount,
    reconciledCount,
    results,
  };
}

/**
 * Charge la vue consolidée Notifications, Rappels, Statistiques et Incidents d'un restaurant
 * sous transaction FORCE RLS (`GET /api/v1/restaurants/[restaurantId]/notifications`).
 */
export async function loadNotificationsOverviewInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    stateFilter?: string;
    eventTypeFilter?: string;
    limit?: number;
    canProcessOutbox: boolean;
    canScheduleReminders: boolean;
  },
): Promise<NotificationsOverviewData | null> {
  const restRes = await client.query<{ id: string; name: string; timezone: string }>(
    `SELECT id, name, timezone FROM restaurants WHERE id = $1 LIMIT 1`,
    [params.restaurantId],
  );
  const restaurant = restRes.rows[0];
  if (!restaurant) return null;

  const limit = Math.min(100, Math.max(1, params.limit ?? 50));

  // Statistiques globales sur le tenant
  const statsRes = await client.query<{
    scheduled_reminders: number;
    delivered_count: number;
    uncertain_count: number;
    retry_scheduled_count: number;
    failed_exhausted_count: number;
    dead_letter_count: number;
    canceled_count: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM reminder_intents WHERE restaurant_id = $1 AND state = 'scheduled') AS scheduled_reminders,
       (SELECT count(*)::int FROM notification_outbox WHERE restaurant_id = $1 AND state = 'delivered') AS delivered_count,
       (SELECT count(*)::int FROM notification_outbox WHERE restaurant_id = $1 AND state = 'uncertain_reconcile') AS uncertain_count,
       (SELECT count(*)::int FROM notification_outbox WHERE restaurant_id = $1 AND state = 'retry_scheduled') AS retry_scheduled_count,
       (SELECT count(*)::int FROM notification_outbox WHERE restaurant_id = $1 AND state = 'failed_exhausted') AS failed_exhausted_count,
       (SELECT count(*)::int FROM notification_outbox WHERE restaurant_id = $1 AND state = 'dead_letter') AS dead_letter_count,
       (SELECT count(*)::int FROM notification_outbox WHERE restaurant_id = $1 AND state = 'canceled') AS canceled_count`,
    [params.restaurantId],
  );
  const s = statsRes.rows[0];

  // Rappels logiques uniques (maquette 15_notifications_rappels.html)
  const remindersRes = await client.query<ReminderRowJoined>(
    `SELECT ri.id, ri.reservation_id, r.public_reference, r.state AS reservation_state,
            c.name AS customer_name, ri.outbox_id, ri.reminder_kind, ri.due_at,
            ri.service_start, ri.state, ri.provider_channel, ri.logical_key,
            ri.attempts, ri.last_error_code, ri.created_at, ri.updated_at
     FROM reminder_intents ri
     INNER JOIN reservations r ON r.id = ri.reservation_id AND r.restaurant_id = ri.restaurant_id
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE ri.restaurant_id = $1
     ORDER BY ri.due_at DESC
     LIMIT $2`,
    [params.restaurantId, limit],
  );

  // Filtre outbox
  const outboxParams: unknown[] = [params.restaurantId];
  const whereClauses: string[] = ["restaurant_id = $1"];
  if (params.stateFilter && params.stateFilter !== "all") {
    outboxParams.push(params.stateFilter);
    whereClauses.push(`state = $${outboxParams.length}`);
  }
  if (params.eventTypeFilter && params.eventTypeFilter !== "all") {
    outboxParams.push(params.eventTypeFilter);
    whereClauses.push(`event_type = $${outboxParams.length}`);
  }
  outboxParams.push(limit);

  const outboxRes = await client.query<{
    id: string;
    event_key: string;
    event_type: NotificationEventType;
    entity_type: string;
    entity_id: string;
    channel: NotificationChannel;
    recipient_address: string | null;
    due_at: Date;
    stop_after_at: Date | null;
    state: NotificationOutboxState;
    attempts: number;
    max_attempts: number;
    provider_ref: string | null;
    last_error_code: string | null;
    last_error_message: string | null;
    reconciliation_checks: number;
    delivered_at: Date | null;
    payload_redacted: Record<string, unknown>;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, event_key, event_type, entity_type, entity_id, channel, recipient_address,
            due_at, stop_after_at, state, attempts, max_attempts, provider_ref,
            last_error_code, last_error_message, reconciliation_checks, delivered_at,
            payload_redacted, created_at, updated_at
     FROM notification_outbox
     WHERE ${whereClauses.join(" AND ")}
     ORDER BY created_at DESC
     LIMIT $${outboxParams.length}`,
    outboxParams,
  );

  const outboxIds = outboxRes.rows.map((o) => o.id);
  const attemptsByOutbox = new Map<string, NotificationAttemptDto[]>();

  if (outboxIds.length > 0) {
    const attRes = await client.query<{
      id: string;
      outbox_id: string;
      attempt_number: number;
      started_at: Date;
      finished_at: Date | null;
      result_state: NotificationAttemptDto["resultState"];
      provider_name: string;
      provider_ref: string | null;
      error_code: string | null;
      metadata_redacted: Record<string, unknown>;
    }>(
      `SELECT id, outbox_id, attempt_number, started_at, finished_at, result_state,
              provider_name, provider_ref, error_code, metadata_redacted
       FROM notification_attempts
       WHERE restaurant_id = $1 AND outbox_id = ANY($2::uuid[])
       ORDER BY attempt_number ASC`,
      [params.restaurantId, outboxIds],
    );
    for (const a of attRes.rows) {
      const list = attemptsByOutbox.get(a.outbox_id) ?? [];
      list.push({
        id: a.id,
        attemptNumber: Number(a.attempt_number),
        startedAt: new Date(a.started_at).toISOString(),
        finishedAt: a.finished_at ? new Date(a.finished_at).toISOString() : null,
        resultState: a.result_state,
        providerName: a.provider_name,
        providerRef: a.provider_ref,
        errorCode: a.error_code,
        metadataRedacted: redactNotificationPayload(a.metadata_redacted ?? {}),
      });
      attemptsByOutbox.set(a.outbox_id, list);
    }
  }

  const outboxItems: NotificationOutboxItemDto[] = outboxRes.rows.map((o) => ({
    id: o.id,
    eventKey: o.event_key,
    eventType: o.event_type,
    entityType: o.entity_type,
    entityId: o.entity_id,
    channel: o.channel,
    recipientMasked: maskRecipientAddress(o.recipient_address),
    dueAt: new Date(o.due_at).toISOString(),
    stopAfterAt: o.stop_after_at ? new Date(o.stop_after_at).toISOString() : null,
    state: o.state,
    attempts: Number(o.attempts),
    maxAttempts: Number(o.max_attempts),
    providerRef: o.provider_ref,
    lastErrorCode: o.last_error_code,
    lastErrorMessage: o.last_error_message,
    reconciliationChecks: Number(o.reconciliation_checks),
    deliveredAt: o.delivered_at ? new Date(o.delivered_at).toISOString() : null,
    payloadRedacted: redactNotificationPayload(o.payload_redacted ?? {}),
    createdAt: new Date(o.created_at).toISOString(),
    updatedAt: new Date(o.updated_at).toISOString(),
    attemptHistory: attemptsByOutbox.get(o.id) ?? [],
  }));

  // Incidents techniques (uncertain_reconcile, failed_exhausted, dead_letter — NOTIF-005 & NOTIF-007)
  const incidentsRes = await client.query<{
    id: string;
    event_key: string;
    event_type: NotificationEventType;
    entity_id: string;
    state: "uncertain_reconcile" | "failed_exhausted" | "dead_letter";
    attempts: number;
    max_attempts: number;
    last_error_code: string | null;
    last_error_message: string | null;
    reconciliation_checks: number;
    updated_at: Date;
  }>(
    `SELECT id, event_key, event_type, entity_id, state, attempts, max_attempts,
            last_error_code, last_error_message, reconciliation_checks, updated_at
     FROM notification_outbox
     WHERE restaurant_id = $1
       AND state IN ('uncertain_reconcile', 'failed_exhausted', 'dead_letter')
     ORDER BY updated_at DESC
     LIMIT 30`,
    [params.restaurantId],
  );

  const incidents: NotificationIncidentDto[] = incidentsRes.rows.map((inc) => ({
    outboxId: inc.id,
    eventKey: inc.event_key,
    eventType: inc.event_type,
    entityId: inc.entity_id,
    state: inc.state,
    attempts: Number(inc.attempts),
    maxAttempts: Number(inc.max_attempts),
    lastErrorCode: inc.last_error_code,
    lastErrorMessage: inc.last_error_message,
    reconciliationChecks: Number(inc.reconciliation_checks),
    reservationPreservedNotice:
      "Incident technique de communication uniquement : la réservation métier reste intégralement conservée (NOTIF-007).",
    updatedAt: new Date(inc.updated_at).toISOString(),
  }));

  const uncertainCount = Number(s?.uncertain_count ?? 0);
  const failedExhaustedCount = Number(s?.failed_exhausted_count ?? 0);
  const deadLetterCount = Number(s?.dead_letter_count ?? 0);

  const emailChannel = resolveEmailChannelMetadata();

  return {
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    timezone: restaurant.timezone,
    channels: {
      email: {
        enabled: emailChannel.providerMode !== "disabled",
        providerMode: emailChannel.providerMode,
        label: emailChannel.label,
      },
      whatsapp: {
        enabled: false,
        paidFallbackBlocked: true,
        reason:
          "WhatsApp désactivé par défaut (opt-in payé & consentement requis, zéro fallback payant automatique — DEC-071).",
      },
    },
    stats: {
      scheduledReminders: Number(s?.scheduled_reminders ?? 0),
      deliveredCount: Number(s?.delivered_count ?? 0),
      uncertainCount,
      retryScheduledCount: Number(s?.retry_scheduled_count ?? 0),
      failedExhaustedCount,
      deadLetterCount,
      canceledCount: Number(s?.canceled_count ?? 0),
      incidentsCount: uncertainCount + failedExhaustedCount + deadLetterCount,
    },
    reminders: remindersRes.rows.map(mapReminderRow),
    outbox: outboxItems,
    incidents,
    permissions: {
      canProcessOutbox: params.canProcessOutbox,
      canScheduleReminders: params.canScheduleReminders,
    },
    simulatorAllowed: isLocalEmailSimulatorAllowed(),
  };
}

/**
 * Expédie immédiatement les e-mails déjà arrivés à échéance (ex. confirmation de réservation)
 * hors transaction PostgreSQL lorsque Brevo live est activé (Staging / Production).
 * - Aucun effet en `local` / `test` (`EMAIL_PROVIDER=fake`) afin de préserver le contrôle déterministe.
 * - Best-effort : en cas d'indisponibilité temporaire, la tâche reste dans `notification_outbox`
 *   et sera reprise automatiquement par le Cron Worker Cloudflare.
 */
export async function flushLiveEmailOutboxBestEffort(
  pool: Pool,
  restaurantId: string,
  limit = 5,
): Promise<void> {
  if (process.env.EMAIL_PROVIDER?.trim().toLowerCase() !== "brevo") {
    return;
  }
  try {
    await processDueNotificationOutbox(pool, {
      restaurantId,
      limit,
      mode: "process_due",
      nowUtc: new Date(),
      workerLeaseOwner: "inline-post-commit",
    });
  } catch (err) {
    logger.warn("Expédition inline Brevo différée au Cron Worker", {
      context: {
        restaurantId,
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}
