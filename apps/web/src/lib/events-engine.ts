import "server-only";
import { randomBytes } from "node:crypto";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import {
  hasDepositSchemaInTx,
  isDepositSimulatorAvailable,
  loadReservationDepositSummaryInTx,
} from "@/lib/deposit-policy-db";
import { enqueueReservationLifecycleNonBlockingInTx } from "@/lib/notification-engine";
import {
  actorHasPermission,
  generateOpaqueToken,
  type TenantActor,
} from "@/lib/rbac";
import type {
  CreatePublicEventBookingBody,
  CreateRestaurantEventBody,
  EventTicketStateDto,
  EventTicketSummaryDto,
  PatchRestaurantEventBody,
  ReservationDepositSummaryDto,
  RestaurantEventCategoryDto,
  RestaurantEventDto,
  StaffEventAttendeeDto,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  computePrivateTokenExpiresAt,
  normalizeCustomerEmail,
  normalizeCustomerPhone,
  type ReservationState,
} from "@ros/domain";

export class EventsEngineError extends Error {
  readonly status: number;
  readonly code:
    | "INVALID_INPUT"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "BUSINESS_RULE"
    | "PROVIDER_UNAVAILABLE";

  constructor(
    status: number,
    code: EventsEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "EventsEngineError";
    this.status = status;
    this.code = code;
  }
}

function resolveAppBaseUrl(): string {
  return (
    process.env.APP_URL?.trim().replace(/\/+$/, "") ||
    process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") ||
    "http://localhost:3000"
  );
}

function randomCode(prefix: "ROS" | "EVT" | "DEP", length = 8): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(length);
  let out = `${prefix}-`;
  for (let i = 0; i < length; i += 1) {
    out += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return out;
}

function slugifyEventTitle(title: string): string {
  const base = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  const suffix = randomCode("EVT", 4).slice(4).toLowerCase();
  const clean = base.length >= 3 ? base : "evenement";
  return `${clean}-${suffix}`;
}

function snapAllowedReservationDuration(startsAt: Date, endsAt: Date): 60 | 90 | 120 | 150 | 180 {
  const diffMin = Math.round((endsAt.getTime() - startsAt.getTime()) / 60_000);
  const allowed: Array<60 | 90 | 120 | 150 | 180> = [60, 90, 120, 150, 180];
  let best: 60 | 90 | 120 | 150 | 180 = 120;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of allowed) {
    const dist = Math.abs(candidate - diffMin);
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

export function canReadEvents(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "dashboard:read") ||
    actorHasPermission(actor, "reservation:read") ||
    actorHasPermission(actor, "table:read")
  );
}

export function canWriteEvents(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "schedule:write") ||
    actorHasPermission(actor, "table:write")
  );
}

export function canCheckInEventTickets(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "reservation:checkin") ||
    actorHasPermission(actor, "reservation:confirm") ||
    actorHasPermission(actor, "schedule:write")
  );
}

export async function hasEventsSchemaInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (
       to_regclass('public.restaurant_events') IS NOT NULL
       AND to_regclass('public.event_bookings') IS NOT NULL
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

interface EventWithSeatsRow {
  id: string;
  slug: string;
  title_fr: string;
  title_en: string | null;
  description_fr: string | null;
  description_en: string | null;
  category: RestaurantEventCategoryDto;
  starts_at: Date;
  ends_at: Date;
  capacity_seats: number;
  booked_seats: number;
  price_per_guest_xof: number;
  prepayment_required: boolean;
  dress_code: string | null;
  is_published: boolean;
}

function mapEventRow(row: EventWithSeatsRow): RestaurantEventDto {
  const cap = Number(row.capacity_seats);
  const booked = Number(row.booked_seats ?? 0);
  return {
    id: row.id,
    slug: row.slug,
    titleFr: row.title_fr,
    titleEn: row.title_en,
    descriptionFr: row.description_fr,
    descriptionEn: row.description_en,
    category: row.category,
    startsAt: new Date(row.starts_at).toISOString(),
    endsAt: new Date(row.ends_at).toISOString(),
    capacitySeats: cap,
    bookedSeats: booked,
    remainingSeats: Math.max(0, cap - booked),
    pricePerGuestXof: Number(row.price_per_guest_xof),
    prepaymentRequired: Boolean(row.prepayment_required),
    dressCode: row.dress_code,
    isPublished: Boolean(row.is_published),
  };
}

export async function getStaffEventsOverviewInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<{
  migrationReady: boolean;
  restaurantSlug: string;
  timezone: string;
  permissions: { canWrite: boolean; canCheckIn: boolean };
  kpis: {
    upcomingEventsCount: number;
    ticketsBookedSeats: number;
    confirmedRevenueXof: number;
    checkedInTicketsCount: number;
  };
  events: RestaurantEventDto[];
  attendees: StaffEventAttendeeDto[];
}> {
  if (!canReadEvents(actor)) {
    throw new EventsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const restRes = await client.query<{ slug: string; timezone: string }>(
    `SELECT slug, timezone FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new EventsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const migrationReady = await hasEventsSchemaInTx(client);
  if (!migrationReady) {
    return {
      migrationReady: false,
      restaurantSlug: rest.slug,
      timezone: rest.timezone,
      permissions: {
        canWrite: canWriteEvents(actor),
        canCheckIn: canCheckInEventTickets(actor),
      },
      kpis: {
        upcomingEventsCount: 0,
        ticketsBookedSeats: 0,
        confirmedRevenueXof: 0,
        checkedInTicketsCount: 0,
      },
      events: [],
      attendees: [],
    };
  }

  const evRes = await client.query<EventWithSeatsRow>(
    `SELECT e.id, e.slug, e.title_fr, e.title_en, e.description_fr, e.description_en,
            e.category, e.starts_at, e.ends_at, e.capacity_seats,
            e.price_per_guest_xof, e.prepayment_required, e.dress_code, e.is_published,
            COALESCE((
              SELECT SUM(eb.seats_count)::int
              FROM event_bookings eb
              WHERE eb.restaurant_id = e.restaurant_id
                AND eb.event_id = e.id
                AND eb.ticket_state <> 'canceled'
            ), 0) AS booked_seats
     FROM restaurant_events e
     WHERE e.restaurant_id = $1
     ORDER BY e.starts_at ASC`,
    [restaurantId],
  );
  const events = evRes.rows.map(mapEventRow);

  const hasDeposits = await hasDepositSchemaInTx(client);
  const attRes = await client.query<{
    booking_id: string;
    event_id: string;
    reservation_id: string;
    public_reference: string;
    ticket_code: string;
    guest_name: string;
    guest_phone: string | null;
    seats_count: number;
    total_amount_xof: number;
    ticket_state: EventTicketStateDto;
    deposit_state: string | null;
    checked_in_at: Date | null;
    created_at: Date;
  }>(
    hasDeposits
      ? `SELECT eb.id AS booking_id, eb.event_id, eb.reservation_id,
                r.public_reference, eb.ticket_code,
                c.name AS guest_name, c.phone_e164 AS guest_phone,
                eb.seats_count, eb.total_amount_xof, eb.ticket_state,
                rd.state AS deposit_state, eb.checked_in_at, eb.created_at
         FROM event_bookings eb
         INNER JOIN reservations r ON r.id = eb.reservation_id AND r.restaurant_id = eb.restaurant_id
         INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
         LEFT JOIN reservation_deposits rd ON rd.reservation_id = eb.reservation_id AND rd.restaurant_id = eb.restaurant_id
         WHERE eb.restaurant_id = $1
         ORDER BY eb.created_at DESC
         LIMIT 200`
      : `SELECT eb.id AS booking_id, eb.event_id, eb.reservation_id,
                r.public_reference, eb.ticket_code,
                c.name AS guest_name, c.phone_e164 AS guest_phone,
                eb.seats_count, eb.total_amount_xof, eb.ticket_state,
                NULL::text AS deposit_state, eb.checked_in_at, eb.created_at
         FROM event_bookings eb
         INNER JOIN reservations r ON r.id = eb.reservation_id AND r.restaurant_id = eb.restaurant_id
         INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
         WHERE eb.restaurant_id = $1
         ORDER BY eb.created_at DESC
         LIMIT 200`,
    [restaurantId],
  );

  const attendees: StaffEventAttendeeDto[] = attRes.rows.map((r) => ({
    bookingId: r.booking_id,
    eventId: r.event_id,
    reservationId: r.reservation_id,
    reservationReference: r.public_reference,
    ticketCode: r.ticket_code,
    guestName: r.guest_name,
    guestPhone: r.guest_phone,
    seatsCount: Number(r.seats_count),
    totalAmountXof: Number(r.total_amount_xof),
    ticketState: r.ticket_state,
    depositState: r.deposit_state,
    checkedInAt: r.checked_in_at ? new Date(r.checked_in_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
  }));

  const nowMs = Date.now();
  const upcomingEventsCount = events.filter(
    (e) => e.isPublished && new Date(e.endsAt).getTime() >= nowMs,
  ).length;
  let ticketsBookedSeats = 0;
  let confirmedRevenueXof = 0;
  let checkedInTicketsCount = 0;

  for (const att of attendees) {
    if (att.ticketState !== "canceled") {
      ticketsBookedSeats += att.seatsCount;
    }
    if (att.ticketState === "valid" || att.ticketState === "checked_in") {
      confirmedRevenueXof += att.totalAmountXof;
    }
    if (att.ticketState === "checked_in") {
      checkedInTicketsCount += 1;
    }
  }

  return {
    migrationReady: true,
    restaurantSlug: rest.slug,
    timezone: rest.timezone,
    permissions: {
      canWrite: canWriteEvents(actor),
      canCheckIn: canCheckInEventTickets(actor),
    },
    kpis: {
      upcomingEventsCount,
      ticketsBookedSeats,
      confirmedRevenueXof,
      checkedInTicketsCount,
    },
    events,
    attendees,
  };
}

export async function createRestaurantEventInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: CreateRestaurantEventBody,
): Promise<RestaurantEventDto> {
  if (!canWriteEvents(actor)) {
    throw new EventsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasEventsSchemaInTx(client))) {
    throw new EventsEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0022 (Événements Vague 4) doit être appliquée.",
    );
  }

  const startsAt = new Date(body.startsAt);
  const endsAt = new Date(body.endsAt);
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
    throw new EventsEngineError(
      400,
      "INVALID_INPUT",
      "La date/heure de fin doit être postérieure à la date/heure de début.",
    );
  }

  const slug = slugifyEventTitle(body.titleFr);
  const ins = await client.query<EventWithSeatsRow>(
    `INSERT INTO restaurant_events (
       restaurant_id, slug, title_fr, title_en, description_fr, description_en,
       category, starts_at, ends_at, capacity_seats, price_per_guest_xof,
       prepayment_required, dress_code, is_published
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id, slug, title_fr, title_en, description_fr, description_en,
               category, starts_at, ends_at, capacity_seats,
               0::int AS booked_seats,
               price_per_guest_xof, prepayment_required, dress_code, is_published`,
    [
      restaurantId,
      slug,
      body.titleFr.trim(),
      body.titleEn?.trim() || null,
      body.descriptionFr?.trim() || null,
      body.descriptionEn?.trim() || null,
      body.category,
      startsAt.toISOString(),
      endsAt.toISOString(),
      body.capacitySeats,
      body.pricePerGuestXof,
      body.prepaymentRequired,
      body.dressCode?.trim() || null,
      body.isPublished,
    ],
  );
  const created = mapEventRow(ins.rows[0]!);

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "sensitive_settings",
    action: "restaurant_event_created",
    objectKind: "restaurant_event",
    objectId: created.id,
    diff: {
      titleFr: created.titleFr,
      capacitySeats: created.capacitySeats,
      pricePerGuestXof: created.pricePerGuestXof,
    },
  });

  return created;
}

export async function updateRestaurantEventInTx(
  client: PoolClient,
  restaurantId: string,
  eventId: string,
  actor: TenantActor,
  body: PatchRestaurantEventBody,
): Promise<RestaurantEventDto> {
  if (!canWriteEvents(actor)) {
    throw new EventsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const curRes = await client.query<EventWithSeatsRow>(
    `SELECT e.id, e.slug, e.title_fr, e.title_en, e.description_fr, e.description_en,
            e.category, e.starts_at, e.ends_at, e.capacity_seats,
            e.price_per_guest_xof, e.prepayment_required, e.dress_code, e.is_published,
            COALESCE((
              SELECT SUM(eb.seats_count)::int
              FROM event_bookings eb
              WHERE eb.restaurant_id = e.restaurant_id
                AND eb.event_id = e.id
                AND eb.ticket_state <> 'canceled'
            ), 0) AS booked_seats
     FROM restaurant_events e
     WHERE e.restaurant_id = $1 AND e.id = $2
     FOR UPDATE OF e`,
    [restaurantId, eventId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new EventsEngineError(404, "NOT_FOUND", "Événement introuvable.");
  }

  const nextStartsAt = body.startsAt ? new Date(body.startsAt) : new Date(cur.starts_at);
  const nextEndsAt = body.endsAt ? new Date(body.endsAt) : new Date(cur.ends_at);
  if (nextEndsAt <= nextStartsAt) {
    throw new EventsEngineError(
      400,
      "INVALID_INPUT",
      "La date/heure de fin doit être postérieure à la date/heure de début.",
    );
  }

  const upd = await client.query<EventWithSeatsRow>(
    `UPDATE restaurant_events
     SET title_fr = $3,
         title_en = $4,
         description_fr = $5,
         description_en = $6,
         category = $7,
         starts_at = $8,
         ends_at = $9,
         capacity_seats = $10,
         price_per_guest_xof = $11,
         prepayment_required = $12,
         dress_code = $13,
         is_published = $14,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, slug, title_fr, title_en, description_fr, description_en,
               category, starts_at, ends_at, capacity_seats,
               $15::int AS booked_seats,
               price_per_guest_xof, prepayment_required, dress_code, is_published`,
    [
      restaurantId,
      eventId,
      body.titleFr !== undefined ? body.titleFr.trim() : cur.title_fr,
      body.titleEn !== undefined ? body.titleEn?.trim() || null : cur.title_en,
      body.descriptionFr !== undefined ? body.descriptionFr?.trim() || null : cur.description_fr,
      body.descriptionEn !== undefined ? body.descriptionEn?.trim() || null : cur.description_en,
      body.category ?? cur.category,
      nextStartsAt.toISOString(),
      nextEndsAt.toISOString(),
      body.capacitySeats ?? Number(cur.capacity_seats),
      body.pricePerGuestXof ?? Number(cur.price_per_guest_xof),
      body.prepaymentRequired !== undefined
        ? body.prepaymentRequired
        : Boolean(cur.prepayment_required),
      body.dressCode !== undefined ? body.dressCode?.trim() || null : cur.dress_code,
      body.isPublished !== undefined ? body.isPublished : Boolean(cur.is_published),
      Number(cur.booked_seats),
    ],
  );
  return mapEventRow(upd.rows[0]!);
}

export async function deleteRestaurantEventInTx(
  client: PoolClient,
  restaurantId: string,
  eventId: string,
  actor: TenantActor,
): Promise<void> {
  if (!canWriteEvents(actor)) {
    throw new EventsEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  const del = await client.query(
    `DELETE FROM restaurant_events WHERE restaurant_id = $1 AND id = $2`,
    [restaurantId, eventId],
  );
  if (del.rowCount === 0) {
    throw new EventsEngineError(404, "NOT_FOUND", "Événement introuvable.");
  }
}

export async function listPublicUpcomingEventsInTx(
  client: PoolClient,
  restaurantId: string,
): Promise<RestaurantEventDto[]> {
  if (!(await hasEventsSchemaInTx(client))) return [];

  const res = await client.query<EventWithSeatsRow>(
    `SELECT e.id, e.slug, e.title_fr, e.title_en, e.description_fr, e.description_en,
            e.category, e.starts_at, e.ends_at, e.capacity_seats,
            e.price_per_guest_xof, e.prepayment_required, e.dress_code, e.is_published,
            COALESCE((
              SELECT SUM(eb.seats_count)::int
              FROM event_bookings eb
              WHERE eb.restaurant_id = e.restaurant_id
                AND eb.event_id = e.id
                AND eb.ticket_state <> 'canceled'
            ), 0) AS booked_seats
     FROM restaurant_events e
     WHERE e.restaurant_id = $1
       AND e.is_published = true
       AND e.ends_at >= now()
     ORDER BY e.starts_at ASC
     LIMIT 24`,
    [restaurantId],
  );
  return res.rows.map(mapEventRow);
}

export async function createPublicEventBookingInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    eventId: string;
    body: CreatePublicEventBookingBody;
    locale: "fr" | "en";
  },
): Promise<{
  reservationId: string;
  reservationReference: string;
  state: ReservationState;
  privateToken: string;
  privateLink: string;
  ticket: EventTicketSummaryDto;
  deposit: ReservationDepositSummaryDto | null;
}> {
  if (!(await hasEventsSchemaInTx(client))) {
    throw new EventsEngineError(
      409,
      "BUSINESS_RULE",
      "La billetterie d'événements n'est pas activée.",
    );
  }

  const restRes = await client.query<{
    name: string;
    slug: string;
    status: string;
    timezone: string;
  }>(
    `SELECT name, slug, status, timezone
     FROM restaurants
     WHERE id = $1
     FOR UPDATE`,
    [params.restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest || rest.status !== "active") {
    throw new EventsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const evLock = await client.query<{
    id: string;
    title_fr: string;
    title_en: string | null;
    category: RestaurantEventCategoryDto;
    starts_at: Date;
    ends_at: Date;
    capacity_seats: number;
    price_per_guest_xof: number;
    prepayment_required: boolean;
    dress_code: string | null;
    is_published: boolean;
  }>(
    `SELECT id, title_fr, title_en, category, starts_at, ends_at,
            capacity_seats, price_per_guest_xof, prepayment_required, dress_code, is_published
     FROM restaurant_events
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [params.restaurantId, params.eventId],
  );
  const ev = evLock.rows[0];
  if (!ev || !ev.is_published) {
    throw new EventsEngineError(404, "NOT_FOUND", "Événement introuvable ou clôturé.");
  }

  const nowUtc = new Date();
  const startsAt = new Date(ev.starts_at);
  const endsAt = new Date(ev.ends_at);
  if (endsAt <= nowUtc) {
    throw new EventsEngineError(409, "BUSINESS_RULE", "Cet événement est déjà terminé.");
  }

  const seatsRes = await client.query<{ booked: number }>(
    `SELECT COALESCE(SUM(seats_count), 0)::int AS booked
     FROM event_bookings
     WHERE restaurant_id = $1
       AND event_id = $2
       AND ticket_state <> 'canceled'`,
    [params.restaurantId, ev.id],
  );
  const booked = Number(seatsRes.rows[0]?.booked ?? 0);
  const remaining = Math.max(0, Number(ev.capacity_seats) - booked);
  if (params.body.seatsCount > remaining) {
    throw new EventsEngineError(
      409,
      "CONFLICT",
      remaining === 0
        ? "Cet événement affiche complet."
        : `Il ne reste que ${remaining} place(s) disponible(s) pour cet événement.`,
    );
  }

  const normalizedPhone = normalizeCustomerPhone(params.body.phone);
  const normalizedEmail = normalizeCustomerEmail(params.body.email ?? null);
  const cleanName = params.body.name.trim().slice(0, 120);
  const cleanNotes = params.body.notes?.trim()
    ? `[Événement : ${ev.title_fr}] ${params.body.notes.trim()}`.slice(0, 480)
    : `[Événement : ${ev.title_fr}]`.slice(0, 480);

  // Résolution ou création prudente de la fiche client (L04)
  let customerId: string | null = null;
  if (normalizedPhone) {
    const cRes = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND phone_e164 = $2 LIMIT 1`,
      [params.restaurantId, normalizedPhone],
    );
    customerId = cRes.rows[0]?.id ?? null;
  }
  if (!customerId && normalizedEmail) {
    const cRes = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND email_normalized = $2 LIMIT 1`,
      [params.restaurantId, normalizedEmail],
    );
    customerId = cRes.rows[0]?.id ?? null;
  }
  if (!customerId) {
    const cIns = await client.query<{ id: string }>(
      `INSERT INTO customers (restaurant_id, name, phone_e164, email_normalized)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [params.restaurantId, cleanName, normalizedPhone, normalizedEmail],
    );
    customerId = cIns.rows[0]!.id;
  }

  const unitPriceXof = Number(ev.price_per_guest_xof);
  const totalAmountXof = unitPriceXof * params.body.seatsCount;
  const depositSchemaReady = await hasDepositSchemaInTx(client);
  const requiresMobileMoney =
    Boolean(ev.prepayment_required) && totalAmountXof >= 500 && depositSchemaReady;

  const canStartPending = startsAt.getTime() > nowUtc.getTime() + 5 * 60_000;
  const initialResState: ReservationState =
    requiresMobileMoney && canStartPending ? "pending" : "confirmed";
  const pendingExpiresAt =
    initialResState === "pending"
      ? new Date(Math.min(startsAt.getTime(), nowUtc.getTime() + 60 * 60_000))
      : null;

  const publicReference = randomCode("ROS", 8);
  const durationMinutes = snapAllowedReservationDuration(startsAt, endsAt);

  const resIns = await client.query<{ id: string }>(
    `INSERT INTO reservations (
       restaurant_id, public_reference, customer_id, party_size,
       service_name, service_start, service_end, duration_minutes,
       state, confirmation_mode, expires_at, source, notes_redacted
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'public', $12)
     RETURNING id`,
    [
      params.restaurantId,
      publicReference,
      customerId,
      params.body.seatsCount,
      ev.title_fr.slice(0, 80),
      startsAt.toISOString(),
      endsAt.toISOString(),
      durationMinutes,
      initialResState,
      initialResState === "pending" ? "manual" : "auto",
      pendingExpiresAt ? pendingExpiresAt.toISOString() : null,
      cleanNotes,
    ],
  );
  const reservationId = resIns.rows[0]!.id;

  await client.query(
    `INSERT INTO reservation_events (
       restaurant_id, reservation_id, actor_user_id, actor_kind,
       from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, NULL, 'guest', NULL, $3, 'event_booking_created', $4::jsonb)`,
    [
      params.restaurantId,
      reservationId,
      initialResState,
      JSON.stringify({ eventId: ev.id, seatsCount: params.body.seatsCount }),
    ],
  );

  const { rawToken: privateToken, tokenHash } = generateOpaqueToken();
  const tokenExpiresAt = computePrivateTokenExpiresAt(startsAt);
  await client.query(
    `INSERT INTO reservation_access_tokens (
       restaurant_id, reservation_id, token_hash, generation, expires_at
     )
     VALUES ($1, $2, $3, 1, $4)`,
    [params.restaurantId, reservationId, tokenHash, tokenExpiresAt.toISOString()],
  );

  const ticketCode = randomCode("EVT", 8);
  const ticketState: EventTicketStateDto = requiresMobileMoney ? "pending_payment" : "valid";
  const ticketIns = await client.query<{ id: string }>(
    `INSERT INTO event_bookings (
       restaurant_id, event_id, reservation_id, ticket_code,
       seats_count, unit_price_xof, total_amount_xof, ticket_state
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      params.restaurantId,
      ev.id,
      reservationId,
      ticketCode,
      params.body.seatsCount,
      unitPriceXof,
      totalAmountXof,
      ticketState,
    ],
  );
  void ticketIns;

  let deposit: ReservationDepositSummaryDto | null = null;
  if (requiresMobileMoney) {
    const depRef = randomCode("DEP", 8);
    const provider = isDepositSimulatorAvailable() ? "jeko_simulator" : "jeko";
    await client.query(
      `INSERT INTO reservation_deposits (
         restaurant_id, reservation_id, deposit_reference, amount_xof,
         currency, payment_method, provider, state, notes_redacted
       )
       VALUES ($1, $2, $3, $4, 'XOF', $5, $6, 'pending', $7)`,
      [
        params.restaurantId,
        reservationId,
        depRef,
        totalAmountXof,
        params.body.paymentMethod,
        provider,
        `Billet ${ticketCode} — ${ev.title_fr}`.slice(0, 280),
      ],
    );
    deposit = await loadReservationDepositSummaryInTx(
      client,
      params.restaurantId,
      reservationId,
    );
  }

  const privateLink = `${resolveAppBaseUrl()}/reservations/${encodeURIComponent(publicReference)}#token=${privateToken}`;

  await enqueueReservationLifecycleNonBlockingInTx(client, {
    restaurantId: params.restaurantId,
    restaurantName: rest.name,
    timezone: rest.timezone,
    reservationId,
    publicReference,
    reservationState: initialResState,
    source: "public",
    serviceStartUtc: startsAt,
    partySize: params.body.seatsCount,
    expiresAtUtc: pendingExpiresAt,
    customerEmail: normalizedEmail,
    eventType:
      initialResState === "confirmed" ? "reservation_confirmed" : "reservation_pending",
    locale: params.locale,
    nowUtc,
  });

  return {
    reservationId,
    reservationReference: publicReference,
    state: initialResState,
    privateToken,
    privateLink,
    ticket: {
      ticketCode,
      eventId: ev.id,
      eventTitleFr: ev.title_fr,
      eventTitleEn: ev.title_en,
      eventCategory: ev.category,
      eventStartsAt: startsAt.toISOString(),
      eventEndsAt: endsAt.toISOString(),
      dressCode: ev.dress_code,
      seatsCount: params.body.seatsCount,
      unitPriceXof,
      totalAmountXof,
      ticketState,
      checkedInAt: null,
    },
    deposit,
  };
}

export async function loadReservationEventTicketInTx(
  client: PoolClient,
  restaurantId: string,
  reservationId: string,
): Promise<EventTicketSummaryDto | null> {
  if (!(await hasEventsSchemaInTx(client))) return null;

  const res = await client.query<{
    ticket_code: string;
    event_id: string;
    title_fr: string;
    title_en: string | null;
    category: RestaurantEventCategoryDto;
    starts_at: Date;
    ends_at: Date;
    dress_code: string | null;
    seats_count: number;
    unit_price_xof: number;
    total_amount_xof: number;
    ticket_state: EventTicketStateDto;
    checked_in_at: Date | null;
  }>(
    `SELECT eb.ticket_code, eb.event_id,
            e.title_fr, e.title_en, e.category, e.starts_at, e.ends_at, e.dress_code,
            eb.seats_count, eb.unit_price_xof, eb.total_amount_xof,
            eb.ticket_state, eb.checked_in_at
     FROM event_bookings eb
     INNER JOIN restaurant_events e
       ON e.id = eb.event_id AND e.restaurant_id = eb.restaurant_id
     WHERE eb.restaurant_id = $1 AND eb.reservation_id = $2
     LIMIT 1`,
    [restaurantId, reservationId],
  );
  const row = res.rows[0];
  if (!row) return null;

  return {
    ticketCode: row.ticket_code,
    eventId: row.event_id,
    eventTitleFr: row.title_fr,
    eventTitleEn: row.title_en,
    eventCategory: row.category,
    eventStartsAt: new Date(row.starts_at).toISOString(),
    eventEndsAt: new Date(row.ends_at).toISOString(),
    dressCode: row.dress_code,
    seatsCount: Number(row.seats_count),
    unitPriceXof: Number(row.unit_price_xof),
    totalAmountXof: Number(row.total_amount_xof),
    ticketState: row.ticket_state,
    checkedInAt: row.checked_in_at ? new Date(row.checked_in_at).toISOString() : null,
  };
}

export async function checkInEventTicketByCodeInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  rawCode: string,
): Promise<{
  ticketCode: string;
  eventTitle: string;
  guestName: string;
  seatsCount: number;
  alreadyCheckedIn: boolean;
  checkedInAt: string;
}> {
  if (!canCheckInEventTickets(actor)) {
    throw new EventsEngineError(403, "FORBIDDEN", "Permission reservation:checkin requise.");
  }
  if (!(await hasEventsSchemaInTx(client))) {
    throw new EventsEngineError(409, "BUSINESS_RULE", "Migration SQL 0022 requise.");
  }

  const normalized = rawCode.trim().toUpperCase();
  const res = await client.query<{
    id: string;
    reservation_id: string;
    ticket_code: string;
    seats_count: number;
    ticket_state: EventTicketStateDto;
    checked_in_at: Date | null;
    title_fr: string;
    guest_name: string;
    res_state: string;
  }>(
    `SELECT eb.id, eb.reservation_id, eb.ticket_code, eb.seats_count,
            eb.ticket_state, eb.checked_in_at,
            e.title_fr, c.name AS guest_name, r.state AS res_state
     FROM event_bookings eb
     INNER JOIN restaurant_events e ON e.id = eb.event_id AND e.restaurant_id = eb.restaurant_id
     INNER JOIN reservations r ON r.id = eb.reservation_id AND r.restaurant_id = eb.restaurant_id
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE eb.restaurant_id = $1 AND eb.ticket_code = $2
     FOR UPDATE OF eb, r`,
    [restaurantId, normalized],
  );
  const row = res.rows[0];
  if (!row) {
    throw new EventsEngineError(404, "NOT_FOUND", `Aucun billet trouvé pour le code ${normalized}.`);
  }

  if (row.ticket_state === "canceled") {
    throw new EventsEngineError(409, "BUSINESS_RULE", "Ce billet a été annulé.");
  }
  if (row.ticket_state === "pending_payment") {
    throw new EventsEngineError(
      409,
      "BUSINESS_RULE",
      "Ce billet est encore en attente de règlement Mobile Money.",
    );
  }

  if (row.ticket_state === "checked_in" && row.checked_in_at) {
    return {
      ticketCode: row.ticket_code,
      eventTitle: row.title_fr,
      guestName: row.guest_name,
      seatsCount: Number(row.seats_count),
      alreadyCheckedIn: true,
      checkedInAt: new Date(row.checked_in_at).toISOString(),
    };
  }

  const nowIso = new Date().toISOString();
  await client.query(
    `UPDATE event_bookings
     SET ticket_state = 'checked_in',
         checked_in_at = $3::timestamptz,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [restaurantId, row.id, nowIso],
  );

  if (row.res_state === "confirmed") {
    await client.query(
      `UPDATE reservations
       SET state = 'checked_in',
           version = version + 1,
           updated_at = now()
       WHERE restaurant_id = $1 AND id = $2`,
      [restaurantId, row.reservation_id],
    );
    await client.query(
      `INSERT INTO reservation_events (
         restaurant_id, reservation_id, actor_user_id, actor_kind,
         from_state, to_state, event_type, metadata_redacted
       )
       VALUES ($1, $2, $3, 'staff', 'confirmed', 'checked_in', 'event_ticket_checked_in', $4::jsonb)`,
      [
        restaurantId,
        row.reservation_id,
        actor.userId,
        JSON.stringify({ ticketCode: row.ticket_code }),
      ],
    );
  }

  return {
    ticketCode: row.ticket_code,
    eventTitle: row.title_fr,
    guestName: row.guest_name,
    seatsCount: Number(row.seats_count),
    alreadyCheckedIn: false,
    checkedInAt: nowIso,
  };
}
