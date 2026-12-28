import "server-only";
import { randomBytes } from "node:crypto";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { enqueueNotificationOutboxInTx } from "@/lib/notification-engine";
import { actorHasPermission, type TenantActor } from "@/lib/rbac";
import {
  ReservationEngineError,
  createReservationInTransaction,
  hashRequestPayload,
  type ReservationSummary,
} from "@/lib/reservation-engine";
import type {
  WaitlistEntryDto,
  WaitlistOverviewData,
  WaitlistSourceDto,
  WaitlistStateDto,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  buildNotificationEventKey,
  normalizeCrmEmail,
  normalizeCrmPhoneE164,
} from "@ros/domain";

export class WaitlistEngineError extends Error {
  readonly status: number;
  readonly code: "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "BUSINESS_RULE";

  constructor(
    status: number,
    code: WaitlistEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "WaitlistEngineError";
    this.status = status;
    this.code = code;
  }
}

function generateWaitlistReference(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let out = "WL-";
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return out;
}

async function hasWaitlistTableInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT to_regclass('public.waitlist_entries') IS NOT NULL AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

interface WaitlistRow {
  id: string;
  public_reference: string;
  requested_date: string | Date;
  preferred_service_name: string | null;
  preferred_time_label: string | null;
  party_size: number;
  guest_name: string;
  guest_phone_e164: string | null;
  guest_email: string | null;
  notes_redacted: string | null;
  locale: "fr" | "en";
  source: WaitlistSourceDto;
  state: WaitlistStateDto;
  converted_reservation_id: string | null;
  notified_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function formatPgDate(val: string | Date): string {
  if (typeof val === "string") return val.slice(0, 10);
  return val.toISOString().slice(0, 10);
}

function mapWaitlistRow(row: WaitlistRow, canSeeContacts: boolean): WaitlistEntryDto {
  return {
    id: row.id,
    publicReference: row.public_reference,
    requestedDate: formatPgDate(row.requested_date),
    preferredServiceName: row.preferred_service_name,
    preferredTimeLabel: row.preferred_time_label,
    partySize: Number(row.party_size),
    guestName: row.guest_name,
    guestPhoneE164: canSeeContacts ? row.guest_phone_e164 : null,
    guestEmail: canSeeContacts ? row.guest_email : null,
    notesRedacted: row.notes_redacted,
    locale: row.locale === "en" ? "en" : "fr",
    source: row.source,
    state: row.state,
    convertedReservationId: row.converted_reservation_id,
    notifiedAt: row.notified_at ? new Date(row.notified_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function buildPreferredWindowLabel(
  serviceName: string | null | undefined,
  timeLabel: string | null | undefined,
): string | null {
  const parts = [serviceName?.trim(), timeLabel?.trim()].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export async function listWaitlistEntriesInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    date?: string | undefined;
    state: "all" | WaitlistStateDto;
    limit: number;
  },
): Promise<WaitlistOverviewData> {
  if (!actorHasPermission(params.actor, "reservation:read")) {
    throw new WaitlistEngineError(403, "FORBIDDEN", "Permission reservation:read requise.");
  }

  const restRes = await client.query<{
    id: string;
    name: string;
    slug: string;
    timezone: string;
  }>(
    `SELECT id, name, slug, timezone FROM restaurants WHERE id = $1 LIMIT 1`,
    [params.restaurantId],
  );
  const restaurant = restRes.rows[0];
  if (!restaurant) {
    throw new WaitlistEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const canWrite =
    params.actor.isPrimaryOwner ||
    actorHasPermission(params.actor, "reservation:create") ||
    actorHasPermission(params.actor, "reservation:confirm");

  const tableReady = await hasWaitlistTableInTx(client);
  if (!tableReady) {
    return {
      restaurant,
      kpis: { waitingCount: 0, notifiedCount: 0, convertedCount: 0 },
      permissions: { canWrite },
      entries: [],
    };
  }

  const conditions: string[] = [`restaurant_id = $1`];
  const values: unknown[] = [params.restaurantId];
  let idx = 2;

  if (params.date) {
    conditions.push(`requested_date = $${idx}::date`);
    values.push(params.date);
    idx += 1;
  }
  if (params.state !== "all") {
    conditions.push(`state = $${idx}`);
    values.push(params.state);
    idx += 1;
  }

  const safeLimit = Math.min(100, Math.max(1, params.limit));
  values.push(safeLimit);

  const listRes = await client.query<WaitlistRow>(
    `SELECT id, public_reference, requested_date::text AS requested_date,
            preferred_service_name, preferred_time_label, party_size,
            guest_name, guest_phone_e164, guest_email, notes_redacted,
            locale, source, state, converted_reservation_id, notified_at,
            created_at, updated_at
     FROM waitlist_entries
     WHERE ${conditions.join(" AND ")}
     ORDER BY
       CASE state
         WHEN 'waiting' THEN 0
         WHEN 'notified' THEN 1
         WHEN 'converted' THEN 2
         ELSE 3
       END ASC,
       requested_date ASC,
       created_at ASC
     LIMIT $${idx}`,
    values,
  );

  const kpiConditions = params.date
    ? `restaurant_id = $1 AND requested_date = $2::date`
    : `restaurant_id = $1`;
  const kpiValues = params.date ? [params.restaurantId, params.date] : [params.restaurantId];

  const kpiRes = await client.query<{
    waiting_count: number;
    notified_count: number;
    converted_count: number;
  }>(
    `SELECT
       count(*) FILTER (WHERE state = 'waiting')::int AS waiting_count,
       count(*) FILTER (WHERE state = 'notified')::int AS notified_count,
       count(*) FILTER (WHERE state = 'converted')::int AS converted_count
     FROM waitlist_entries
     WHERE ${kpiConditions}`,
    kpiValues,
  );
  const kpi = kpiRes.rows[0];

  return {
    restaurant,
    kpis: {
      waitingCount: kpi?.waiting_count ?? 0,
      notifiedCount: kpi?.notified_count ?? 0,
      convertedCount: kpi?.converted_count ?? 0,
    },
    permissions: { canWrite },
    entries: listRes.rows.map((r) => mapWaitlistRow(r, true)),
  };
}

export async function createWaitlistEntryInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actorUserId: string | null;
    actorKind: "staff" | "guest";
    requestedDate: string;
    partySize: number;
    preferredServiceName?: string | null | undefined;
    preferredTimeLabel?: string | null | undefined;
    name: string;
    phone?: string | null | undefined;
    email?: string | null | undefined;
    notes?: string | null | undefined;
    source: WaitlistSourceDto;
    locale?: "fr" | "en" | undefined;
    nowUtc?: Date | undefined;
  },
): Promise<WaitlistEntryDto> {
  const nowUtc = params.nowUtc ?? new Date();
  const tableReady = await hasWaitlistTableInTx(client);
  if (!tableReady) {
    throw new WaitlistEngineError(
      422,
      "BUSINESS_RULE",
      "La liste d'attente sera active dès l'application de la migration SQL 0019 sur PostgreSQL.",
    );
  }

  const restRes = await client.query<{
    id: string;
    name: string;
    slug: string;
    status: string;
    timezone: string;
  }>(
    `SELECT id, name, slug, status, timezone FROM restaurants WHERE id = $1 LIMIT 1`,
    [params.restaurantId],
  );
  const restaurant = restRes.rows[0];
  if (!restaurant) {
    throw new WaitlistEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  if (restaurant.status === "suspended" || restaurant.status === "closed") {
    throw new WaitlistEngineError(
      403,
      "FORBIDDEN",
      "Cet établissement n'accepte pas de nouvelles demandes.",
    );
  }
  if (
    (params.source === "public" || params.source === "widget") &&
    restaurant.status !== "active"
  ) {
    throw new WaitlistEngineError(
      403,
      "FORBIDDEN",
      "La liste d'attente publique n'est pas encore ouverte pour cet établissement.",
    );
  }

  const phone = normalizeCrmPhoneE164(params.phone);
  const email = normalizeCrmEmail(params.email);
  if (params.phone && !phone) {
    throw new WaitlistEngineError(400, "INVALID_INPUT", "Numéro de téléphone E.164 invalide.");
  }
  if (params.email && !email) {
    throw new WaitlistEngineError(400, "INVALID_INPUT", "Adresse e-mail invalide.");
  }
  if (!phone && !email) {
    throw new WaitlistEngineError(
      400,
      "INVALID_INPUT",
      "Indiquez au moins un téléphone ou une adresse e-mail.",
    );
  }

  const publicReference = generateWaitlistReference();
  const locale: "fr" | "en" = params.locale === "en" ? "en" : "fr";
  const prefService = params.preferredServiceName?.trim() || null;
  const prefTime = params.preferredTimeLabel?.trim() || null;
  const safeNotes = params.notes?.trim() || null;

  const ins = await client.query<WaitlistRow>(
    `INSERT INTO waitlist_entries (
       restaurant_id, public_reference, requested_date,
       preferred_service_name, preferred_time_label, party_size,
       guest_name, guest_phone_e164, guest_email, notes_redacted,
       locale, source, state
     )
     VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'waiting')
     RETURNING id, public_reference, requested_date::text AS requested_date,
               preferred_service_name, preferred_time_label, party_size,
               guest_name, guest_phone_e164, guest_email, notes_redacted,
               locale, source, state, converted_reservation_id, notified_at,
               created_at, updated_at`,
    [
      params.restaurantId,
      publicReference,
      params.requestedDate,
      prefService,
      prefTime,
      params.partySize,
      params.name.trim(),
      phone,
      email,
      safeNotes,
      locale,
      params.source,
    ],
  );
  const created = ins.rows[0]!;

  if (email) {
    await client.query("SAVEPOINT sp_waitlist_join_notif");
    try {
      const eventKey = buildNotificationEventKey({
        eventType: "waitlist_joined",
        entityId: created.id,
      });
      await enqueueNotificationOutboxInTx(client, {
        restaurantId: params.restaurantId,
        eventKey,
        eventType: "waitlist_joined",
        entityType: "waitlist_entry",
        entityId: created.id,
        channel: "email",
        recipientAddress: email,
        dueAtUtc: nowUtc,
        stopAfterAtUtc: null,
        payload: {
          restaurantName: restaurant.name,
          reference: created.public_reference,
          customerName: created.guest_name,
          serviceStartIso: formatPgDate(created.requested_date),
          waitlistPreferredWindow: buildPreferredWindowLabel(prefService, prefTime),
          timezone: restaurant.timezone,
          partySize: created.party_size,
          locale,
        },
      });
      await client.query("RELEASE SAVEPOINT sp_waitlist_join_notif");
    } catch {
      await client.query("ROLLBACK TO SAVEPOINT sp_waitlist_join_notif").catch(() => undefined);
    }
  }

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId: params.restaurantId,
    actorUserId: params.actorUserId,
    actorKind: params.actorKind,
    eventFamily: "reservation",
    action: "waitlist_joined",
    objectKind: "waitlist_entry",
    objectId: created.id,
    diff: {
      publicReference: created.public_reference,
      requestedDate: formatPgDate(created.requested_date),
      partySize: created.party_size,
      source: created.source,
    },
  });

  return mapWaitlistRow(created, true);
}

export async function notifyWaitlistEntryInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    entryId: string;
    nowUtc?: Date | undefined;
  },
): Promise<WaitlistEntryDto> {
  if (
    !params.actor.isPrimaryOwner &&
    !actorHasPermission(params.actor, "reservation:confirm") &&
    !actorHasPermission(params.actor, "reservation:create")
  ) {
    throw new WaitlistEngineError(
      403,
      "FORBIDDEN",
      "Permission reservation:confirm ou reservation:create requise.",
    );
  }

  const nowUtc = params.nowUtc ?? new Date();
  const tableReady = await hasWaitlistTableInTx(client);
  if (!tableReady) {
    throw new WaitlistEngineError(422, "BUSINESS_RULE", "Migration SQL 0019 requise.");
  }

  const restRes = await client.query<{ name: string; timezone: string }>(
    `SELECT name, timezone FROM restaurants WHERE id = $1 LIMIT 1`,
    [params.restaurantId],
  );
  const restaurant = restRes.rows[0];
  if (!restaurant) {
    throw new WaitlistEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const existingRes = await client.query<WaitlistRow>(
    `SELECT id, public_reference, requested_date::text AS requested_date,
            preferred_service_name, preferred_time_label, party_size,
            guest_name, guest_phone_e164, guest_email, notes_redacted,
            locale, source, state, converted_reservation_id, notified_at,
            created_at, updated_at
     FROM waitlist_entries
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [params.restaurantId, params.entryId],
  );
  const entry = existingRes.rows[0];
  if (!entry) {
    throw new WaitlistEngineError(404, "NOT_FOUND", "Entrée de liste d'attente introuvable.");
  }
  if (entry.state !== "waiting" && entry.state !== "notified") {
    throw new WaitlistEngineError(
      422,
      "BUSINESS_RULE",
      "Seule une demande en attente peut être notifiée.",
    );
  }

  const upd = await client.query<WaitlistRow>(
    `UPDATE waitlist_entries
     SET state = 'notified',
         notified_at = $3::timestamptz,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, public_reference, requested_date::text AS requested_date,
               preferred_service_name, preferred_time_label, party_size,
               guest_name, guest_phone_e164, guest_email, notes_redacted,
               locale, source, state, converted_reservation_id, notified_at,
               created_at, updated_at`,
    [params.restaurantId, params.entryId, nowUtc.toISOString()],
  );
  const updated = upd.rows[0]!;

  if (updated.guest_email) {
    await client.query("SAVEPOINT sp_waitlist_notify");
    try {
      const eventKey = buildNotificationEventKey({
        eventType: "waitlist_notified",
        entityId: updated.id,
        discriminator: `n-${nowUtc.getTime()}`,
      });
      await enqueueNotificationOutboxInTx(client, {
        restaurantId: params.restaurantId,
        eventKey,
        eventType: "waitlist_notified",
        entityType: "waitlist_entry",
        entityId: updated.id,
        channel: "email",
        recipientAddress: updated.guest_email,
        dueAtUtc: nowUtc,
        stopAfterAtUtc: null,
        payload: {
          restaurantName: restaurant.name,
          reference: updated.public_reference,
          customerName: updated.guest_name,
          serviceStartIso: formatPgDate(updated.requested_date),
          waitlistPreferredWindow: buildPreferredWindowLabel(
            updated.preferred_service_name,
            updated.preferred_time_label,
          ),
          timezone: restaurant.timezone,
          partySize: updated.party_size,
          locale: updated.locale,
        },
      });
      await client.query("RELEASE SAVEPOINT sp_waitlist_notify");
    } catch {
      await client.query("ROLLBACK TO SAVEPOINT sp_waitlist_notify").catch(() => undefined);
    }
  }

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId: params.restaurantId,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reservation",
    action: "waitlist_notified",
    objectKind: "waitlist_entry",
    objectId: updated.id,
    diff: { publicReference: updated.public_reference },
  });

  return mapWaitlistRow(updated, true);
}

export async function cancelWaitlistEntryInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    entryId: string;
  },
): Promise<WaitlistEntryDto> {
  if (
    !params.actor.isPrimaryOwner &&
    !actorHasPermission(params.actor, "reservation:cancel") &&
    !actorHasPermission(params.actor, "reservation:create")
  ) {
    throw new WaitlistEngineError(403, "FORBIDDEN", "Permission reservation:cancel requise.");
  }

  const tableReady = await hasWaitlistTableInTx(client);
  if (!tableReady) {
    throw new WaitlistEngineError(422, "BUSINESS_RULE", "Migration SQL 0019 requise.");
  }

  const upd = await client.query<WaitlistRow>(
    `UPDATE waitlist_entries
     SET state = 'canceled',
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2 AND state IN ('waiting', 'notified')
     RETURNING id, public_reference, requested_date::text AS requested_date,
               preferred_service_name, preferred_time_label, party_size,
               guest_name, guest_phone_e164, guest_email, notes_redacted,
               locale, source, state, converted_reservation_id, notified_at,
               created_at, updated_at`,
    [params.restaurantId, params.entryId],
  );
  const updated = upd.rows[0];
  if (!updated) {
    throw new WaitlistEngineError(
      404,
      "NOT_FOUND",
      "Entrée introuvable ou déjà clôturée.",
    );
  }

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId: params.restaurantId,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reservation",
    action: "waitlist_canceled",
    objectKind: "waitlist_entry",
    objectId: updated.id,
    diff: { publicReference: updated.public_reference },
  });

  return mapWaitlistRow(updated, true);
}

export async function convertWaitlistEntryToReservationInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    entryId: string;
    startsAtIso: string;
    preferredTableId?: string | undefined;
    nowUtc?: Date | undefined;
  },
): Promise<{
  entry: WaitlistEntryDto;
  reservation: ReservationSummary;
}> {
  if (
    !params.actor.isPrimaryOwner &&
    !actorHasPermission(params.actor, "reservation:create")
  ) {
    throw new WaitlistEngineError(403, "FORBIDDEN", "Permission reservation:create requise.");
  }

  const tableReady = await hasWaitlistTableInTx(client);
  if (!tableReady) {
    throw new WaitlistEngineError(422, "BUSINESS_RULE", "Migration SQL 0019 requise.");
  }

  const existingRes = await client.query<WaitlistRow>(
    `SELECT id, public_reference, requested_date::text AS requested_date,
            preferred_service_name, preferred_time_label, party_size,
            guest_name, guest_phone_e164, guest_email, notes_redacted,
            locale, source, state, converted_reservation_id, notified_at,
            created_at, updated_at
     FROM waitlist_entries
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [params.restaurantId, params.entryId],
  );
  const entry = existingRes.rows[0];
  if (!entry) {
    throw new WaitlistEngineError(404, "NOT_FOUND", "Entrée de liste d'attente introuvable.");
  }
  if (entry.state !== "waiting" && entry.state !== "notified") {
    throw new WaitlistEngineError(
      422,
      "BUSINESS_RULE",
      "Cette demande sur liste d'attente a déjà été convertie ou annulée.",
    );
  }

  try {
    const idempotencyKey = `wl-convert:${entry.id}:${params.startsAtIso}`;
    const requestHash = hashRequestPayload({
      entryId: entry.id,
      startsAtIso: params.startsAtIso,
      preferredTableId: params.preferredTableId ?? null,
    });

    const created = await createReservationInTransaction(client, {
      restaurantId: params.restaurantId,
      actorUserId: params.actor.userId,
      actorKind: "staff",
      actorScope: `staff:${params.actor.userId}`,
      idempotencyKey,
      requestHash,
      startsAtUtc: new Date(params.startsAtIso),
      partySize: Number(entry.party_size),
      source: "staff",
      customer: {
        name: entry.guest_name,
        phone: entry.guest_phone_e164 ?? undefined,
        email: entry.guest_email ?? undefined,
        notes: entry.notes_redacted ?? undefined,
      },
      preferredTableId: params.preferredTableId,
      locale: entry.locale === "en" ? "en" : "fr",
      ...(params.nowUtc ? { nowUtc: params.nowUtc } : {}),
    });

    const upd = await client.query<WaitlistRow>(
      `UPDATE waitlist_entries
       SET state = 'converted',
           converted_reservation_id = $3::uuid,
           updated_at = now()
       WHERE restaurant_id = $1 AND id = $2
       RETURNING id, public_reference, requested_date::text AS requested_date,
                 preferred_service_name, preferred_time_label, party_size,
                 guest_name, guest_phone_e164, guest_email, notes_redacted,
                 locale, source, state, converted_reservation_id, notified_at,
                 created_at, updated_at`,
      [params.restaurantId, entry.id, created.data.reservation.id],
    );

    await recordAuditEventNonBlockingInTx(client, {
      restaurantId: params.restaurantId,
      actorUserId: params.actor.userId,
      actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
      eventFamily: "reservation",
      action: "waitlist_converted",
      objectKind: "waitlist_entry",
      objectId: entry.id,
      diff: {
        waitlistReference: entry.public_reference,
        reservationReference: created.data.reservation.publicReference,
      },
    });

    return {
      entry: mapWaitlistRow(upd.rows[0]!, true),
      reservation: created.data.reservation,
    };
  } catch (err) {
    if (err instanceof ReservationEngineError) {
      const mappedCode: WaitlistEngineError["code"] =
        err.code === "OCCUPANCY_CONFLICT"
          ? "CONFLICT"
          : err.code === "STARTER_QUOTA_EXCEEDED" || err.code === "LINK_EXPIRED"
            ? "BUSINESS_RULE"
            : err.code;
      throw new WaitlistEngineError(err.status, mappedCode, err.message);
    }
    throw err;
  }
}
