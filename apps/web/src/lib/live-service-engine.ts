import "server-only";
import { randomBytes } from "node:crypto";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import {
  DayPassEngineError,
  checkInDayPassByCodeInTx,
} from "@/lib/daypass-engine";
import { hasDepositSchemaInTx } from "@/lib/deposit-policy-db";
import { hasDigitalMenuSchemaInTx } from "@/lib/digital-menu-engine";
import {
  EventsEngineError,
  checkInEventTicketByCodeInTx,
  hasEventsSchemaInTx,
} from "@/lib/events-engine";
import { actorHasPermission, type TenantActor } from "@/lib/rbac";
import {
  ReservationEngineError,
  transitionReservationInTransaction,
} from "@/lib/reservation-engine";
import { hasOnlinePauseColumnsInTx } from "@/lib/availability-db";
import type {
  CreateWalkInBody,
  EventTicketStateDto,
  LiveFloorTableItemDto,
  LiveServiceReservationCardDto,
  LiveServiceSnapshotData,
  OnlineBookingPauseStatusDto,
  QuickCheckInCodeBody,
  SetOnlineBookingPauseBody,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  addDaysToLocalDate,
  localDateTimeToUtc,
  normalizeCustomerPhone,
  utcToLocalDateString,
} from "@ros/domain";

export class LiveServiceEngineError extends Error {
  readonly status: number;
  readonly code:
    | "INVALID_INPUT"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "OCCUPANCY_CONFLICT"
    | "BUSINESS_RULE"
    | "PROVIDER_UNAVAILABLE";

  constructor(
    status: number,
    code: LiveServiceEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "LiveServiceEngineError";
    this.status = status;
    this.code = code;
  }
}

function generateWalkInReference(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let out = "ROS-";
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return out;
}

function snapWalkInDuration(rawMinutes: number): 60 | 90 | 120 | 150 | 180 {
  const allowed: Array<60 | 90 | 120 | 150 | 180> = [60, 90, 120, 150, 180];
  let best: 60 | 90 | 120 | 150 | 180 = 90;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const c of allowed) {
    const d = Math.abs(c - rawMinutes);
    if (d < bestDist) {
      best = c;
      bestDist = d;
    }
  }
  return best;
}

function normalizeTableShape(
  rawShape: string | null | undefined,
): "rect" | "round" | "square" | "booth" {
  if (rawShape === "round") return "round";
  if (rawShape === "square") return "square";
  if (rawShape === "booth") return "booth";
  return "rect";
}

export function canReadLiveService(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "reservation:read") ||
    actorHasPermission(actor, "table:read") ||
    actorHasPermission(actor, "dashboard:read")
  );
}

export function canSeatAndCheckInLiveService(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "reservation:checkin") ||
    actorHasPermission(actor, "reservation:seat") ||
    actorHasPermission(actor, "reservation:complete")
  );
}

export function canCreateWalkInLiveService(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "reservation:create") ||
    actorHasPermission(actor, "reservation:seat")
  );
}

export function canManageOnlinePauseLiveService(actor: TenantActor): boolean {
  return (
    actor.isPrimaryOwner ||
    actorHasPermission(actor, "schedule:write") ||
    actorHasPermission(actor, "table:write") ||
    actorHasPermission(actor, "reservation:seat")
  );
}

async function hasCrmVague1ColumnsInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_attribute
       WHERE attrelid = to_regclass('public.customers')
         AND attname = 'tags'
         AND NOT attisdropped
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

async function hasZonePlanSizeColumnsInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_attribute
       WHERE attrelid = to_regclass('public.zones')
         AND attname = 'plan_width'
         AND NOT attisdropped
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

async function hasTableShapeColumnInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_attribute
       WHERE attrelid = to_regclass('public.dining_tables')
         AND attname = 'shape'
         AND NOT attisdropped
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

export async function getLiveServiceSnapshotInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  options?: { localDate?: string | undefined; nowUtc?: Date | undefined },
): Promise<LiveServiceSnapshotData> {
  if (!canReadLiveService(actor)) {
    throw new LiveServiceEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const hasOnlinePause = await hasOnlinePauseColumnsInTx(client);
  const restRes = await client.query<{
    id: string;
    name: string;
    slug: string;
    timezone: string;
    online_booking_paused_until?: Date | string | null;
    online_booking_pause_reason?: string | null;
  }>(
    hasOnlinePause
      ? `SELECT id, name, slug, timezone, online_booking_paused_until, online_booking_pause_reason
         FROM restaurants WHERE id = $1 LIMIT 1`
      : `SELECT id, name, slug, timezone FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new LiveServiceEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const nowUtc = options?.nowUtc ?? new Date();
  const localDate =
    options?.localDate && /^\d{4}-\d{2}-\d{2}$/.test(options.localDate)
      ? options.localDate
      : utcToLocalDateString(nowUtc, rest.timezone);

  const dayStartUtc = localDateTimeToUtc(localDate, "00:00", rest.timezone);
  const dayEndUtc = new Date(dayStartUtc.getTime() + 28 * 3_600_000); // couvre les services passant minuit (+4h)

  // Requêtes séquentielles sur le PoolClient (zéro requête concurrente sur un même client pg)
  const hasZoneSize = await hasZonePlanSizeColumnsInTx(client);
  const hasShape = await hasTableShapeColumnInTx(client);
  const hasCrmTags = await hasCrmVague1ColumnsInTx(client);
  const hasDeposits = await hasDepositSchemaInTx(client);
  const hasMenu = await hasDigitalMenuSchemaInTx(client);
  const hasEvents = await hasEventsSchemaInTx(client);
  const wlCheckRes = await client.query<{ ok: boolean }>(
    `SELECT (to_regclass('public.waitlist_entries') IS NOT NULL) AS ok`,
  );
  const hasWaitlist = Boolean(wlCheckRes.rows[0]?.ok);

  const zonesRes = await client.query<{
    id: string;
    name: string;
    plan_width?: number;
    plan_height?: number;
  }>(
    hasZoneSize
      ? `SELECT id, name, plan_width, plan_height
         FROM zones
         WHERE restaurant_id = $1 AND is_active = true
         ORDER BY sort_order ASC, name ASC`
      : `SELECT id, name
         FROM zones
         WHERE restaurant_id = $1 AND is_active = true
         ORDER BY sort_order ASC, name ASC`,
    [restaurantId],
  );

  const zones = zonesRes.rows.map((z) => ({
    id: z.id,
    name: z.name,
    planWidth: Number(z.plan_width ?? 1000),
    planHeight: Number(z.plan_height ?? 620),
  }));

  const tablesRes = await client.query<{
    id: string;
    zone_id: string;
    zone_name: string;
    label: string;
    min_capacity: number;
    max_capacity: number;
    shape?: string | null;
    pos_x: string | number | null;
    pos_y: string | number | null;
    width: string | number | null;
    height: string | number | null;
  }>(
    hasShape
      ? `SELECT t.id, t.zone_id, z.name AS zone_name, t.label,
                t.min_capacity, t.max_capacity, t.shape,
                t.pos_x, t.pos_y, t.width, t.height
         FROM dining_tables t
         INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
         WHERE t.restaurant_id = $1 AND t.is_active = true AND z.is_active = true
         ORDER BY z.sort_order ASC, t.label ASC`
      : `SELECT t.id, t.zone_id, z.name AS zone_name, t.label,
                t.min_capacity, t.max_capacity,
                t.pos_x, t.pos_y, t.width, t.height
         FROM dining_tables t
         INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
         WHERE t.restaurant_id = $1 AND t.is_active = true AND z.is_active = true
         ORDER BY z.sort_order ASC, t.label ASC`,
    [restaurantId],
  );

  // Blocs manuels actifs à l'instant T
  const blocksRes = await client.query<{ table_id: string; reason: string }>(
    `SELECT table_id, reason
     FROM occupancy_blocks
     WHERE restaurant_id = $1
       AND active = true
       AND block_kind = 'manual_block'
       AND period @> $2::timestamptz`,
    [restaurantId, nowUtc.toISOString()],
  );
  const manualBlockByTable = new Map<string, string>();
  for (const b of blocksRes.rows) {
    manualBlockByTable.set(b.table_id, b.reason);
  }

  // Réservations actives de la journée (ou actuellement installées)
  const resQuery = await client.query<{
    id: string;
    public_reference: string;
    version: number;
    state: string;
    source: string;
    party_size: number;
    service_name: string;
    service_start: Date;
    service_end: Date;
    notes_redacted: string | null;
    updated_at: Date;
    guest_name: string;
    guest_phone: string | null;
    crm_tags?: string[] | null;
    dietary_notes?: string | null;
  }>(
    hasCrmTags
      ? `SELECT r.id, r.public_reference, r.version, r.state, r.source, r.party_size,
                r.service_name, r.service_start, r.service_end, r.notes_redacted, r.updated_at,
                c.name AS guest_name, c.phone_e164 AS guest_phone,
                c.tags AS crm_tags, c.dietary_notes
         FROM reservations r
         INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
         WHERE r.restaurant_id = $1
           AND (
             (r.service_start >= $2::timestamptz AND r.service_start < $3::timestamptz)
             OR r.state IN ('checked_in', 'seated')
           )
           AND r.state NOT IN ('rejected', 'expired')
         ORDER BY r.service_start ASC`
      : `SELECT r.id, r.public_reference, r.version, r.state, r.source, r.party_size,
                r.service_name, r.service_start, r.service_end, r.notes_redacted, r.updated_at,
                c.name AS guest_name, c.phone_e164 AS guest_phone
         FROM reservations r
         INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
         WHERE r.restaurant_id = $1
           AND (
             (r.service_start >= $2::timestamptz AND r.service_start < $3::timestamptz)
             OR r.state IN ('checked_in', 'seated')
           )
           AND r.state NOT IN ('rejected', 'expired')
         ORDER BY r.service_start ASC`,
    [restaurantId, dayStartUtc.toISOString(), dayEndUtc.toISOString()],
  );

  const resIds = resQuery.rows.map((r) => r.id);

  const allocByRes = new Map<string, Array<{ tableId: string; label: string }>>();
  const seatedAtByRes = new Map<string, Date>();
  const depositByRes = new Map<string, { state: string; amountXof: number }>();
  const preorderByRes = new Map<string, { count: number; summary: string }>();
  const eventByRes = new Map<
    string,
    { ticketCode: string; title: string; ticketState: EventTicketStateDto }
  >();

  if (resIds.length > 0) {
    const allocRes = await client.query<{
      reservation_id: string;
      table_id: string;
      label: string;
    }>(
      `SELECT a.reservation_id, a.table_id, t.label
       FROM reservation_table_allocations a
       INNER JOIN dining_tables t ON t.id = a.table_id AND t.restaurant_id = a.restaurant_id
       WHERE a.restaurant_id = $1
         AND a.active = true
         AND a.reservation_id = ANY($2::uuid[])
       ORDER BY t.label ASC`,
      [restaurantId, resIds],
    );
    for (const a of allocRes.rows) {
      const list = allocByRes.get(a.reservation_id) ?? [];
      list.push({ tableId: a.table_id, label: a.label });
      allocByRes.set(a.reservation_id, list);
    }

    const seatedEventsRes = await client.query<{
      reservation_id: string;
      seated_at: Date;
    }>(
      `SELECT reservation_id, MAX(occurred_at) AS seated_at
       FROM reservation_events
       WHERE restaurant_id = $1
         AND reservation_id = ANY($2::uuid[])
         AND to_state = 'seated'
       GROUP BY reservation_id`,
      [restaurantId, resIds],
    );
    for (const s of seatedEventsRes.rows) {
      seatedAtByRes.set(s.reservation_id, new Date(s.seated_at));
    }

    if (hasDeposits) {
      const depRes = await client.query<{
        reservation_id: string;
        state: string;
        amount_xof: number;
      }>(
        `SELECT reservation_id, state, amount_xof
         FROM reservation_deposits
         WHERE restaurant_id = $1 AND reservation_id = ANY($2::uuid[])`,
        [restaurantId, resIds],
      );
      for (const d of depRes.rows) {
        depositByRes.set(d.reservation_id, {
          state: d.state,
          amountXof: Number(d.amount_xof),
        });
      }
    }

    if (hasMenu) {
      const preRes = await client.query<{
        reservation_id: string;
        item_name_snapshot: string;
        quantity: number;
      }>(
        `SELECT reservation_id, item_name_snapshot, quantity
         FROM reservation_preorders
         WHERE restaurant_id = $1 AND reservation_id = ANY($2::uuid[])
         ORDER BY created_at ASC`,
        [restaurantId, resIds],
      );
      const grouped = new Map<string, Array<{ name: string; qty: number }>>();
      for (const p of preRes.rows) {
        const list = grouped.get(p.reservation_id) ?? [];
        list.push({ name: p.item_name_snapshot, qty: Number(p.quantity) });
        grouped.set(p.reservation_id, list);
      }
      for (const [rId, lines] of grouped.entries()) {
        const count = lines.reduce((acc, l) => acc + l.qty, 0);
        const summary = lines
          .slice(0, 4)
          .map((l) => `${l.qty}× ${l.name}`)
          .join(", ");
        preorderByRes.set(rId, { count, summary });
      }
    }

    if (hasEvents) {
      const evRes = await client.query<{
        reservation_id: string;
        ticket_code: string;
        ticket_state: EventTicketStateDto;
        title_fr: string;
      }>(
        `SELECT eb.reservation_id, eb.ticket_code, eb.ticket_state, e.title_fr
         FROM event_bookings eb
         INNER JOIN restaurant_events e ON e.id = eb.event_id AND e.restaurant_id = eb.restaurant_id
         WHERE eb.restaurant_id = $1 AND eb.reservation_id = ANY($2::uuid[])`,
        [restaurantId, resIds],
      );
      for (const e of evRes.rows) {
        eventByRes.set(e.reservation_id, {
          ticketCode: e.ticket_code,
          title: e.title_fr,
          ticketState: e.ticket_state,
        });
      }
    }
  }

  const reservations: LiveServiceReservationCardDto[] = resQuery.rows.map((r) => {
    const allocs = allocByRes.get(r.id) ?? [];
    const dep = depositByRes.get(r.id);
    const pre = preorderByRes.get(r.id);
    const ev = eventByRes.get(r.id);
    return {
      id: r.id,
      publicReference: r.public_reference,
      version: Number(r.version ?? 1),
      state: r.state,
      source: r.source,
      partySize: Number(r.party_size),
      serviceName: r.service_name,
      startsAt: new Date(r.service_start).toISOString(),
      endsAt: new Date(r.service_end).toISOString(),
      guestName: r.guest_name,
      guestPhone: r.guest_phone,
      crmTags: Array.isArray(r.crm_tags) ? r.crm_tags : [],
      dietaryNotes: r.dietary_notes ?? null,
      notes: r.notes_redacted,
      tableIds: allocs.map((a) => a.tableId),
      tableLabels: allocs.map((a) => a.label),
      depositState: dep?.state ?? null,
      depositAmountXof: dep?.amountXof ?? null,
      preorderItemsCount: pre?.count ?? 0,
      preorderSummary: pre?.summary ?? null,
      eventTicketCode: ev?.ticketCode ?? null,
      eventTitle: ev?.title ?? null,
      eventTicketState: ev?.ticketState ?? null,
    };
  });

  // Indexation par table pour déterminer le statut visuel en direct (seated > checked_in > upcoming > blocked > free)
  const tableStateMap = new Map<
    string,
    {
      status: "seated" | "checked_in" | "upcoming";
      reservationId: string;
      elapsedSeatedMinutes: number | null;
    }
  >();

  for (const res of reservations) {
    if (res.state === "seated") {
      const origRow = resQuery.rows.find((x) => x.id === res.id);
      const seatedSince =
        seatedAtByRes.get(res.id) ?? (origRow ? new Date(origRow.updated_at) : nowUtc);
      const elapsed = Math.max(
        0,
        Math.round((nowUtc.getTime() - seatedSince.getTime()) / 60_000),
      );
      for (const tId of res.tableIds) {
        tableStateMap.set(tId, {
          status: "seated",
          reservationId: res.id,
          elapsedSeatedMinutes: elapsed,
        });
      }
    }
  }
  for (const res of reservations) {
    if (res.state === "checked_in") {
      for (const tId of res.tableIds) {
        if (!tableStateMap.has(tId)) {
          tableStateMap.set(tId, {
            status: "checked_in",
            reservationId: res.id,
            elapsedSeatedMinutes: null,
          });
        }
      }
    }
  }
  // Prochaine réservation future sur chaque table (pour afficher « Libre jusqu'à HH:MM » au 1er service)
  const nextFutureResByTable = new Map<
    string,
    { reservationId: string; startsAt: string; partySize: number }
  >();
  for (const res of reservations) {
    if (res.state === "confirmed" || res.state === "pending") {
      const startMs = new Date(res.startsAt).getTime();
      if (startMs > nowUtc.getTime()) {
        for (const tId of res.tableIds) {
          if (!nextFutureResByTable.has(tId)) {
            nextFutureResByTable.set(tId, {
              reservationId: res.id,
              startsAt: res.startsAt,
              partySize: res.partySize,
            });
          }
        }
      }
    }
  }

  for (const res of reservations) {
    if (res.state === "confirmed" || res.state === "pending") {
      const startMs = new Date(res.startsAt).getTime();
      const endMs = new Date(res.endsAt).getTime();
      // Arrivée imminente (dans les 75 prochaines minutes) ou créneau déjà entamé : table réservée pour l'accueil.
      // Au-delà de 75 min, la table reste « Libre » avec l'indication « Libre jusqu'à HH:MM » pour le 1er service.
      if (endMs >= nowUtc.getTime() && startMs <= nowUtc.getTime() + 75 * 60_000) {
        for (const tId of res.tableIds) {
          if (!tableStateMap.has(tId)) {
            tableStateMap.set(tId, {
              status: "upcoming",
              reservationId: res.id,
              elapsedSeatedMinutes: null,
            });
          }
        }
      }
    }
  }

  // Placement auto-grille pour les tables sans coordonnées 2D (ex: Starter n'ayant pas ouvert l'éditeur 2D)
  const zoneIndexCounter = new Map<string, number>();
  const tables: LiveFloorTableItemDto[] = tablesRes.rows.map((t) => {
    const idx = zoneIndexCounter.get(t.zone_id) ?? 0;
    zoneIndexCounter.set(t.zone_id, idx + 1);

    const hasCoords = t.pos_x !== null && t.pos_y !== null;
    const posX = hasCoords ? Number(t.pos_x) : 70 + (idx % 4) * 210;
    const posY = hasCoords ? Number(t.pos_y) : 65 + Math.floor(idx / 4) * 145;
    const width = t.width !== null ? Number(t.width) : 150;
    const height = t.height !== null ? Number(t.height) : 96;

    const live = tableStateMap.get(t.id);
    const blockReason = manualBlockByTable.get(t.id) ?? null;
    const nextFuture = nextFutureResByTable.get(t.id) ?? null;

    let liveStatus: LiveFloorTableItemDto["liveStatus"] = "free";
    if (live) {
      liveStatus = live.status;
    } else if (blockReason) {
      liveStatus = "blocked";
    }

    const showNextFuture =
      nextFuture && (!live || nextFuture.reservationId !== live.reservationId);

    return {
      id: t.id,
      zoneId: t.zone_id,
      zoneName: t.zone_name,
      label: t.label,
      minCapacity: Number(t.min_capacity),
      maxCapacity: Number(t.max_capacity),
      shape: normalizeTableShape(t.shape),
      posX,
      posY,
      width,
      height,
      liveStatus,
      elapsedSeatedMinutes: live?.elapsedSeatedMinutes ?? null,
      activeReservationId: live?.reservationId ?? null,
      blockReason,
      nextReservationAt: showNextFuture ? nextFuture.startsAt : null,
      nextReservationPartySize: showNextFuture ? nextFuture.partySize : null,
    };
  });

  let waitingListCount = 0;
  if (hasWaitlist) {
    const wlRes = await client.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM waitlist_entries
       WHERE restaurant_id = $1
         AND requested_date = $2::date
         AND state IN ('waiting', 'notified')`,
      [restaurantId, localDate],
    );
    waitingListCount = Number(wlRes.rows[0]?.cnt ?? 0);
  }

  const seatedGuests = reservations
    .filter((r) => r.state === "seated")
    .reduce((acc, r) => acc + r.partySize, 0);
  const seatedTables = tables.filter((t) => t.liveStatus === "seated").length;
  const freeTables = tables.filter((t) => t.liveStatus === "free").length;
  const upcomingArrivals = reservations.filter(
    (r) => r.state === "confirmed" || r.state === "checked_in" || r.state === "pending",
  ).length;
  const vipOrAllergyAlerts = reservations.filter(
    (r) =>
      (r.state === "confirmed" || r.state === "checked_in" || r.state === "seated") &&
      (r.crmTags.includes("vip") ||
        r.crmTags.includes("allergies") ||
        r.crmTags.includes("anniversary") ||
        Boolean(r.dietaryNotes)),
  ).length;

  const rawPausedUntil = rest.online_booking_paused_until
    ? new Date(rest.online_booking_paused_until)
    : null;
  const pauseActive = Boolean(
    rawPausedUntil &&
      Number.isFinite(rawPausedUntil.getTime()) &&
      rawPausedUntil.getTime() > nowUtc.getTime(),
  );

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      slug: rest.slug,
      timezone: rest.timezone,
    },
    localDate,
    nowIso: nowUtc.toISOString(),
    onlineBookingPause: {
      active: pauseActive,
      pausedUntil: pauseActive && rawPausedUntil ? rawPausedUntil.toISOString() : null,
      reason: pauseActive ? (rest.online_booking_pause_reason ?? null) : null,
    },
    kpis: {
      seatedGuests,
      seatedTables,
      freeTables,
      upcomingArrivals,
      vipOrAllergyAlerts,
      waitingListCount,
    },
    zones,
    tables,
    reservations,
    permissions: {
      canSeatAndCheckIn: canSeatAndCheckInLiveService(actor),
      canCreateWalkIn: canCreateWalkInLiveService(actor),
      canManageOnlinePause: canManageOnlinePauseLiveService(actor),
    },
  };
}

export async function createWalkInReservationInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: CreateWalkInBody,
): Promise<{
  reservationId: string;
  publicReference: string;
  tableId: string;
  tableLabel: string;
  guestName: string;
  partySize: number;
}> {
  if (!canCreateWalkInLiveService(actor)) {
    throw new LiveServiceEngineError(
      403,
      "FORBIDDEN",
      "Permission reservation:create ou reservation:seat requise.",
    );
  }

  const nowUtc = new Date();
  const durationMinutes = snapWalkInDuration(body.durationMinutes);
  const endsAtUtc = new Date(nowUtc.getTime() + durationMinutes * 60_000);

  // Sélection de la table libre demandée ou meilleure table libre adaptée au nombre de couverts
  const freeTablesRes = await client.query<{
    id: string;
    label: string;
    min_capacity: number;
    max_capacity: number;
  }>(
    `SELECT t.id, t.label, t.min_capacity, t.max_capacity
     FROM dining_tables t
     INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
     WHERE t.restaurant_id = $1
       AND t.is_active = true
       AND z.is_active = true
       AND ($2::uuid IS NULL OR t.id = $2::uuid)
       AND NOT EXISTS (
         SELECT 1
         FROM reservation_table_allocations a
         WHERE a.restaurant_id = t.restaurant_id
           AND a.table_id = t.id
           AND a.active = true
           AND a.occupancy_period && tstzrange($3::timestamptz, $4::timestamptz, '[)')
       )
       AND NOT EXISTS (
         SELECT 1
         FROM occupancy_blocks b
         WHERE b.restaurant_id = t.restaurant_id
           AND b.table_id = t.id
           AND b.active = true
           AND b.period && tstzrange($3::timestamptz, $4::timestamptz, '[)')
       )
     ORDER BY
       CASE WHEN t.max_capacity >= $5 THEN 0 ELSE 1 END ASC,
       ABS(t.max_capacity - $5) ASC,
       t.label ASC
     LIMIT 1
     FOR UPDATE OF t`,
    [
      restaurantId,
      body.tableId ?? null,
      nowUtc.toISOString(),
      endsAtUtc.toISOString(),
      body.partySize,
    ],
  );

  const chosenTable = freeTablesRes.rows[0];
  if (!chosenTable) {
    throw new LiveServiceEngineError(
      409,
      "OCCUPANCY_CONFLICT",
      body.tableId
        ? "Cette table est déjà occupée ou réservée sur ce créneau."
        : "Aucune table libre n'est disponible immédiatement pour installer ce client de passage.",
    );
  }

  const normalizedPhone = body.guestPhone
    ? normalizeCustomerPhone(body.guestPhone)
    : null;
  const cleanGuestName =
    body.guestName?.trim() || `Passage ${chosenTable.label}`;

  let customerId: string | null = null;
  if (normalizedPhone) {
    const cRes = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND phone_e164 = $2 LIMIT 1`,
      [restaurantId, normalizedPhone],
    );
    customerId = cRes.rows[0]?.id ?? null;
  }
  if (!customerId) {
    const cIns = await client.query<{ id: string }>(
      `INSERT INTO customers (restaurant_id, name, phone_e164)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [restaurantId, cleanGuestName.slice(0, 120), normalizedPhone],
    );
    customerId = cIns.rows[0]!.id;
  }

  const publicReference = generateWalkInReference();
  const resIns = await client.query<{ id: string }>(
    `INSERT INTO reservations (
       restaurant_id, public_reference, customer_id, party_size,
       service_name, service_start, service_end, duration_minutes,
       state, confirmation_mode, expires_at, source, notes_redacted
     )
     VALUES ($1, $2, $3, $4, 'Passage / Walk-in', $5, $6, $7, 'seated', 'auto', NULL, 'staff', $8)
     RETURNING id`,
    [
      restaurantId,
      publicReference,
      customerId,
      body.partySize,
      nowUtc.toISOString(),
      endsAtUtc.toISOString(),
      durationMinutes,
      body.notes?.trim().slice(0, 300) || null,
    ],
  );
  const reservationId = resIns.rows[0]!.id;

  try {
    await client.query(
      `INSERT INTO reservation_table_allocations (
         restaurant_id, reservation_id, table_id, occupancy_period, active
       )
       VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), true)`,
      [
        restaurantId,
        reservationId,
        chosenTable.id,
        nowUtc.toISOString(),
        endsAtUtc.toISOString(),
      ],
    );
  } catch (err) {
    if ((err as { code?: string })?.code === "23P01") {
      throw new LiveServiceEngineError(
        409,
        "OCCUPANCY_CONFLICT",
        `La table ${chosenTable.label} vient d'être occupée à l'instant.`,
      );
    }
    throw err;
  }

  await client.query(
    `INSERT INTO reservation_events (
       restaurant_id, reservation_id, actor_user_id, actor_kind,
       from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'staff', NULL, 'seated', 'walk_in_seated', $4::jsonb)`,
    [
      restaurantId,
      reservationId,
      actor.userId,
      JSON.stringify({ tableLabel: chosenTable.label, partySize: body.partySize }),
    ],
  );

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reservation",
    action: "walk_in_seated",
    objectKind: "reservation",
    objectId: reservationId,
    diff: {
      publicReference,
      tableLabel: chosenTable.label,
      partySize: body.partySize,
    },
  });

  return {
    reservationId,
    publicReference,
    tableId: chosenTable.id,
    tableLabel: chosenTable.label,
    guestName: cleanGuestName,
    partySize: body.partySize,
  };
}

export async function quickCheckInByCodeInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: QuickCheckInCodeBody,
): Promise<{
  kind: "event_ticket" | "day_pass" | "reservation";
  code: string;
  guestName: string;
  partySize: number;
  resultingState: string;
  message: string;
}> {
  if (!canSeatAndCheckInLiveService(actor)) {
    throw new LiveServiceEngineError(
      403,
      "FORBIDDEN",
      "Permission reservation:checkin requise.",
    );
  }

  const cleanCode = body.code.trim().toUpperCase();

  if (cleanCode.startsWith("PASS-")) {
    try {
      const checked = await checkInDayPassByCodeInTx(
        client,
        restaurantId,
        actor,
        cleanCode,
      );
      return {
        kind: "day_pass",
        code: checked.passCode,
        guestName: checked.guestName,
        partySize: checked.guestsCount,
        resultingState: "checked_in",
        message: checked.alreadyCheckedIn
          ? `Attention : le Day-Pass ${checked.passCode} (${checked.guestName}) avait déjà été validé.`
          : `Day-Pass validé ✓ — ${checked.guestName} (${checked.guestsCount} pers.) · ${checked.offerTitle}.`,
      };
    } catch (err) {
      if (err instanceof DayPassEngineError) {
        throw new LiveServiceEngineError(err.status, err.code, err.message);
      }
      throw err;
    }
  }

  if (cleanCode.startsWith("EVT-")) {
    try {
      const checked = await checkInEventTicketByCodeInTx(
        client,
        restaurantId,
        actor,
        cleanCode,
      );
      return {
        kind: "event_ticket",
        code: checked.ticketCode,
        guestName: checked.guestName,
        partySize: checked.seatsCount,
        resultingState: "checked_in",
        message: checked.alreadyCheckedIn
          ? `Attention : le billet ${checked.ticketCode} (${checked.guestName}) avait déjà été validé.`
          : `Billet validé ✓ — ${checked.guestName} (${checked.seatsCount} place(s)) · ${checked.eventTitle}.`,
      };
    } catch (err) {
      if (err instanceof EventsEngineError) {
        throw new LiveServiceEngineError(err.status, err.code, err.message);
      }
      throw err;
    }
  }

  const resLookup = await client.query<{
    id: string;
    public_reference: string;
    state: string;
    party_size: number;
    guest_name: string;
  }>(
    `SELECT r.id, r.public_reference, r.state, r.party_size, c.name AS guest_name
     FROM reservations r
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE r.restaurant_id = $1 AND r.public_reference = $2
     LIMIT 1`,
    [restaurantId, cleanCode],
  );
  const row = resLookup.rows[0];
  if (!row) {
    throw new LiveServiceEngineError(
      404,
      "NOT_FOUND",
      `Aucune réservation ni billet trouvé pour le code ${cleanCode}.`,
    );
  }

  const nowUtc = new Date();
  let resultingState = row.state;

  try {
    if (row.state === "pending") {
      await transitionReservationInTransaction(client, {
        restaurantId,
        reservationId: row.id,
        targetState: "confirmed",
        actorUserId: actor.userId,
        actorKind: "staff",
        nowUtc,
      });
      resultingState = "confirmed";
    }

    if (resultingState === "confirmed") {
      await transitionReservationInTransaction(client, {
        restaurantId,
        reservationId: row.id,
        targetState: "checked_in",
        actorUserId: actor.userId,
        actorKind: "staff",
        nowUtc,
      });
      resultingState = "checked_in";
    }

    if (body.seatImmediately && resultingState === "checked_in") {
      const hasTableRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt
         FROM reservation_table_allocations
         WHERE restaurant_id = $1 AND reservation_id = $2 AND active = true`,
        [restaurantId, row.id],
      );
      if (Number(hasTableRes.rows[0]?.cnt ?? 0) > 0) {
        await transitionReservationInTransaction(client, {
          restaurantId,
          reservationId: row.id,
          targetState: "seated",
          actorUserId: actor.userId,
          actorKind: "staff",
          nowUtc,
        });
        resultingState = "seated";
      }
    }
  } catch (err) {
    if (err instanceof ReservationEngineError) {
      throw new LiveServiceEngineError(err.status, "BUSINESS_RULE", err.message);
    }
    throw err;
  }

  return {
    kind: "reservation",
    code: row.public_reference,
    guestName: row.guest_name,
    partySize: Number(row.party_size),
    resultingState,
    message:
      resultingState === "seated"
        ? `Client installé ✓ — ${row.guest_name} (${row.party_size} pers.).`
        : `Arrivée enregistrée ✓ — ${row.guest_name} (${row.party_size} pers.).`,
  };
}

export async function setOnlineBookingPauseInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: SetOnlineBookingPauseBody,
  options?: { nowUtc?: Date | undefined },
): Promise<OnlineBookingPauseStatusDto> {
  if (!canManageOnlinePauseLiveService(actor)) {
    throw new LiveServiceEngineError(
      403,
      "FORBIDDEN",
      "Droits insuffisants pour gérer la pause des réservations en ligne.",
    );
  }

  const hasOnlinePause = await hasOnlinePauseColumnsInTx(client);
  if (!hasOnlinePause) {
    throw new LiveServiceEngineError(
      503,
      "PROVIDER_UNAVAILABLE",
      "La migration 0025 (pause réservations en ligne) n'est pas encore appliquée.",
    );
  }

  const restRes = await client.query<{ id: string; timezone: string }>(
    `SELECT id, timezone FROM restaurants WHERE id = $1 FOR UPDATE`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new LiveServiceEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const nowUtc = options?.nowUtc ?? new Date();
  let pausedUntilUtc: Date | null = null;
  let reason: string | null = body.reason?.trim() || null;

  if (body.mode === "pause_30m") {
    pausedUntilUtc = new Date(nowUtc.getTime() + 30 * 60_000);
    if (!reason) reason = "Coup de feu (30 min)";
  } else if (body.mode === "pause_60m") {
    pausedUntilUtc = new Date(nowUtc.getTime() + 60 * 60_000);
    if (!reason) reason = "Coup de feu (1 h)";
  } else if (body.mode === "pause_end_of_day") {
    const localDate = utcToLocalDateString(nowUtc, rest.timezone);
    const nextLocalDate = addDaysToLocalDate(localDate, 1);
    // Couvre toute la fin de journée y compris les services passant minuit (jusqu'à 04:00 J+1)
    pausedUntilUtc = localDateTimeToUtc(nextLocalDate, "04:00", rest.timezone);
    if (!reason) reason = "Fermeture fin de service en ligne";
  } else {
    pausedUntilUtc = null;
    reason = null;
  }

  await client.query(
    `UPDATE restaurants
     SET online_booking_paused_until = $2,
         online_booking_pause_reason = $3,
         updated_at = now()
     WHERE id = $1`,
    [restaurantId, pausedUntilUtc ? pausedUntilUtc.toISOString() : null, reason],
  );

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reservation",
    action: "online_booking_pause_updated",
    objectKind: "restaurant",
    objectId: restaurantId,
    diff: {
      mode: body.mode,
      pausedUntil: pausedUntilUtc ? pausedUntilUtc.toISOString() : null,
      reason,
    },
  });

  return {
    active: pausedUntilUtc !== null,
    pausedUntil: pausedUntilUtc ? pausedUntilUtc.toISOString() : null,
    reason,
  };
}
