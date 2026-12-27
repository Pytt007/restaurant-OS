import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  cleanupExpiredPendingReservationsInTx,
  createReservationInTransaction,
  hashRequestPayload,
  readRequiredIdempotencyKey,
} from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import {
  createStaffReservationBodySchema,
  reservationsListQuerySchema,
} from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import {
  ACTIVE_OCCUPANCY_RESERVATION_STATES,
  addDaysToLocalDate,
  computeMonthlyCycleKey,
  evaluateStarterQuota,
  localDateTimeToUtc,
  reservationBelongsToOperationalWindow,
  resolveEffectiveServiceWindows,
  resolveOperationalDateWindow,
  type AllowedDurationMinutes,
  type ConfirmationMode,
  type PlanCode,
  type ReservationSource,
  type ReservationState,
  type ScheduleExceptionRule,
  type ServiceScheduleRule,
} from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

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
    const parsedQuery = reservationsListQuerySchema.safeParse({
      date: url.searchParams.get("date") || undefined,
      dateFrom: url.searchParams.get("dateFrom") || undefined,
      dateTo: url.searchParams.get("dateTo") || undefined,
      serviceId: url.searchParams.get("serviceId") || undefined,
      zoneId: url.searchParams.get("zoneId") || undefined,
      state: url.searchParams.get("state") || undefined,
      search: url.searchParams.get("search") || undefined,
      limit: url.searchParams.get("limit") || undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
    }

    const { date, dateFrom, dateTo, serviceId, zoneId, state, search, limit } = parsedQuery.data;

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
          if (!actorHasPermission(actor, "reservation:read")) {
            return { kind: "forbidden" as const };
          }

          const nowUtc = new Date();
          const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId, {
            nowUtc,
          });
          await cleanupExpiredPendingReservationsInTx(client, restaurantId, nowUtc);

          const restRes = await client.query<{
            id: string;
            name: string;
            timezone: string;
            current_plan_code: PlanCode;
            confirmation_mode: ConfirmationMode;
            pending_ttl_minutes: number;
            self_cancel_cutoff_hours: number;
            quota_cycle_anchor_day: number;
          }>(
            `SELECT id, name, timezone, current_plan_code, confirmation_mode,
                    pending_ttl_minutes, self_cancel_cutoff_hours, quota_cycle_anchor_day
             FROM restaurants WHERE id = $1`,
            [restaurantId],
          );
          const rest = restRes.rows[0];
          if (!rest) return { kind: "not_found" as const };

          const effectivePlanCode = syncedSub?.effectivePlanCode ?? rest.current_plan_code;
          const cycleKey = syncedSub
            ? syncedSub.access.quotaCycleKey
            : computeMonthlyCycleKey(nowUtc, Number(rest.quota_cycle_anchor_day));
          const ledgerRes = await client.query<{ total_units: number }>(
            `SELECT COALESCE(SUM(units), 0)::int AS total_units
             FROM quota_ledger
             WHERE restaurant_id = $1 AND cycle_key = $2`,
            [restaurantId, cycleKey],
          );
          const quota = evaluateStarterQuota(
            effectivePlanCode,
            ledgerRes.rows[0]?.total_units ?? 0,
          );

          // Prépare éventuellement la fenêtre opérationnelle avec passages à minuit si `date` est fourni
          let opWindow: ReturnType<typeof resolveOperationalDateWindow> | null = null;
          let prevDayOvernight: ReturnType<typeof resolveEffectiveServiceWindows> = [];
          let rangeStartIso: string | null = null;
          let rangeEndIso: string | null = null;

          if (date) {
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
               WHERE restaurant_id = $1 AND is_active = true`,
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
              [restaurantId, date],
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
            opWindow = resolveOperationalDateWindow({
              localDate: date,
              range: "day",
              timeZone: rest.timezone,
              schedules,
              exceptions,
              serviceId: serviceId ?? null,
            });
            prevDayOvernight = resolveEffectiveServiceWindows(
              addDaysToLocalDate(date, -1),
              rest.timezone,
              schedules,
              exceptions,
            ).filter((w) => w.crossesMidnight);

            rangeStartIso = new Date(
              opWindow.queryStartUtc.getTime() - 24 * 60 * 60 * 1000,
            ).toISOString();
            rangeEndIso = new Date(
              opWindow.queryEndUtc.getTime() + 24 * 60 * 60 * 1000,
            ).toISOString();
          } else if (dateFrom || dateTo) {
            if (dateFrom) {
              rangeStartIso = localDateTimeToUtc(dateFrom, "00:00", rest.timezone).toISOString();
            }
            if (dateTo) {
              // +12h après minuit de dateTo+1 pour inclure les services nocturnes du dernier jour de la semaine
              const endBase = localDateTimeToUtc(
                addDaysToLocalDate(dateTo, 1),
                "12:00",
                rest.timezone,
              );
              rangeEndIso = endBase.toISOString();
            }
          }

          const stateParam =
            state && state !== "all" && state !== "active" ? state : null;
          const activeOnly = state === "active";
          const searchPattern = search ? `%${search}%` : null;
          const sqlLimit = date || zoneId ? 500 : limit;

          const listRes = await client.query<{
            id: string;
            public_reference: string;
            customer_id: string;
            customer_name: string;
            customer_phone: string | null;
            customer_email: string | null;
            party_size: number;
            service_id: string | null;
            service_name: string;
            service_start: Date;
            service_end: Date;
            duration_minutes: number;
            state: ReservationState;
            confirmation_mode: ConfirmationMode;
            expires_at: Date | null;
            source: ReservationSource;
            notes_redacted: string | null;
            canceled_at: Date | null;
            cancel_reason: string | null;
            version: number;
            created_at: Date;
          }>(
            `SELECT r.id, r.public_reference, c.id AS customer_id, c.name AS customer_name,
                    c.phone_e164 AS customer_phone, c.email_normalized AS customer_email,
                    r.party_size, r.service_id, r.service_name, r.service_start, r.service_end,
                    r.duration_minutes, r.state, r.confirmation_mode, r.expires_at, r.source,
                    r.notes_redacted, r.canceled_at, r.cancel_reason, r.version, r.created_at
             FROM reservations r
             INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
             WHERE r.restaurant_id = $1
               AND ($2::text IS NULL OR r.state = $2)
               AND ($3::boolean = false OR r.state IN ('pending', 'confirmed', 'checked_in', 'seated'))
               AND ($4::uuid IS NULL OR r.service_id = $4)
               AND ($5::timestamptz IS NULL OR r.service_start >= $5)
               AND ($6::timestamptz IS NULL OR r.service_start < $6)
               AND (
                 $7::text IS NULL
                 OR r.public_reference ILIKE $7
                 OR c.name ILIKE $7
                 OR COALESCE(c.phone_e164, '') ILIKE $7
                 OR COALESCE(c.email_normalized, '') ILIKE $7
               )
             ORDER BY r.service_start ${date || dateFrom ? "ASC" : "DESC"}
             LIMIT $8`,
            [
              restaurantId,
              stateParam,
              activeOnly,
              serviceId ?? null,
              rangeStartIso,
              rangeEndIso,
              searchPattern,
              sqlLimit,
            ],
          );

          const resIds = listRes.rows.map((r) => r.id);
          const allocMap = new Map<
            string,
            Array<{ tableId: string; label: string; zoneId: string; zoneName: string }>
          >();
          if (resIds.length > 0) {
            const allocRes = await client.query<{
              reservation_id: string;
              table_id: string;
              label: string;
              zone_id: string;
              zone_name: string;
            }>(
              `SELECT a.reservation_id, a.table_id, t.label, t.zone_id, z.name AS zone_name
               FROM reservation_table_allocations a
               INNER JOIN dining_tables t ON t.id = a.table_id AND t.restaurant_id = a.restaurant_id
               INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
               WHERE a.restaurant_id = $1 AND a.reservation_id = ANY($2::uuid[]) AND a.active = true
               ORDER BY t.label ASC`,
              [restaurantId, resIds],
            );
            for (const row of allocRes.rows) {
              const arr = allocMap.get(row.reservation_id) ?? [];
              arr.push({
                tableId: row.table_id,
                label: row.label,
                zoneId: row.zone_id,
                zoneName: row.zone_name,
              });
              allocMap.set(row.reservation_id, arr);
            }
          }

          let mapped = listRes.rows.map((row) => {
            const allocs = allocMap.get(row.id) ?? [];
            const zoneIds = Array.from(new Set(allocs.map((a) => a.zoneId)));
            const zoneNames = Array.from(new Set(allocs.map((a) => a.zoneName)));
            return {
              id: row.id,
              publicReference: row.public_reference,
              restaurantId,
              customer: {
                id: row.customer_id,
                name: row.customer_name,
                phone: row.customer_phone,
                email: row.customer_email,
              },
              partySize: Number(row.party_size),
              serviceId: row.service_id,
              serviceName: row.service_name,
              startsAt: new Date(row.service_start).toISOString(),
              endsAt: new Date(row.service_end).toISOString(),
              durationMinutes: Number(row.duration_minutes),
              state: row.state,
              confirmationMode: row.confirmation_mode,
              expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
              source: row.source,
              notes: row.notes_redacted,
              canceledAt: row.canceled_at ? new Date(row.canceled_at).toISOString() : null,
              cancelReason: row.cancel_reason,
              version: Number(row.version),
              tableIds: allocs.map((a) => a.tableId),
              tableLabels: allocs.map((a) => a.label),
              zoneIds,
              zoneNames,
              createdAt: new Date(row.created_at).toISOString(),
            };
          });

          if (opWindow) {
            const win = opWindow;
            mapped = mapped.filter((r) =>
              reservationBelongsToOperationalWindow({
                reservation: {
                  startsAtUtc: new Date(r.startsAt),
                  serviceId: r.serviceId,
                },
                window: win,
                timeZone: rest.timezone,
                serviceIdFilter: serviceId ?? null,
                prevDayOvernightWindows: prevDayOvernight,
              }),
            );
          }

          if (zoneId) {
            mapped = mapped.filter((r) => r.zoneIds.includes(zoneId));
          }

          if (activeOnly) {
            mapped = mapped.filter((r) => ACTIVE_OCCUPANCY_RESERVATION_STATES.has(r.state));
          }

          mapped = mapped.slice(0, limit);

          return {
            kind: "ok" as const,
            data: {
              restaurant: {
                id: rest.id,
                name: rest.name,
                timezone: rest.timezone,
                planCode: rest.current_plan_code,
                confirmationMode: rest.confirmation_mode,
                pendingTtlMinutes: Number(rest.pending_ttl_minutes),
                selfCancelCutoffHours: Number(rest.self_cancel_cutoff_hours),
              },
              quota: { ...quota, cycleKey },
              actorPermissions: Array.from(actor.permissions),
              reservations: mapped,
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission reservation:read requise.", requestId);
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "GET /api/v1/restaurants/[id]/reservations failed",
    );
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

    const idempotencyKey = readRequiredIdempotencyKey(request);
    if (!idempotencyKey) {
      return apiError(
        400,
        "INVALID_INPUT",
        "En-tête Idempotency-Key obligatoire (4 à 128 caractères).",
        requestId,
      );
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = createStaffReservationBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const requestHash = hashRequestPayload({
        restaurantId,
        ...parsed.data,
      });

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "reservation:create")) {
            return { kind: "forbidden" as const };
          }

          const created = await createReservationInTransaction(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: "staff",
            actorScope: `staff:${authCtx.user.id}`,
            idempotencyKey,
            requestHash,
            startsAtUtc: new Date(parsed.data.startsAt),
            partySize: parsed.data.partySize,
            source: "staff",
            customer: {
              name: parsed.data.name,
              phone: parsed.data.phone,
              email: parsed.data.email,
              notes: parsed.data.notes,
            },
            preferredZoneId: parsed.data.preferredZoneId,
            preferredTableId: parsed.data.preferredTableId,
          });
          return { kind: "ok" as const, created };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission reservation:create requise.", requestId);
      }

      if (!outcome.created.idempotentReplay) {
        await flushLiveEmailOutboxBestEffort(pool, restaurantId);
      }

      return apiSuccess(
        {
          ...outcome.created.data,
          idempotentReplay: outcome.created.idempotentReplay,
        },
        requestId,
        outcome.created.httpStatus,
      );
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "POST /api/v1/restaurants/[id]/reservations failed",
    );
  }
}
