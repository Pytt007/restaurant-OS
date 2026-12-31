import "server-only";
import type { PoolClient } from "@ros/db";
import type {
  ActiveOccupancyInterval,
  AllowedDurationMinutes,
  DiningTableSpec,
  ScheduleExceptionRule,
  ServiceScheduleRule,
  TableCombinationSpec,
} from "@ros/domain";

export interface RestaurantAvailabilitySnapshot {
  restaurant: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
    onlineBookingPausedUntil: string | null;
    onlineBookingPauseReason: string | null;
  };
  schedules: ServiceScheduleRule[];
  exceptions: ScheduleExceptionRule[];
  tables: DiningTableSpec[];
  combinations: TableCombinationSpec[];
  activeBlocks: ActiveOccupancyInterval[];
}

export async function hasOnlinePauseColumnsInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_attribute
       WHERE attrelid = to_regclass('public.restaurants')
         AND attname = 'online_booking_paused_until'
         AND NOT attisdropped
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

function formatPgTime(raw: string): string {
  // PostgreSQL time est renvoyé en HH:MM:SS -> normalise en HH:MM
  return raw.slice(0, 5);
}

function formatPgDate(raw: Date | string): string {
  if (typeof raw === "string") return raw.slice(0, 10);
  const y = String(raw.getUTCFullYear()).padStart(4, "0");
  const m = String(raw.getUTCMonth() + 1).padStart(2, "0");
  const d = String(raw.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Charge l'ensemble cohérent (dans une transaction tenant RLS) des horaires, exceptions,
 * tables actives, combinaisons explicites et blocs d'occupation actifs pour le moteur de disponibilité.
 */
export async function loadRestaurantAvailabilitySnapshot(
  client: PoolClient,
  restaurantId: string,
  localDate: string,
  options?: { excludeReservationId?: string | undefined },
): Promise<RestaurantAvailabilitySnapshot | null> {
  const hasOnlinePause = await hasOnlinePauseColumnsInTx(client);
  const restRes = await client.query<{
    id: string;
    name: string;
    slug: string;
    timezone: string;
    current_plan_code: "starter" | "pro" | "premium";
    online_booking_paused_until?: Date | string | null;
    online_booking_pause_reason?: string | null;
  }>(
    hasOnlinePause
      ? `SELECT id, name, slug, timezone, current_plan_code,
                online_booking_paused_until, online_booking_pause_reason
         FROM restaurants
         WHERE id = $1
         LIMIT 1`
      : `SELECT id, name, slug, timezone, current_plan_code
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) return null;

  // Requêtes séquentielles sur le même PoolClient (compatibilité stricte pg@9.0, zéro DeprecationWarning)
  const schedRes = await client.query<{
    id: string;
    weekday: number;
    service_name: string;
    local_start: string;
    local_end: string;
    duration_minutes: AllowedDurationMinutes;
    slot_step_minutes: number;
    is_active: boolean;
  }>(
    `SELECT id, weekday, service_name, local_start::text, local_end::text,
            duration_minutes, slot_step_minutes, is_active
     FROM service_schedules
     WHERE restaurant_id = $1 AND is_active = true
     ORDER BY weekday ASC, local_start ASC`,
    [restaurantId],
  );

  const excRes = await client.query<{
    id: string;
    local_date: Date | string;
    service_id: string | null;
    closed: boolean;
    override_start: string | null;
    override_end: string | null;
    reason: string | null;
  }>(
    `SELECT id, local_date::text AS local_date, service_id, closed,
            override_start::text, override_end::text, reason
     FROM schedule_exceptions
     WHERE restaurant_id = $1
       AND local_date BETWEEN ($2::date - interval '1 day')::date AND ($2::date + interval '1 day')::date`,
    [restaurantId, localDate],
  );

  const tablesRes = await client.query<{
    id: string;
    zone_id: string;
    label: string;
    min_capacity: number;
    max_capacity: number;
    is_active: boolean;
    zone_is_active: boolean;
  }>(
    `SELECT t.id, t.zone_id, t.label, t.min_capacity, t.max_capacity,
            t.is_active, z.is_active AS zone_is_active
     FROM dining_tables t
     INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
     WHERE t.restaurant_id = $1
     ORDER BY z.sort_order ASC, t.label ASC`,
    [restaurantId],
  );

  const combosRes = await client.query<{
    id: string;
    name: string;
    min_capacity: number;
    total_capacity: number;
    is_active: boolean;
  }>(
    `SELECT id, name, min_capacity, total_capacity, is_active
     FROM table_combinations
     WHERE restaurant_id = $1 AND is_active = true
     ORDER BY name ASC`,
    [restaurantId],
  );

  const membersRes = await client.query<{ combination_id: string; table_id: string }>(
    `SELECT combination_id, table_id
     FROM table_combination_members
     WHERE restaurant_id = $1`,
    [restaurantId],
  );

  // Fenêtre large [-24h, +48h] autour de la date locale pour couvrir tous les fuseaux IANA + passages à minuit
  // Agrège les blocs manuels actifs ET les allocations de réservations actives (non expirées)
  const excludeResId = options?.excludeReservationId ?? null;
  const blocksRes = await client.query<{ table_id: string; starts_at: Date; ends_at: Date }>(
    `SELECT table_id, lower(period) AS starts_at, upper(period) AS ends_at
     FROM occupancy_blocks
     WHERE restaurant_id = $1
       AND active = true
       AND period && tstzrange(
         ($2::date - interval '1 day')::timestamptz,
         ($2::date + interval '2 days')::timestamptz,
         '[)'
       )
     UNION ALL
     SELECT a.table_id, lower(a.occupancy_period) AS starts_at, upper(a.occupancy_period) AS ends_at
     FROM reservation_table_allocations a
     INNER JOIN reservations r
       ON r.id = a.reservation_id AND r.restaurant_id = a.restaurant_id
     WHERE a.restaurant_id = $1
       AND a.active = true
       AND ($3::uuid IS NULL OR a.reservation_id <> $3::uuid)
       AND NOT (r.state = 'pending' AND r.expires_at IS NOT NULL AND r.expires_at <= now())
       AND a.occupancy_period && tstzrange(
         ($2::date - interval '1 day')::timestamptz,
         ($2::date + interval '2 days')::timestamptz,
         '[)'
       )`,
    [restaurantId, localDate, excludeResId],
  );

  const membersByCombo = new Map<string, string[]>();
  for (const row of membersRes.rows) {
    const arr = membersByCombo.get(row.combination_id) ?? [];
    arr.push(row.table_id);
    membersByCombo.set(row.combination_id, arr);
  }

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      slug: rest.slug,
      timezone: rest.timezone,
      planCode: rest.current_plan_code,
      onlineBookingPausedUntil: rest.online_booking_paused_until
        ? new Date(rest.online_booking_paused_until).toISOString()
        : null,
      onlineBookingPauseReason: rest.online_booking_pause_reason ?? null,
    },
    schedules: schedRes.rows.map((r) => ({
      id: r.id,
      weekday: Number(r.weekday),
      serviceName: r.service_name,
      localStart: formatPgTime(r.local_start),
      localEnd: formatPgTime(r.local_end),
      durationMinutes: r.duration_minutes,
      slotStepMinutes: Number(r.slot_step_minutes),
      isActive: r.is_active,
    })),
    exceptions: excRes.rows.map((r) => ({
      id: r.id,
      localDate: formatPgDate(r.local_date),
      serviceId: r.service_id,
      closed: r.closed,
      overrideStart: r.override_start ? formatPgTime(r.override_start) : null,
      overrideEnd: r.override_end ? formatPgTime(r.override_end) : null,
      reason: r.reason,
    })),
    tables: tablesRes.rows.map((r) => ({
      id: r.id,
      zoneId: r.zone_id,
      label: r.label,
      minCapacity: Number(r.min_capacity),
      maxCapacity: Number(r.max_capacity),
      isActive: r.is_active,
      zoneIsActive: r.zone_is_active,
    })),
    combinations: combosRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      minCapacity: Number(r.min_capacity),
      totalCapacity: Number(r.total_capacity),
      isActive: r.is_active,
      memberTableIds: membersByCombo.get(r.id) ?? [],
    })),
    activeBlocks: blocksRes.rows.map((r) => ({
      tableId: r.table_id,
      startsAtUtc: new Date(r.starts_at),
      endsAtUtc: new Date(r.ends_at),
    })),
  };
}
