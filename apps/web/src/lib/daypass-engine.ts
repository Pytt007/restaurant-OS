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
  CreateDayPassOfferBody,
  CreatePublicDayPassBookingBody,
  DayPassOfferDto,
  DayPassOfferKindDto,
  DayPassStateDto,
  DayPassTicketSummaryDto,
  PatchDayPassOfferBody,
  ReservationDepositSummaryDto,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  computePrivateTokenExpiresAt,
  localDateTimeToUtc,
  normalizeCustomerEmail,
  normalizeCustomerPhone,
  utcToLocalDateString,
  type ReservationState,
} from "@ros/domain";

export class DayPassEngineError extends Error {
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
    code: DayPassEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "DayPassEngineError";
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

function randomCode(prefix: "ROS" | "PASS" | "DEP", length = 8): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(length);
  let out = `${prefix}-`;
  for (let i = 0; i < length; i += 1) {
    out += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return out;
}

export function canReadDayPass(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "dashboard:read") ||
    actorHasPermission(actor, "reservation:read") ||
    actorHasPermission(actor, "table:read")
  );
}

export function canWriteDayPass(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "schedule:write") ||
    actorHasPermission(actor, "table:write")
  );
}

export function canCheckInDayPass(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "reservation:checkin") ||
    actorHasPermission(actor, "reservation:confirm") ||
    actorHasPermission(actor, "schedule:write")
  );
}

export async function hasDayPassSchemaInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (
       to_regclass('public.daypass_offers') IS NOT NULL
       AND to_regclass('public.daypass_bookings') IS NOT NULL
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

interface OfferWithBookedRow {
  id: string;
  title_fr: string;
  title_en: string | null;
  description_fr: string | null;
  description_en: string | null;
  kind: DayPassOfferKindDto;
  daily_units: number;
  booked_units: number;
  max_guests_per_unit: number;
  pass_price_xof: number;
  minimum_spend_xof: number;
  check_in_time: string;
  check_out_time: string;
  prepayment_required: boolean;
  is_active: boolean;
  sort_order: number;
}

function mapOfferRow(row: OfferWithBookedRow): DayPassOfferDto {
  const daily = Number(row.daily_units);
  const booked = Number(row.booked_units ?? 0);
  const passPrice = Number(row.pass_price_xof);
  const minSpend = Number(row.minimum_spend_xof);
  const unitGuaranteeXof = Math.max(passPrice, minSpend);

  return {
    id: row.id,
    titleFr: row.title_fr,
    titleEn: row.title_en,
    descriptionFr: row.description_fr,
    descriptionEn: row.description_en,
    kind: row.kind,
    dailyUnits: daily,
    bookedUnitsOnDate: booked,
    remainingUnitsOnDate: Math.max(0, daily - booked),
    maxGuestsPerUnit: Number(row.max_guests_per_unit),
    passPriceXof: passPrice,
    minimumSpendXof: minSpend,
    unitGuaranteeXof,
    checkInTime: row.check_in_time,
    checkOutTime: row.check_out_time,
    prepaymentRequired: Boolean(row.prepayment_required),
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order),
  };
}

export async function listDayPassOffersForDateInTx(
  client: PoolClient,
  restaurantId: string,
  localDate: string,
  options?: { activeOnly?: boolean },
): Promise<DayPassOfferDto[]> {
  if (!(await hasDayPassSchemaInTx(client))) return [];

  const activeClause = options?.activeOnly ? "AND o.is_active = true" : "";
  const res = await client.query<OfferWithBookedRow>(
    `SELECT o.id, o.title_fr, o.title_en, o.description_fr, o.description_en,
            o.kind, o.daily_units, o.max_guests_per_unit,
            o.pass_price_xof, o.minimum_spend_xof,
            o.check_in_time, o.check_out_time, o.prepayment_required,
            o.is_active, o.sort_order,
            COALESCE((
              SELECT SUM(b.units_count)::int
              FROM daypass_bookings b
              WHERE b.restaurant_id = o.restaurant_id
                AND b.offer_id = o.id
                AND b.booking_date = $2::date
                AND b.pass_state <> 'canceled'
            ), 0) AS booked_units
     FROM daypass_offers o
     WHERE o.restaurant_id = $1
       ${activeClause}
     ORDER BY o.sort_order ASC, o.created_at ASC`,
    [restaurantId, localDate],
  );
  return res.rows.map(mapOfferRow);
}

export async function getStaffDayPassOverviewInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  requestedDate?: string | undefined,
) {
  if (!canReadDayPass(actor)) {
    throw new DayPassEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const restRes = await client.query<{ slug: string; timezone: string }>(
    `SELECT slug, timezone FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new DayPassEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const localDate =
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
      ? requestedDate
      : utcToLocalDateString(new Date(), rest.timezone);

  const migrationReady = await hasDayPassSchemaInTx(client);
  if (!migrationReady) {
    return {
      migrationReady: false,
      restaurantSlug: rest.slug,
      timezone: rest.timezone,
      localDate,
      permissions: {
        canWrite: canWriteDayPass(actor),
        canCheckIn: canCheckInDayPass(actor),
      },
      kpis: {
        activeOffersCount: 0,
        bookedUnitsToday: 0,
        guaranteedMinimumSpendXof: 0,
        checkedInPassesCount: 0,
      },
      offers: [] as DayPassOfferDto[],
      bookings: [] as Array<{
        id: string;
        passCode: string;
        reservationReference: string;
        offerTitle: string;
        bookingDate: string;
        unitsCount: number;
        guestsCount: number;
        totalGuaranteeXof: number;
        passState: DayPassStateDto;
        guestName: string;
        guestPhone: string | null;
      }>,
    };
  }

  const offers = await listDayPassOffersForDateInTx(client, restaurantId, localDate);

  const bookingsRes = await client.query<{
    id: string;
    pass_code: string;
    public_reference: string;
    title_fr: string;
    booking_date: string;
    units_count: number;
    guests_count: number;
    total_guarantee_xof: number;
    pass_state: DayPassStateDto;
    guest_name: string;
    guest_phone: string | null;
  }>(
    `SELECT b.id, b.pass_code, r.public_reference, o.title_fr,
            b.booking_date::text AS booking_date,
            b.units_count, b.guests_count, b.total_guarantee_xof, b.pass_state,
            c.name AS guest_name, c.phone_e164 AS guest_phone
     FROM daypass_bookings b
     INNER JOIN daypass_offers o ON o.id = b.offer_id AND o.restaurant_id = b.restaurant_id
     INNER JOIN reservations r ON r.id = b.reservation_id AND r.restaurant_id = b.restaurant_id
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE b.restaurant_id = $1
     ORDER BY b.booking_date DESC, b.created_at DESC
     LIMIT 120`,
    [restaurantId],
  );

  const bookings = bookingsRes.rows.map((b) => ({
    id: b.id,
    passCode: b.pass_code,
    reservationReference: b.public_reference,
    offerTitle: b.title_fr,
    bookingDate: b.booking_date,
    unitsCount: Number(b.units_count),
    guestsCount: Number(b.guests_count),
    totalGuaranteeXof: Number(b.total_guarantee_xof),
    passState: b.pass_state,
    guestName: b.guest_name,
    guestPhone: b.guest_phone,
  }));

  const bookedUnitsToday = offers.reduce((acc, o) => acc + o.bookedUnitsOnDate, 0);
  const guaranteedMinimumSpendXof = bookings
    .filter((b) => b.passState === "valid" || b.passState === "checked_in")
    .reduce((acc, b) => acc + b.totalGuaranteeXof, 0);
  const checkedInPassesCount = bookings.filter((b) => b.passState === "checked_in").length;

  return {
    migrationReady: true,
    restaurantSlug: rest.slug,
    timezone: rest.timezone,
    localDate,
    permissions: {
      canWrite: canWriteDayPass(actor),
      canCheckIn: canCheckInDayPass(actor),
    },
    kpis: {
      activeOffersCount: offers.filter((o) => o.isActive).length,
      bookedUnitsToday,
      guaranteedMinimumSpendXof,
      checkedInPassesCount,
    },
    offers,
    bookings,
  };
}

export async function createDayPassOfferInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: CreateDayPassOfferBody,
): Promise<DayPassOfferDto> {
  if (!canWriteDayPass(actor)) {
    throw new DayPassEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasDayPassSchemaInTx(client))) {
    throw new DayPassEngineError(
      409,
      "BUSINESS_RULE",
      "La migration SQL 0023 (Vague 5) doit être appliquée.",
    );
  }

  const ins = await client.query<OfferWithBookedRow>(
    `INSERT INTO daypass_offers (
       restaurant_id, title_fr, title_en, description_fr, description_en,
       kind, daily_units, max_guests_per_unit, pass_price_xof, minimum_spend_xof,
       check_in_time, check_out_time, prepayment_required, is_active, sort_order
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING id, title_fr, title_en, description_fr, description_en,
               kind, daily_units, 0::int AS booked_units, max_guests_per_unit,
               pass_price_xof, minimum_spend_xof, check_in_time, check_out_time,
               prepayment_required, is_active, sort_order`,
    [
      restaurantId,
      body.titleFr.trim(),
      body.titleEn?.trim() || null,
      body.descriptionFr?.trim() || null,
      body.descriptionEn?.trim() || null,
      body.kind,
      body.dailyUnits,
      body.maxGuestsPerUnit,
      body.passPriceXof,
      body.minimumSpendXof,
      body.checkInTime,
      body.checkOutTime,
      body.prepaymentRequired,
      body.isActive,
      body.sortOrder,
    ],
  );
  const created = mapOfferRow(ins.rows[0]!);

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "sensitive_settings",
    action: "daypass_offer_created",
    objectKind: "daypass_offer",
    objectId: created.id,
    diff: {
      titleFr: created.titleFr,
      dailyUnits: created.dailyUnits,
      minimumSpendXof: created.minimumSpendXof,
    },
  });

  return created;
}

export async function seedBeachClubDayPassTemplateInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<void> {
  if (!canWriteDayPass(actor)) {
    throw new DayPassEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasDayPassSchemaInTx(client))) {
    throw new DayPassEngineError(409, "BUSINESS_RULE", "Migration SQL 0023 requise.");
  }

  const countRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM daypass_offers WHERE restaurant_id = $1`,
    [restaurantId],
  );
  if (Number(countRes.rows[0]?.cnt ?? 0) > 0) {
    throw new DayPassEngineError(
      409,
      "CONFLICT",
      "Des offres Day-Pass existent déjà sur cet établissement.",
    );
  }

  const templates: CreateDayPassOfferBody[] = [
    {
      titleFr: "Transat Bord de Lagune / Piscine",
      titleEn: "Poolside & Lagoon Sunbed",
      descriptionFr: "Serviette de plage incluse + crédit consommation au bar & restaurant.",
      descriptionEn: "Towel service included + full F&B credit at the bar & restaurant.",
      kind: "sunbed",
      dailyUnits: 16,
      maxGuestsPerUnit: 1,
      passPriceXof: 10000,
      minimumSpendXof: 25000,
      checkInTime: "10:00",
      checkOutTime: "18:00",
      prepaymentRequired: true,
      isActive: true,
      sortOrder: 1,
    },
    {
      titleFr: "Lit Balinais Duo (Daybed)",
      titleEn: "Duo Balinese Daybed",
      descriptionFr: "Grand lit double ombragé face à l'eau pour 2 personnes avec Minimum Spend inclus.",
      descriptionEn: "Shaded waterfront double daybed for 2 guests with F&B minimum spend included.",
      kind: "daybed",
      dailyUnits: 6,
      maxGuestsPerUnit: 2,
      passPriceXof: 20000,
      minimumSpendXof: 60000,
      checkInTime: "10:00",
      checkOutTime: "18:30",
      prepaymentRequired: true,
      isActive: true,
      sortOrder: 2,
    },
    {
      titleFr: "Cabana VIP Privée (jusqu'à 6 pers.)",
      titleEn: "Private VIP Cabana (up to 6 guests)",
      descriptionFr: "Espace salon privatif, service dédié et Minimum Spend 100 % consommable à la carte.",
      descriptionEn: "Private lounge cabana, dedicated waiter & 100% redeemable F&B minimum spend.",
      kind: "cabana",
      dailyUnits: 3,
      maxGuestsPerUnit: 6,
      passPriceXof: 0,
      minimumSpendXof: 150000,
      checkInTime: "10:30",
      checkOutTime: "19:00",
      prepaymentRequired: true,
      isActive: true,
      sortOrder: 3,
    },
  ];

  for (const tpl of templates) {
    await createDayPassOfferInTx(client, restaurantId, actor, tpl);
  }
}

export async function updateDayPassOfferInTx(
  client: PoolClient,
  restaurantId: string,
  offerId: string,
  actor: TenantActor,
  body: PatchDayPassOfferBody,
): Promise<void> {
  if (!canWriteDayPass(actor)) {
    throw new DayPassEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  const curRes = await client.query<{
    is_active: boolean;
    title_fr: string;
    daily_units: number;
    pass_price_xof: number;
    minimum_spend_xof: number;
  }>(
    `SELECT is_active, title_fr, daily_units, pass_price_xof, minimum_spend_xof
     FROM daypass_offers
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [restaurantId, offerId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new DayPassEngineError(404, "NOT_FOUND", "Offre Day-Pass introuvable.");
  }

  await client.query(
    `UPDATE daypass_offers
     SET is_active = $3,
         title_fr = $4,
         daily_units = $5,
         pass_price_xof = $6,
         minimum_spend_xof = $7,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [
      restaurantId,
      offerId,
      body.isActive !== undefined ? body.isActive : Boolean(cur.is_active),
      body.titleFr !== undefined ? body.titleFr.trim() : cur.title_fr,
      body.dailyUnits ?? Number(cur.daily_units),
      body.passPriceXof ?? Number(cur.pass_price_xof),
      body.minimumSpendXof ?? Number(cur.minimum_spend_xof),
    ],
  );
}

export async function deleteDayPassOfferInTx(
  client: PoolClient,
  restaurantId: string,
  offerId: string,
  actor: TenantActor,
): Promise<void> {
  if (!canWriteDayPass(actor)) {
    throw new DayPassEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  const del = await client.query(
    `DELETE FROM daypass_offers WHERE restaurant_id = $1 AND id = $2`,
    [restaurantId, offerId],
  );
  if (del.rowCount === 0) {
    throw new DayPassEngineError(404, "NOT_FOUND", "Offre Day-Pass introuvable.");
  }
}

export async function createPublicDayPassBookingInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    offerId: string;
    body: CreatePublicDayPassBookingBody;
    locale: "fr" | "en";
  },
): Promise<{
  reservationId: string;
  reservationReference: string;
  state: ReservationState;
  privateToken: string;
  privateLink: string;
  dayPass: DayPassTicketSummaryDto;
  deposit: ReservationDepositSummaryDto | null;
}> {
  if (!(await hasDayPassSchemaInTx(client))) {
    throw new DayPassEngineError(409, "BUSINESS_RULE", "Module Day-Pass non activé.");
  }

  const restRes = await client.query<{
    name: string;
    slug: string;
    status: string;
    timezone: string;
  }>(
    `SELECT name, slug, status, timezone FROM restaurants WHERE id = $1 FOR UPDATE`,
    [params.restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest || rest.status !== "active") {
    throw new DayPassEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const offerRes = await client.query<{
    id: string;
    title_fr: string;
    title_en: string | null;
    kind: DayPassOfferKindDto;
    daily_units: number;
    max_guests_per_unit: number;
    pass_price_xof: number;
    minimum_spend_xof: number;
    check_in_time: string;
    check_out_time: string;
    prepayment_required: boolean;
    is_active: boolean;
  }>(
    `SELECT id, title_fr, title_en, kind, daily_units, max_guests_per_unit,
            pass_price_xof, minimum_spend_xof, check_in_time, check_out_time,
            prepayment_required, is_active
     FROM daypass_offers
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [params.restaurantId, params.offerId],
  );
  const offer = offerRes.rows[0];
  if (!offer || !offer.is_active) {
    throw new DayPassEngineError(404, "NOT_FOUND", "Espace Day-Pass introuvable.");
  }

  const maxAllowedGuests = Number(offer.max_guests_per_unit) * params.body.unitsCount;
  if (params.body.guestsCount > maxAllowedGuests) {
    throw new DayPassEngineError(
      400,
      "INVALID_INPUT",
      `Capacité maximale dépassée (${maxAllowedGuests} personne(s) max pour ${params.body.unitsCount} unité(s)).`,
    );
  }

  const bookedRes = await client.query<{ booked: number }>(
    `SELECT COALESCE(SUM(units_count), 0)::int AS booked
     FROM daypass_bookings
     WHERE restaurant_id = $1
       AND offer_id = $2
       AND booking_date = $3::date
       AND pass_state <> 'canceled'`,
    [params.restaurantId, offer.id, params.body.bookingDate],
  );
  const booked = Number(bookedRes.rows[0]?.booked ?? 0);
  const remaining = Math.max(0, Number(offer.daily_units) - booked);
  if (params.body.unitsCount > remaining) {
    throw new DayPassEngineError(
      409,
      "CONFLICT",
      remaining === 0
        ? "Cet espace affiche complet à cette date."
        : `Il ne reste que ${remaining} unité(s) disponible(s) à cette date.`,
    );
  }

  const startsAt = localDateTimeToUtc(
    params.body.bookingDate,
    offer.check_in_time,
    rest.timezone,
  );
  let endsAt = localDateTimeToUtc(
    params.body.bookingDate,
    offer.check_out_time,
    rest.timezone,
  );
  if (endsAt <= startsAt) {
    endsAt = new Date(startsAt.getTime() + 6 * 3_600_000);
  }

  const nowUtc = new Date();
  if (endsAt <= nowUtc) {
    throw new DayPassEngineError(409, "BUSINESS_RULE", "Cette date Day-Pass est déjà passée.");
  }

  const normalizedPhone = normalizeCustomerPhone(params.body.phone);
  const normalizedEmail = normalizeCustomerEmail(params.body.email ?? null);
  const cleanName = params.body.name.trim().slice(0, 120);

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

  const unitPassPrice = Number(offer.pass_price_xof);
  const unitMinSpend = Number(offer.minimum_spend_xof);
  const unitGuarantee = Math.max(unitPassPrice, unitMinSpend);
  const totalGuaranteeXof = unitGuarantee * params.body.unitsCount;

  const depositSchemaReady = await hasDepositSchemaInTx(client);
  const requiresGuarantee =
    Boolean(offer.prepayment_required) && totalGuaranteeXof >= 500 && depositSchemaReady;
  const canStartPending = startsAt.getTime() > nowUtc.getTime() + 5 * 60_000;
  const initialResState: ReservationState =
    requiresGuarantee && canStartPending ? "pending" : "confirmed";
  const pendingExpiresAt =
    initialResState === "pending"
      ? new Date(Math.min(startsAt.getTime(), nowUtc.getTime() + 60 * 60_000))
      : null;

  const publicReference = randomCode("ROS", 8);
  const resIns = await client.query<{ id: string }>(
    `INSERT INTO reservations (
       restaurant_id, public_reference, customer_id, party_size,
       service_name, service_start, service_end, duration_minutes,
       state, confirmation_mode, expires_at, source, notes_redacted
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 180, $8, $9, $10, 'public', $11)
     RETURNING id`,
    [
      params.restaurantId,
      publicReference,
      customerId,
      params.body.guestsCount,
      `Day-Pass · ${offer.title_fr}`.slice(0, 80),
      startsAt.toISOString(),
      endsAt.toISOString(),
      initialResState,
      initialResState === "pending" ? "manual" : "auto",
      pendingExpiresAt ? pendingExpiresAt.toISOString() : null,
      `[Day-Pass ${params.body.unitsCount}× ${offer.title_fr}] ${params.body.notes?.trim() ?? ""}`
        .trim()
        .slice(0, 480),
    ],
  );
  const reservationId = resIns.rows[0]!.id;

  await client.query(
    `INSERT INTO reservation_events (
       restaurant_id, reservation_id, actor_user_id, actor_kind,
       from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, NULL, 'guest', NULL, $3, 'daypass_booking_created', $4::jsonb)`,
    [
      params.restaurantId,
      reservationId,
      initialResState,
      JSON.stringify({ offerId: offer.id, unitsCount: params.body.unitsCount }),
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

  const passCode = randomCode("PASS", 8);
  const passState: DayPassStateDto = requiresGuarantee ? "pending_payment" : "valid";
  await client.query(
    `INSERT INTO daypass_bookings (
       restaurant_id, offer_id, reservation_id, pass_code, booking_date,
       units_count, guests_count, unit_pass_price_xof, unit_minimum_spend_xof,
       total_guarantee_xof, pass_state
     )
     VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11)`,
    [
      params.restaurantId,
      offer.id,
      reservationId,
      passCode,
      params.body.bookingDate,
      params.body.unitsCount,
      params.body.guestsCount,
      unitPassPrice,
      unitMinSpend,
      totalGuaranteeXof,
      passState,
    ],
  );

  let deposit: ReservationDepositSummaryDto | null = null;
  if (requiresGuarantee) {
    const depRef = randomCode("DEP", 8);
    const provider =
      params.body.paymentMethod === "card"
        ? "card_simulator"
        : isDepositSimulatorAvailable()
          ? "jeko_simulator"
          : "jeko";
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
        totalGuaranteeXof,
        params.body.paymentMethod,
        provider,
        `Day-Pass ${passCode} — ${offer.title_fr}`.slice(0, 280),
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
    partySize: params.body.guestsCount,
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
    dayPass: {
      passCode,
      offerId: offer.id,
      offerTitleFr: offer.title_fr,
      offerTitleEn: offer.title_en,
      offerKind: offer.kind,
      bookingDate: params.body.bookingDate,
      checkInTime: offer.check_in_time,
      checkOutTime: offer.check_out_time,
      unitsCount: params.body.unitsCount,
      guestsCount: params.body.guestsCount,
      unitPassPriceXof: unitPassPrice,
      unitMinimumSpendXof: unitMinSpend,
      totalGuaranteeXof,
      passState,
      checkedInAt: null,
    },
    deposit,
  };
}

export async function loadReservationDayPassTicketInTx(
  client: PoolClient,
  restaurantId: string,
  reservationId: string,
): Promise<DayPassTicketSummaryDto | null> {
  if (!(await hasDayPassSchemaInTx(client))) return null;

  const res = await client.query<{
    pass_code: string;
    offer_id: string;
    title_fr: string;
    title_en: string | null;
    kind: DayPassOfferKindDto;
    booking_date: string;
    check_in_time: string;
    check_out_time: string;
    units_count: number;
    guests_count: number;
    unit_pass_price_xof: number;
    unit_minimum_spend_xof: number;
    total_guarantee_xof: number;
    pass_state: DayPassStateDto;
    checked_in_at: Date | null;
  }>(
    `SELECT b.pass_code, b.offer_id, o.title_fr, o.title_en, o.kind,
            b.booking_date::text AS booking_date,
            o.check_in_time, o.check_out_time,
            b.units_count, b.guests_count,
            b.unit_pass_price_xof, b.unit_minimum_spend_xof, b.total_guarantee_xof,
            b.pass_state, b.checked_in_at
     FROM daypass_bookings b
     INNER JOIN daypass_offers o ON o.id = b.offer_id AND o.restaurant_id = b.restaurant_id
     WHERE b.restaurant_id = $1 AND b.reservation_id = $2
     LIMIT 1`,
    [restaurantId, reservationId],
  );
  const row = res.rows[0];
  if (!row) return null;

  return {
    passCode: row.pass_code,
    offerId: row.offer_id,
    offerTitleFr: row.title_fr,
    offerTitleEn: row.title_en,
    offerKind: row.kind,
    bookingDate: row.booking_date,
    checkInTime: row.check_in_time,
    checkOutTime: row.check_out_time,
    unitsCount: Number(row.units_count),
    guestsCount: Number(row.guests_count),
    unitPassPriceXof: Number(row.unit_pass_price_xof),
    unitMinimumSpendXof: Number(row.unit_minimum_spend_xof),
    totalGuaranteeXof: Number(row.total_guarantee_xof),
    passState: row.pass_state,
    checkedInAt: row.checked_in_at ? new Date(row.checked_in_at).toISOString() : null,
  };
}

export async function checkInDayPassByCodeInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  rawCode: string,
): Promise<{
  passCode: string;
  offerTitle: string;
  guestName: string;
  guestsCount: number;
  unitsCount: number;
  alreadyCheckedIn: boolean;
  checkedInAt: string;
}> {
  if (!canCheckInDayPass(actor)) {
    throw new DayPassEngineError(403, "FORBIDDEN", "Permission reservation:checkin requise.");
  }
  if (!(await hasDayPassSchemaInTx(client))) {
    throw new DayPassEngineError(409, "BUSINESS_RULE", "Migration SQL 0023 requise.");
  }

  const normalized = rawCode.trim().toUpperCase();
  const res = await client.query<{
    id: string;
    reservation_id: string;
    pass_code: string;
    units_count: number;
    guests_count: number;
    pass_state: DayPassStateDto;
    checked_in_at: Date | null;
    title_fr: string;
    guest_name: string;
    res_state: string;
  }>(
    `SELECT b.id, b.reservation_id, b.pass_code, b.units_count, b.guests_count,
            b.pass_state, b.checked_in_at,
            o.title_fr, c.name AS guest_name, r.state AS res_state
     FROM daypass_bookings b
     INNER JOIN daypass_offers o ON o.id = b.offer_id AND o.restaurant_id = b.restaurant_id
     INNER JOIN reservations r ON r.id = b.reservation_id AND r.restaurant_id = b.restaurant_id
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE b.restaurant_id = $1 AND b.pass_code = $2
     FOR UPDATE OF b, r`,
    [restaurantId, normalized],
  );
  const row = res.rows[0];
  if (!row) {
    throw new DayPassEngineError(404, "NOT_FOUND", `Aucun Day-Pass trouvé pour ${normalized}.`);
  }
  if (row.pass_state === "canceled") {
    throw new DayPassEngineError(409, "BUSINESS_RULE", "Ce Day-Pass a été annulé.");
  }
  if (row.pass_state === "pending_payment") {
    throw new DayPassEngineError(
      409,
      "BUSINESS_RULE",
      "Ce Day-Pass est encore en attente de garantie Mobile Money ou Carte Bancaire.",
    );
  }
  if (row.pass_state === "checked_in" && row.checked_in_at) {
    return {
      passCode: row.pass_code,
      offerTitle: row.title_fr,
      guestName: row.guest_name,
      guestsCount: Number(row.guests_count),
      unitsCount: Number(row.units_count),
      alreadyCheckedIn: true,
      checkedInAt: new Date(row.checked_in_at).toISOString(),
    };
  }

  const nowIso = new Date().toISOString();
  await client.query(
    `UPDATE daypass_bookings
     SET pass_state = 'checked_in',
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
  }

  return {
    passCode: row.pass_code,
    offerTitle: row.title_fr,
    guestName: row.guest_name,
    guestsCount: Number(row.guests_count),
    unitsCount: Number(row.units_count),
    alreadyCheckedIn: false,
    checkedInAt: nowIso,
  };
}
