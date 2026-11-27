import { apiError, apiSuccess, apiValidationError, getRequestId } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { cleanupExpiredPendingReservationsInTx } from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import { dashboardQuerySchema, type DashboardResponseData } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import {
  addDaysToLocalDate,
  computeDashboardOverview,
  computeMonthlyCycleKey,
  evaluateStarterQuota,
  reservationBelongsToOperationalWindow,
  resolveEffectiveServiceWindows,
  resolveOperationalDateWindow,
  utcToLocalDateString,
  utcToLocalTimeString,
  type AllowedDurationMinutes,
  type ConfirmationMode,
  type DiningTableSpec,
  type OperationalReservationRecord,
  type PlanCode,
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

/**
 * GET /api/v1/restaurants/{restaurantId}/dashboard
 * Contrat officiel V4.2 (04_Contrats_API.md §D) :
 * - Permission `dashboard:read` obligatoire côté serveur + FORCE RLS multi-tenant.
 * - Expirations `pending` nettoyées inline avant agrégation.
 * - Données 100 % issues de PostgreSQL, fuseau horaire du restaurant & services traversant minuit.
 * - Minimisation PII : si l'acteur n'a pas `reservation:read`, aucune identité client n'est exposée.
 */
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
    const parsedQuery = dashboardQuerySchema.safeParse({
      date: url.searchParams.get("date") || undefined,
      serviceId: url.searchParams.get("serviceId") || undefined,
      range: url.searchParams.get("range") || undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
    }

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
          if (!actorHasPermission(actor, "dashboard:read")) {
            return { kind: "forbidden" as const };
          }

          const canReadReservations = actorHasPermission(actor, "reservation:read");
          const canCreateReservations = actorHasPermission(actor, "reservation:create");
          const canReadTables = actorHasPermission(actor, "table:read");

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
            quota_cycle_anchor_day: number;
          }>(
            `SELECT id, name, timezone, current_plan_code, confirmation_mode,
                    pending_ttl_minutes, quota_cycle_anchor_day
             FROM restaurants
             WHERE id = $1`,
            [restaurantId],
          );
          const rest = restRes.rows[0];
          if (!rest) return { kind: "not_found" as const };

          const targetDate =
            parsedQuery.data.date ?? utcToLocalDateString(nowUtc, rest.timezone);
          const range = parsedQuery.data.range;
          const serviceIdFilter = parsedQuery.data.serviceId ?? null;

          // Requêtes séquentielles sur le PoolClient (zéro Promise.all sur même client — pg@9.0)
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

          // Charge les exceptions sur [targetDate - 8j, targetDate + 8j] pour couvrir semaine + veille nocturne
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
               AND local_date BETWEEN ($2::date - interval '8 days')::date AND ($2::date + interval '8 days')::date`,
            [restaurantId, targetDate],
          );

          const exceptions: ScheduleExceptionRule[] = excRes.rows.map((r) => ({
            id: r.id,
            localDate: formatPgDate(r.local_date),
            serviceId: r.service_id,
            closed: r.closed,
            overrideStart: r.override_start ? formatPgTime(r.override_start) : null,
            overrideEnd: r.override_end ? formatPgTime(r.override_end) : null,
            reason: r.reason,
          }));

          const opWindow = resolveOperationalDateWindow({
            localDate: targetDate,
            range,
            timeZone: rest.timezone,
            schedules,
            exceptions,
            serviceId: serviceIdFilter,
          });

          const prevDay = addDaysToLocalDate(opWindow.startLocalDate, -1);
          const prevDayWindows = resolveEffectiveServiceWindows(
            prevDay,
            rest.timezone,
            schedules,
            exceptions,
          ).filter((w) => w.crossesMidnight);

          // Liste complète des services de la période (sans filtre serviceId) pour le sélecteur UI
          const allServicesWindow = resolveOperationalDateWindow({
            localDate: targetDate,
            range,
            timeZone: rest.timezone,
            schedules,
            exceptions,
          });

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

          const tables: DiningTableSpec[] = tablesRes.rows.map((r) => ({
            id: r.id,
            zoneId: r.zone_id,
            label: r.label,
            minCapacity: Number(r.min_capacity),
            maxCapacity: Number(r.max_capacity),
            isActive: r.is_active,
            zoneIsActive: r.zone_is_active,
          }));

          // Charge les réservations dans la plage étendue [queryStartUtc - 24h, queryEndUtc + 24h] puis filtre exactement via le domaine
          const fetchStart = new Date(opWindow.queryStartUtc.getTime() - 24 * 60 * 60 * 1000);
          const fetchEnd = new Date(opWindow.queryEndUtc.getTime() + 24 * 60 * 60 * 1000);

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
            source: "public" | "widget" | "staff" | "imported";
            expires_at: Date | null;
            version: number;
          }>(
            `SELECT r.id, r.public_reference, c.name AS customer_name,
                    r.party_size, r.service_id, r.service_name, r.service_start, r.service_end,
                    r.state, r.source, r.expires_at, r.version
             FROM reservations r
             INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
             WHERE r.restaurant_id = $1
               AND r.service_start >= $2::timestamptz
               AND r.service_start < $3::timestamptz
             ORDER BY r.service_start ASC`,
            [restaurantId, fetchStart.toISOString(), fetchEnd.toISOString()],
          );

          const candidateIds = resRows.rows.map((r) => r.id);
          const allocMap = new Map<string, Array<{ tableId: string; label: string }>>();
          if (candidateIds.length > 0) {
            const allocRes = await client.query<{
              reservation_id: string;
              table_id: string;
              label: string;
            }>(
              `SELECT a.reservation_id, a.table_id, t.label
               FROM reservation_table_allocations a
               INNER JOIN dining_tables t ON t.id = a.table_id AND t.restaurant_id = a.restaurant_id
               WHERE a.restaurant_id = $1
                 AND a.reservation_id = ANY($2::uuid[])
                 AND a.active = true
               ORDER BY t.label ASC`,
              [restaurantId, candidateIds],
            );
            for (const row of allocRes.rows) {
              const arr = allocMap.get(row.reservation_id) ?? [];
              arr.push({ tableId: row.table_id, label: row.label });
              allocMap.set(row.reservation_id, arr);
            }
          }

          const operationalRecords: OperationalReservationRecord[] = [];
          for (const row of resRows.rows) {
            const startsAtUtc = new Date(row.service_start);
            const endsAtUtc = new Date(row.service_end);
            if (
              !reservationBelongsToOperationalWindow({
                reservation: { startsAtUtc, serviceId: row.service_id },
                window: opWindow,
                timeZone: rest.timezone,
                serviceIdFilter,
                prevDayOvernightWindows: prevDayWindows,
              })
            ) {
              continue;
            }
            const allocs = allocMap.get(row.id) ?? [];
            operationalRecords.push({
              id: row.id,
              publicReference: row.public_reference,
              customerName: row.customer_name,
              partySize: Number(row.party_size),
              serviceId: row.service_id,
              serviceName: row.service_name,
              startsAtUtc,
              endsAtUtc,
              state: row.state,
              source: row.source,
              expiresAtUtc: row.expires_at ? new Date(row.expires_at) : null,
              version: Number(row.version),
              tableIds: allocs.map((a) => a.tableId),
              tableLabels: allocs.map((a) => a.label),
            });
          }

          const overview = computeDashboardOverview({
            reservations: operationalRecords,
            tables,
            window: opWindow,
            timeZone: rest.timezone,
            nowUtc,
          });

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

          const recordById = new Map(operationalRecords.map((r) => [r.id, r]));
          // Minimisation PII : n'expose les noms clients des prochaines arrivées QUE si l'acteur détient `reservation:read`
          const upcomingArrivals = canReadReservations
            ? overview.upcomingReservationIds
                .map((id) => recordById.get(id))
                .filter((r): r is OperationalReservationRecord => Boolean(r))
                .map((r) => ({
                  id: r.id,
                  publicReference: r.publicReference,
                  customerName: r.customerName,
                  partySize: r.partySize,
                  serviceName: r.serviceName,
                  startsAt: r.startsAtUtc.toISOString(),
                  endsAt: r.endsAtUtc.toISOString(),
                  localStartTime: utcToLocalTimeString(r.startsAtUtc, rest.timezone),
                  localEndTime: utcToLocalTimeString(r.endsAtUtc, rest.timezone),
                  state: r.state,
                  expiresAt: r.expiresAtUtc ? r.expiresAtUtc.toISOString() : null,
                  version: r.version,
                  tableLabels: r.tableLabels,
                }))
            : [];

          // Déduplique les services par serviceId pour le sélecteur de filtre
          const seenServices = new Set<string>();
          const uniqueServices: DashboardResponseData["services"] = [];
          for (const w of allServicesWindow.effectiveWindows) {
            if (seenServices.has(w.serviceId)) continue;
            seenServices.add(w.serviceId);
            uniqueServices.push({
              id: w.serviceId,
              serviceName: w.serviceName,
              localDate: w.localDate,
              localStart: utcToLocalTimeString(w.windowStartUtc, rest.timezone),
              localEnd: utcToLocalTimeString(w.windowEndUtc, rest.timezone),
              crossesMidnight: w.crossesMidnight,
            });
          }

          const data: DashboardResponseData = {
            restaurant: {
              id: rest.id,
              name: rest.name,
              timezone: rest.timezone,
              planCode: rest.current_plan_code,
              confirmationMode: rest.confirmation_mode,
              pendingTtlMinutes: Number(rest.pending_ttl_minutes),
            },
            period: {
              date: targetDate,
              range,
              startLocalDate: opWindow.startLocalDate,
              endLocalDate: opWindow.endLocalDate,
              serviceId: serviceIdFilter,
              crossesMidnight: opWindow.crossesMidnight,
            },
            services: uniqueServices,
            kpis: overview.kpis,
            occupancy: overview.occupancy,
            sourceBreakdown: overview.sourceBreakdown,
            quota: { ...quota, cycleKey },
            timeline: overview.timeline,
            nextPendingExpiresAt: overview.nextPendingExpiresAt,
            canReadReservations,
            canCreateReservations,
            canReadTables,
            upcomingArrivals,
            generatedAt: nowUtc.toISOString(),
          };

          return { kind: "ok" as const, data };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission dashboard:read requise.", requestId);
      }

      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "GET /api/v1/restaurants/[id]/dashboard failed",
    );
  }
}
