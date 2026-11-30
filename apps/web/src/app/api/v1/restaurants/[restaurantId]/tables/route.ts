import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { cleanupExpiredPendingReservationsInTx } from "@/lib/reservation-engine";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import { createTableBodySchema, tablesOccupancyQuerySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import {
  PLAN_ENTITLEMENTS_V42,
  addDaysToLocalDate,
  canUseFloorPlan2D,
  computeFloorPlanTableStatuses,
  localDateTimeToUtc,
  normalizeEntityName,
  resolveEffectiveServiceWindows,
  resolveOperationalDateWindow,
  utcToLocalDateString,
  utcToLocalTimeString,
  type AllowedDurationMinutes,
  type DiningTableSpec,
  type OperationalBlockRecord,
  type OperationalReservationRecord,
  type PlanCode,
  type ReservationState,
  type ScheduleExceptionRule,
  type ServiceScheduleRule,
} from "@ros/domain";
import { z } from "zod";

const uuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

function formatPgTime(raw: string): string {
  return raw.slice(0, 5);
}

function formatPgDate(raw: Date | string): string {
  if (typeof raw === "string") return raw.slice(0, 10);
  const y = String(raw.getUTCFullYear()).padStart(4, "0");
  const m = String(raw.getUTCMonth() + 1).padStart(2, "0");
  const d = String(raw.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function hasFloorPlan2DCoords(input: {
  shape?: string | undefined;
  posX?: number | null | undefined;
  posY?: number | null | undefined;
  width?: number | null | undefined;
  height?: number | null | undefined;
  rotation?: number | null | undefined;
  isLocked?: boolean | undefined;
}): boolean {
  return (
    input.shape !== undefined ||
    (input.posX !== undefined && input.posX !== null) ||
    (input.posY !== undefined && input.posY !== null) ||
    (input.width !== undefined && input.width !== null) ||
    (input.height !== undefined && input.height !== null) ||
    (input.rotation !== undefined && input.rotation !== null) ||
    input.isLocked !== undefined
  );
}

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
    }

    const url = new URL(request.url);
    const parsedQuery = tablesOccupancyQuerySchema.safeParse({
      includeOccupancy: url.searchParams.get("includeOccupancy") || undefined,
      date: url.searchParams.get("date") || undefined,
      serviceId: url.searchParams.get("serviceId") || undefined,
      time: url.searchParams.get("time") || undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
    }

    const wantOccupancy =
      parsedQuery.data.includeOccupancy === "true" ||
      parsedQuery.data.includeOccupancy === "1" ||
      Boolean(parsedQuery.data.date);

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "table:read")) {
            return { kind: "forbidden" as const };
          }

          const nowUtc = new Date();
          if (wantOccupancy) {
            await cleanupExpiredPendingReservationsInTx(client, restaurantId, nowUtc);
          }

          const restRes = await client.query<{
            id: string;
            name: string;
            timezone: string;
            current_plan_code: PlanCode;
          }>(
            `SELECT id, name, timezone, current_plan_code FROM restaurants WHERE id = $1`,
            [restaurantId],
          );
          const zonesRes = await client.query<{
            id: string;
            name: string;
            is_active: boolean;
            sort_order: number;
            layout_version: number;
            plan_width: number;
            plan_height: number;
          }>(
            `SELECT id, name, is_active, sort_order, layout_version, plan_width, plan_height
             FROM zones
             WHERE restaurant_id = $1
             ORDER BY sort_order ASC, name ASC`,
            [restaurantId],
          );
          const tablesRes = await client.query<{
            id: string;
            zone_id: string;
            zone_name: string;
            zone_is_active: boolean;
            label: string;
            min_capacity: number;
            max_capacity: number;
            is_active: boolean;
            shape: "square" | "rectangle" | "round";
            is_locked: boolean;
            pos_x: string | null;
            pos_y: string | null;
            width: string | null;
            height: string | null;
            rotation: string | null;
          }>(
            `SELECT t.id, t.zone_id, z.name AS zone_name, z.is_active AS zone_is_active,
                    t.label, t.min_capacity, t.max_capacity, t.is_active,
                    t.shape, t.is_locked,
                    t.pos_x::text, t.pos_y::text, t.width::text, t.height::text, t.rotation::text
             FROM dining_tables t
             INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
             WHERE t.restaurant_id = $1
             ORDER BY z.sort_order ASC, t.label ASC`,
            [restaurantId],
          );
          const floorElementsRes = await client.query<{
            id: string;
            zone_id: string;
            kind: "wall" | "partition" | "door" | "window" | "counter" | "bench" | "plant" | "lighting";
            label: string;
            pos_x: string;
            pos_y: string;
            width: string;
            height: string;
            rotation: string;
            is_locked: boolean;
            z_index: number;
          }>(
            `SELECT id, zone_id, kind, label,
                    pos_x::text, pos_y::text, width::text, height::text, rotation::text,
                    is_locked, z_index
             FROM zone_floor_elements
             WHERE restaurant_id = $1
             ORDER BY z_index ASC, created_at ASC`,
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
             WHERE restaurant_id = $1
             ORDER BY name ASC`,
            [restaurantId],
          );
          const comboMembersRes = await client.query<{
            combination_id: string;
            table_id: string;
            table_label: string;
          }>(
            `SELECT m.combination_id, m.table_id, t.label AS table_label
             FROM table_combination_members m
             INNER JOIN dining_tables t ON t.id = m.table_id AND t.restaurant_id = m.restaurant_id
             WHERE m.restaurant_id = $1
             ORDER BY t.label ASC`,
            [restaurantId],
          );
          const blocksRes = await client.query<{
            id: string;
            table_id: string;
            table_label: string;
            starts_at: Date;
            ends_at: Date;
            reason: string;
            block_kind: string;
            active: boolean;
          }>(
            `SELECT b.id, b.table_id, t.label AS table_label,
                    lower(b.period) AS starts_at, upper(b.period) AS ends_at,
                    b.reason, b.block_kind, b.active
             FROM occupancy_blocks b
             INNER JOIN dining_tables t ON t.id = b.table_id AND t.restaurant_id = b.restaurant_id
             WHERE b.restaurant_id = $1 AND b.active = true
             ORDER BY lower(b.period) ASC`,
            [restaurantId],
          );

          const rest = restRes.rows[0];
          if (!rest) return { kind: "not_found" as const };
          const ent = PLAN_ENTITLEMENTS_V42[rest.current_plan_code];

          const membersByCombo = new Map<string, Array<{ tableId: string; label: string }>>();
          for (const row of comboMembersRes.rows) {
            const list = membersByCombo.get(row.combination_id) ?? [];
            list.push({ tableId: row.table_id, label: row.table_label });
            membersByCombo.set(row.combination_id, list);
          }

          const canReadReservations = actorHasPermission(actor, "reservation:read");
          const canReassign = actorHasPermission(actor, "reservation:reassign");
          const canSeat = actorHasPermission(actor, "reservation:seat");

          let occupancyPayload:
            | {
                date: string;
                timeZone: string;
                serviceId: string | null;
                serviceName: string | null;
                time: string | null;
                windowStartUtc: string;
                windowEndUtc: string;
                crossesMidnight: boolean;
                services: Array<{
                  id: string;
                  serviceName: string;
                  localStart: string;
                  localEnd: string;
                  crossesMidnight: boolean;
                }>;
                tableStatuses: Record<
                  string,
                  {
                    status: "inactive" | "blocked" | "occupied" | "pending" | "free";
                    overlappingReservationCount: number;
                    block: {
                      id: string;
                      startsAt: string;
                      endsAt: string;
                      reason: string;
                    } | null;
                    reservation: {
                      id: string;
                      publicReference: string;
                      customerName: string;
                      partySize: number;
                      startsAt: string;
                      endsAt: string;
                      localStartTime: string;
                      localEndTime: string;
                      state: ReservationState;
                      version: number;
                      tableIds: string[];
                      tableLabels: string[];
                      expiresAt: string | null;
                    } | null;
                  }
                >;
                activeReservations: Array<{
                  id: string;
                  publicReference: string;
                  customerName: string;
                  partySize: number;
                  startsAt: string;
                  endsAt: string;
                  localStartTime: string;
                  localEndTime: string;
                  state: ReservationState;
                  version: number;
                  tableIds: string[];
                  tableLabels: string[];
                  expiresAt: string | null;
                }>;
              }
            | undefined;

          if (wantOccupancy) {
            const targetDate =
              parsedQuery.data.date ?? utcToLocalDateString(nowUtc, rest.timezone);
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
              [restaurantId, targetDate],
            );

            const schedules: ServiceScheduleRule[] = schedRes.rows.map((r) => ({
              id: r.id,
              weekday: Number(r.weekday),
              serviceName: r.service_name,
              localStart: formatPgTime(r.local_start),
              localEnd: formatPgTime(r.local_end),
              durationMinutes: r.duration_minutes,
              slotStepMinutes: Number(r.slot_step_minutes),
              isActive: r.is_active,
            }));
            const exceptions: ScheduleExceptionRule[] = excRes.rows.map((r) => ({
              id: r.id,
              localDate: formatPgDate(r.local_date),
              serviceId: r.service_id,
              closed: r.closed,
              overrideStart: r.override_start ? formatPgTime(r.override_start) : null,
              overrideEnd: r.override_end ? formatPgTime(r.override_end) : null,
              reason: r.reason,
            }));

            const dayWindows = resolveEffectiveServiceWindows(
              targetDate,
              rest.timezone,
              schedules,
              exceptions,
            );
            const selectedServiceWin = parsedQuery.data.serviceId
              ? dayWindows.find((w) => w.serviceId === parsedQuery.data.serviceId) ?? null
              : null;

            const opWin = resolveOperationalDateWindow({
              localDate: targetDate,
              range: "day",
              timeZone: rest.timezone,
              schedules,
              exceptions,
              serviceId: parsedQuery.data.serviceId ?? null,
            });

            let windowStartUtc = selectedServiceWin
              ? selectedServiceWin.windowStartUtc
              : opWin.queryStartUtc;
            let windowEndUtc = selectedServiceWin
              ? selectedServiceWin.windowEndUtc
              : opWin.queryEndUtc;

            // Si un horaire local spécifique HH:MM est demandé (ex. 19:30), vérifie l'occupation exacte [t, t + 15min)
            if (parsedQuery.data.time) {
              let probeStart = localDateTimeToUtc(targetDate, parsedQuery.data.time, rest.timezone);
              // Si service nocturne et heure demandée avant l'ouverture du service (ex. 00:30 pour 20:00->02:00) -> J+1
              if (
                selectedServiceWin?.crossesMidnight &&
                probeStart.getTime() < selectedServiceWin.windowStartUtc.getTime()
              ) {
                probeStart = localDateTimeToUtc(
                  addDaysToLocalDate(targetDate, 1),
                  parsedQuery.data.time,
                  rest.timezone,
                );
              }
              windowStartUtc = probeStart;
              windowEndUtc = new Date(probeStart.getTime() + 15 * 60 * 1000);
            }

            const resRows = await client.query<{
              id: string;
              public_reference: string;
              customer_name: string;
              party_size: number;
              service_id: string | null;
              service_name: string;
              service_start: Date;
              service_end: Date;
              state: ReservationState;
              expires_at: Date | null;
              version: number;
            }>(
              `SELECT r.id, r.public_reference, c.name AS customer_name, r.party_size,
                      r.service_id, r.service_name, r.service_start, r.service_end,
                      r.state, r.expires_at, r.version
               FROM reservations r
               INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
               WHERE r.restaurant_id = $1
                 AND r.state IN ('pending', 'confirmed', 'checked_in', 'seated')
                 AND r.service_start < $3::timestamptz
                 AND r.service_end > $2::timestamptz
               ORDER BY r.service_start ASC`,
              [restaurantId, windowStartUtc.toISOString(), windowEndUtc.toISOString()],
            );

            const resIds = resRows.rows.map((r) => r.id);
            const allocByRes = new Map<string, Array<{ tableId: string; label: string }>>();
            if (resIds.length > 0) {
              const allocRes = await client.query<{
                reservation_id: string;
                table_id: string;
                label: string;
              }>(
                `SELECT a.reservation_id, a.table_id, t.label
                 FROM reservation_table_allocations a
                 INNER JOIN dining_tables t ON t.id = a.table_id AND t.restaurant_id = a.restaurant_id
                 WHERE a.restaurant_id = $1 AND a.reservation_id = ANY($2::uuid[]) AND a.active = true
                 ORDER BY t.label ASC`,
                [restaurantId, resIds],
              );
              for (const row of allocRes.rows) {
                const arr = allocByRes.get(row.reservation_id) ?? [];
                arr.push({ tableId: row.table_id, label: row.label });
                allocByRes.set(row.reservation_id, arr);
              }
            }

            const opReservations: OperationalReservationRecord[] = resRows.rows.map((r) => {
              const allocs = allocByRes.get(r.id) ?? [];
              return {
                id: r.id,
                publicReference: r.public_reference,
                customerName: r.customer_name,
                partySize: Number(r.party_size),
                serviceId: r.service_id,
                serviceName: r.service_name,
                startsAtUtc: new Date(r.service_start),
                endsAtUtc: new Date(r.service_end),
                state: r.state,
                expiresAtUtc: r.expires_at ? new Date(r.expires_at) : null,
                version: Number(r.version),
                tableIds: allocs.map((a) => a.tableId),
                tableLabels: allocs.map((a) => a.label),
              };
            });

            const domainTables: DiningTableSpec[] = tablesRes.rows.map((t) => ({
              id: t.id,
              zoneId: t.zone_id,
              label: t.label,
              minCapacity: Number(t.min_capacity),
              maxCapacity: Number(t.max_capacity),
              isActive: t.is_active,
              zoneIsActive: t.zone_is_active,
            }));

            const domainBlocks: OperationalBlockRecord[] = blocksRes.rows.map((b) => ({
              id: b.id,
              tableId: b.table_id,
              startsAtUtc: new Date(b.starts_at),
              endsAtUtc: new Date(b.ends_at),
              reason: b.reason,
              blockKind: b.block_kind,
            }));

            const computedStatuses = computeFloorPlanTableStatuses({
              tables: domainTables,
              reservations: opReservations,
              occupancyBlocks: domainBlocks,
              windowStartUtc,
              windowEndUtc,
            });

            const resMap = new Map(opReservations.map((r) => [r.id, r]));
            const blockMap = new Map(domainBlocks.map((b) => [b.id, b]));
            const tableStatuses: NonNullable<typeof occupancyPayload>["tableStatuses"] = {};

            for (const st of computedStatuses) {
              const blk = st.blockId ? blockMap.get(st.blockId) ?? null : null;
              const resObj =
                canReadReservations && st.reservationId
                  ? resMap.get(st.reservationId) ?? null
                  : null;
              tableStatuses[st.tableId] = {
                status: st.status,
                overlappingReservationCount: st.overlappingReservationCount,
                block: blk
                  ? {
                      id: blk.id,
                      startsAt: blk.startsAtUtc.toISOString(),
                      endsAt: blk.endsAtUtc.toISOString(),
                      reason: blk.reason,
                    }
                  : null,
                reservation: resObj
                  ? {
                      id: resObj.id,
                      publicReference: resObj.publicReference,
                      customerName: resObj.customerName,
                      partySize: resObj.partySize,
                      startsAt: resObj.startsAtUtc.toISOString(),
                      endsAt: resObj.endsAtUtc.toISOString(),
                      localStartTime: utcToLocalTimeString(resObj.startsAtUtc, rest.timezone),
                      localEndTime: utcToLocalTimeString(resObj.endsAtUtc, rest.timezone),
                      state: resObj.state,
                      version: resObj.version,
                      tableIds: resObj.tableIds,
                      tableLabels: resObj.tableLabels,
                      expiresAt: resObj.expiresAtUtc ? resObj.expiresAtUtc.toISOString() : null,
                    }
                  : null,
              };
            }

            occupancyPayload = {
              date: targetDate,
              timeZone: rest.timezone,
              serviceId: selectedServiceWin?.serviceId ?? null,
              serviceName: selectedServiceWin?.serviceName ?? null,
              time: parsedQuery.data.time ?? null,
              windowStartUtc: windowStartUtc.toISOString(),
              windowEndUtc: windowEndUtc.toISOString(),
              crossesMidnight: selectedServiceWin?.crossesMidnight ?? opWin.crossesMidnight,
              services: dayWindows.map((w) => ({
                id: w.serviceId,
                serviceName: w.serviceName,
                localStart: utcToLocalTimeString(w.windowStartUtc, rest.timezone),
                localEnd: utcToLocalTimeString(w.windowEndUtc, rest.timezone),
                crossesMidnight: w.crossesMidnight,
              })),
              tableStatuses,
              activeReservations: canReadReservations
                ? opReservations.map((r) => ({
                    id: r.id,
                    publicReference: r.publicReference,
                    customerName: r.customerName,
                    partySize: r.partySize,
                    startsAt: r.startsAtUtc.toISOString(),
                    endsAt: r.endsAtUtc.toISOString(),
                    localStartTime: utcToLocalTimeString(r.startsAtUtc, rest.timezone),
                    localEndTime: utcToLocalTimeString(r.endsAtUtc, rest.timezone),
                    state: r.state,
                    version: r.version,
                    tableIds: r.tableIds,
                    tableLabels: r.tableLabels,
                    expiresAt: r.expiresAtUtc ? r.expiresAtUtc.toISOString() : null,
                  }))
                : [],
            };
          }

          return {
            kind: "ok" as const,
            data: {
              restaurant: {
                id: rest.id,
                name: rest.name,
                timezone: rest.timezone,
                planCode: rest.current_plan_code,
              },
              entitlements: {
                maxActiveZones: ent.maxActiveZones,
                floorPlan2D: ent.floorPlan2D,
              },
              permissions: {
                canWriteTables: actorHasPermission(actor, "table:write"),
                canWriteZones: actorHasPermission(actor, "zone:write"),
                canReadReservations,
                canReassign,
                canSeat,
                actorPermissions: Array.from(actor.permissions),
              },
              zones: zonesRes.rows.map((zRow) => ({
                id: zRow.id,
                name: zRow.name,
                isActive: zRow.is_active,
                sortOrder: Number(zRow.sort_order),
                layoutVersion: Number(zRow.layout_version ?? 1),
                planWidth: Number(zRow.plan_width ?? 1000),
                planHeight: Number(zRow.plan_height ?? 620),
              })),
              tables: tablesRes.rows.map((tRow) => ({
                id: tRow.id,
                zoneId: tRow.zone_id,
                zoneName: tRow.zone_name,
                zoneIsActive: tRow.zone_is_active,
                label: tRow.label,
                minCapacity: Number(tRow.min_capacity),
                maxCapacity: Number(tRow.max_capacity),
                isActive: tRow.is_active,
                // Plan 2D exposé uniquement sur Pro/Premium (Starter = gestion en liste)
                layout2d: ent.floorPlan2D
                  ? {
                      shape: tRow.shape ?? "rectangle",
                      posX: tRow.pos_x !== null ? Number(tRow.pos_x) : null,
                      posY: tRow.pos_y !== null ? Number(tRow.pos_y) : null,
                      width: tRow.width !== null ? Number(tRow.width) : null,
                      height: tRow.height !== null ? Number(tRow.height) : null,
                      rotation: tRow.rotation !== null ? Number(tRow.rotation) : null,
                      isLocked: Boolean(tRow.is_locked),
                    }
                  : null,
              })),
              floorElements: ent.floorPlan2D
                ? floorElementsRes.rows.map((eRow) => ({
                    id: eRow.id,
                    zoneId: eRow.zone_id,
                    kind: eRow.kind,
                    label: eRow.label,
                    posX: Number(eRow.pos_x),
                    posY: Number(eRow.pos_y),
                    width: Number(eRow.width),
                    height: Number(eRow.height),
                    rotation: Number(eRow.rotation),
                    isLocked: Boolean(eRow.is_locked),
                    zIndex: Number(eRow.z_index),
                  }))
                : [],
              combinations: combosRes.rows.map((cRow) => {
                const members = membersByCombo.get(cRow.id) ?? [];
                return {
                  id: cRow.id,
                  name: cRow.name,
                  minCapacity: Number(cRow.min_capacity),
                  totalCapacity: Number(cRow.total_capacity),
                  isActive: cRow.is_active,
                  tableIds: members.map((m) => m.tableId),
                  tableLabels: members.map((m) => m.label),
                };
              }),
              occupancyBlocks: blocksRes.rows.map((bRow) => ({
                id: bRow.id,
                tableId: bRow.table_id,
                tableLabel: bRow.table_label,
                startsAt: new Date(bRow.starts_at).toISOString(),
                endsAt: new Date(bRow.ends_at).toISOString(),
                reason: bRow.reason,
                blockKind: bRow.block_kind,
                active: bRow.active,
              })),
              ...(occupancyPayload ? { occupancy: occupancyPayload } : {}),
            },
          };
        },
        { userId: authCtx.user.id, readOnly: !wantOccupancy },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission table:read requise.", requestId);
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/tables failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = createTableBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const labelNormalized = normalizeEntityName(parsed.data.label);

      try {
        const outcome = await withTenantTransaction(
          pool,
          restaurantId,
          async (client) => {
            const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
            if (!actor) return { kind: "not_found" as const };
            if (!actorHasPermission(actor, "table:write")) {
              return { kind: "forbidden" as const, message: "Permission table:write requise." };
            }

            const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId);
            if (!syncedSub) return { kind: "not_found" as const };
            const planCode = syncedSub.effectivePlanCode;

            if (!canUseFloorPlan2D(planCode) && hasFloorPlan2DCoords(parsed.data)) {
              return {
                kind: "forbidden" as const,
                message:
                  "Les coordonnées de plan de salle 2D sont réservées aux formules Pro et Premium (01_PRD §3).",
              };
            }

            // Vérifie que la zone appartient au restaurant
            const zoneRes = await client.query<{ id: string }>(
              `SELECT id FROM zones WHERE id = $1 AND restaurant_id = $2`,
              [parsed.data.zoneId, restaurantId],
            );
            if (zoneRes.rowCount === 0) {
              return {
                kind: "invalid_zone" as const,
                message: "Zone introuvable dans cet établissement.",
              };
            }

            const allow2D = canUseFloorPlan2D(planCode);
            const insertRes = await client.query<{
              id: string;
              zone_id: string;
              label: string;
              min_capacity: number;
              max_capacity: number;
              is_active: boolean;
              shape: "square" | "rectangle" | "round";
              is_locked: boolean;
              pos_x: string | null;
              pos_y: string | null;
              width: string | null;
              height: string | null;
              rotation: string | null;
            }>(
              `INSERT INTO dining_tables (
                 restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity,
                 is_active, shape, is_locked, pos_x, pos_y, width, height, rotation
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
               RETURNING id, zone_id, label, min_capacity, max_capacity, is_active,
                         shape, is_locked,
                         pos_x::text, pos_y::text, width::text, height::text, rotation::text`,
              [
                restaurantId,
                parsed.data.zoneId,
                parsed.data.label.trim(),
                labelNormalized,
                parsed.data.minCapacity,
                parsed.data.maxCapacity,
                parsed.data.isActive,
                allow2D ? (parsed.data.shape ?? "rectangle") : "rectangle",
                allow2D ? (parsed.data.isLocked ?? false) : false,
                allow2D ? (parsed.data.posX ?? null) : null,
                allow2D ? (parsed.data.posY ?? null) : null,
                allow2D ? (parsed.data.width ?? null) : null,
                allow2D ? (parsed.data.height ?? null) : null,
                allow2D ? (parsed.data.rotation ?? null) : null,
              ],
            );

            const t = insertRes.rows[0]!;
            return {
              kind: "ok" as const,
              data: {
                id: t.id,
                zoneId: t.zone_id,
                label: t.label,
                minCapacity: Number(t.min_capacity),
                maxCapacity: Number(t.max_capacity),
                isActive: t.is_active,
                layout2d: allow2D
                  ? {
                      shape: t.shape ?? "rectangle",
                      posX: t.pos_x !== null ? Number(t.pos_x) : null,
                      posY: t.pos_y !== null ? Number(t.pos_y) : null,
                      width: t.width !== null ? Number(t.width) : null,
                      height: t.height !== null ? Number(t.height) : null,
                      rotation: t.rotation !== null ? Number(t.rotation) : null,
                      isLocked: Boolean(t.is_locked),
                    }
                  : null,
              },
            };
          },
          { userId: authCtx.user.id },
        );

        if (outcome.kind === "not_found") {
          return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
        }
        if (outcome.kind === "forbidden") {
          return apiError(403, "FORBIDDEN", outcome.message, requestId);
        }
        if (outcome.kind === "invalid_zone") {
          return apiError(400, "INVALID_INPUT", outcome.message, requestId);
        }

        return apiSuccess(outcome.data, requestId, 201);
      } catch (err) {
        if ((err as { code?: string })?.code === "23505") {
          return apiError(409, "CONFLICT", "Une table portant ce libellé existe déjà.", requestId);
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/tables failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
