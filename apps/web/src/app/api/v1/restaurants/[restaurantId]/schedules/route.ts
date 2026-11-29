import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { putSchedulesBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import {
  AVAILABILITY_POLICY_V42,
  isOvernightService,
  isValidIanaTimeZone,
} from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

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
          if (
            !actorHasPermission(actor, "table:read") &&
            !actorHasPermission(actor, "schedule:write")
          ) {
            return { kind: "forbidden" as const };
          }

          const restRes = await client.query<{
            id: string;
            name: string;
            timezone: string;
            current_plan_code: string;
            confirmation_mode: "auto" | "manual";
            pending_ttl_minutes: number;
            self_cancel_cutoff_hours: number;
          }>(
            `SELECT id, name, timezone, current_plan_code, confirmation_mode, pending_ttl_minutes, self_cancel_cutoff_hours
             FROM restaurants WHERE id = $1`,
            [restaurantId],
          );
          const schedRes = await client.query<{
            id: string;
            weekday: number;
            service_name: string;
            local_start: string;
            local_end: string;
            duration_minutes: number;
            slot_step_minutes: number;
            is_active: boolean;
          }>(
            `SELECT id, weekday, service_name, local_start::text, local_end::text,
                    duration_minutes, slot_step_minutes, is_active
             FROM service_schedules
             WHERE restaurant_id = $1
             ORDER BY weekday ASC, local_start ASC, service_name ASC`,
            [restaurantId],
          );
          const excRes = await client.query<{
            id: string;
            local_date: string;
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
             ORDER BY local_date ASC, service_id NULLS FIRST`,
            [restaurantId],
          );

          const rest = restRes.rows[0];
          if (!rest) return { kind: "not_found" as const };

          return {
            kind: "ok" as const,
            data: {
              restaurant: {
                id: rest.id,
                name: rest.name,
                timezone: rest.timezone,
                planCode: rest.current_plan_code,
              },
              reservationPolicy: {
                confirmationMode: rest.confirmation_mode,
                pendingTtlMinutes: Number(rest.pending_ttl_minutes),
                selfCancelCutoffHours: Number(rest.self_cancel_cutoff_hours),
              },
              policy: AVAILABILITY_POLICY_V42,
              canWrite: actorHasPermission(actor, "schedule:write"),
              services: schedRes.rows.map((r) => {
                const start = r.local_start.slice(0, 5);
                const end = r.local_end.slice(0, 5);
                return {
                  id: r.id,
                  weekday: Number(r.weekday),
                  serviceName: r.service_name,
                  localStart: start,
                  localEnd: end,
                  crossesMidnight: isOvernightService(start, end),
                  durationMinutes: Number(r.duration_minutes),
                  slotStepMinutes: Number(r.slot_step_minutes),
                  isActive: r.is_active,
                };
              }),
              exceptions: excRes.rows.map((r) => ({
                id: r.id,
                localDate: r.local_date.slice(0, 10),
                serviceId: r.service_id,
                closed: r.closed,
                overrideStart: r.override_start ? r.override_start.slice(0, 5) : null,
                overrideEnd: r.override_end ? r.override_end.slice(0, 5) : null,
                reason: r.reason,
              })),
            },
          };
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission insuffisante pour lire les horaires.", requestId);
      }

      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/schedules failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function PUT(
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

      const parsed = putSchedulesBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      if (parsed.data.timezone && !isValidIanaTimeZone(parsed.data.timezone)) {
        return apiError(
          400,
          "INVALID_INPUT",
          `Fuseau horaire IANA invalide : ${parsed.data.timezone}.`,
          requestId,
        );
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "schedule:write")) {
            return { kind: "forbidden" as const };
          }

          await client.query(`SELECT id FROM restaurants WHERE id = $1 FOR UPDATE`, [restaurantId]);

          if (
            parsed.data.timezone ||
            parsed.data.confirmationMode ||
            parsed.data.pendingTtlMinutes !== undefined ||
            parsed.data.selfCancelCutoffHours !== undefined
          ) {
            await client.query(
              `UPDATE restaurants
               SET timezone = COALESCE($2, timezone),
                   confirmation_mode = COALESCE($3, confirmation_mode),
                   pending_ttl_minutes = COALESCE($4, pending_ttl_minutes),
                   self_cancel_cutoff_hours = COALESCE($5, self_cancel_cutoff_hours),
                   updated_at = now()
               WHERE id = $1`,
              [
                restaurantId,
                parsed.data.timezone ? parsed.data.timezone.trim() : null,
                parsed.data.confirmationMode ?? null,
                parsed.data.pendingTtlMinutes ?? null,
                parsed.data.selfCancelCutoffHours ?? null,
              ],
            );
          }

          // Remplacement atomique des exceptions puis des services (préserve les UUID existants si fournis)
          await client.query(`DELETE FROM schedule_exceptions WHERE restaurant_id = $1`, [
            restaurantId,
          ]);

          const keepServiceIds = parsed.data.services
            .map((s) => s.id)
            .filter((id): id is string => Boolean(id));

          if (keepServiceIds.length > 0) {
            await client.query(
              `DELETE FROM service_schedules
               WHERE restaurant_id = $1 AND NOT (id = ANY($2::uuid[]))`,
              [restaurantId, keepServiceIds],
            );
          } else {
            await client.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [
              restaurantId,
            ]);
          }

          const insertedServiceIds = new Set<string>();
          for (const svc of parsed.data.services) {
            if (svc.id) {
              const upRes = await client.query<{ id: string }>(
                `INSERT INTO service_schedules (
                   id, restaurant_id, weekday, service_name, local_start, local_end,
                   duration_minutes, slot_step_minutes, is_active
                 )
                 VALUES ($1, $2, $3, $4, $5::time, $6::time, $7, $8, $9)
                 ON CONFLICT (id) DO UPDATE SET
                   weekday = EXCLUDED.weekday,
                   service_name = EXCLUDED.service_name,
                   local_start = EXCLUDED.local_start,
                   local_end = EXCLUDED.local_end,
                   duration_minutes = EXCLUDED.duration_minutes,
                   slot_step_minutes = EXCLUDED.slot_step_minutes,
                   is_active = EXCLUDED.is_active,
                   updated_at = now()
                 WHERE service_schedules.restaurant_id = $2
                 RETURNING id`,
                [
                  svc.id,
                  restaurantId,
                  svc.weekday,
                  svc.serviceName.trim(),
                  svc.localStart,
                  svc.localEnd,
                  svc.durationMinutes,
                  svc.slotStepMinutes,
                  svc.isActive,
                ],
              );
              if (upRes.rows[0]) insertedServiceIds.add(upRes.rows[0].id);
            } else {
              const insRes = await client.query<{ id: string }>(
                `INSERT INTO service_schedules (
                   restaurant_id, weekday, service_name, local_start, local_end,
                   duration_minutes, slot_step_minutes, is_active
                 )
                 VALUES ($1, $2, $3, $4::time, $5::time, $6, $7, $8)
                 RETURNING id`,
                [
                  restaurantId,
                  svc.weekday,
                  svc.serviceName.trim(),
                  svc.localStart,
                  svc.localEnd,
                  svc.durationMinutes,
                  svc.slotStepMinutes,
                  svc.isActive,
                ],
              );
              if (insRes.rows[0]) insertedServiceIds.add(insRes.rows[0].id);
            }
          }

          for (const ex of parsed.data.exceptions) {
            if (ex.serviceId && !insertedServiceIds.has(ex.serviceId)) {
              return {
                kind: "invalid_exception" as const,
                message: `Exception référençant un service inconnu : ${ex.serviceId}.`,
              };
            }
            await client.query(
              `INSERT INTO schedule_exceptions (
                 restaurant_id, local_date, service_id, closed, override_start, override_end, reason
               )
               VALUES ($1, $2::date, $3, $4, $5::time, $6::time, $7)`,
              [
                restaurantId,
                ex.localDate,
                ex.serviceId,
                ex.closed,
                ex.closed ? null : ex.overrideStart,
                ex.closed ? null : ex.overrideEnd,
                ex.reason ? ex.reason.trim() : null,
              ],
            );
          }

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'schedules_updated', 'low', 'success', $3::jsonb)`,
            [
              restaurantId,
              authCtx.user.id,
              JSON.stringify({
                servicesCount: parsed.data.services.length,
                exceptionsCount: parsed.data.exceptions.length,
                timezone: parsed.data.timezone ?? null,
                requestId,
              }),
            ],
          );

          const restRes = await client.query<{
            timezone: string;
            confirmation_mode: "auto" | "manual";
            pending_ttl_minutes: number;
            self_cancel_cutoff_hours: number;
          }>(
            `SELECT timezone, confirmation_mode, pending_ttl_minutes, self_cancel_cutoff_hours
             FROM restaurants WHERE id = $1`,
            [restaurantId],
          );
          const schedRes = await client.query<{
            id: string;
            weekday: number;
            service_name: string;
            local_start: string;
            local_end: string;
            duration_minutes: number;
            slot_step_minutes: number;
            is_active: boolean;
          }>(
            `SELECT id, weekday, service_name, local_start::text, local_end::text,
                    duration_minutes, slot_step_minutes, is_active
             FROM service_schedules
             WHERE restaurant_id = $1
             ORDER BY weekday ASC, local_start ASC`,
            [restaurantId],
          );
          const excRes = await client.query<{
            id: string;
            local_date: string;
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
             ORDER BY local_date ASC`,
            [restaurantId],
          );

          await recordAuditEventNonBlockingInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            eventFamily: "sensitive_settings",
            action: "schedules_policy_updated",
            objectKind: "restaurant",
            objectId: restaurantId,
            diff: {
              timezone: restRes.rows[0]?.timezone ?? AVAILABILITY_POLICY_V42.defaultTimeZone,
              confirmationMode: restRes.rows[0]?.confirmation_mode ?? "auto",
              pendingTtlMinutes: Number(restRes.rows[0]?.pending_ttl_minutes ?? 30),
              selfCancelCutoffHours: Number(restRes.rows[0]?.self_cancel_cutoff_hours ?? 2),
              servicesCount: schedRes.rows.length,
              exceptionsCount: excRes.rows.length,
              requestId,
            },
          });

          return {
            kind: "ok" as const,
            data: {
              timezone: restRes.rows[0]?.timezone ?? AVAILABILITY_POLICY_V42.defaultTimeZone,
              reservationPolicy: {
                confirmationMode: restRes.rows[0]?.confirmation_mode ?? "auto",
                pendingTtlMinutes: Number(restRes.rows[0]?.pending_ttl_minutes ?? 30),
                selfCancelCutoffHours: Number(restRes.rows[0]?.self_cancel_cutoff_hours ?? 2),
              },
              policy: AVAILABILITY_POLICY_V42,
              services: schedRes.rows.map((r) => {
                const start = r.local_start.slice(0, 5);
                const end = r.local_end.slice(0, 5);
                return {
                  id: r.id,
                  weekday: Number(r.weekday),
                  serviceName: r.service_name,
                  localStart: start,
                  localEnd: end,
                  crossesMidnight: isOvernightService(start, end),
                  durationMinutes: Number(r.duration_minutes),
                  slotStepMinutes: Number(r.slot_step_minutes),
                  isActive: r.is_active,
                };
              }),
              exceptions: excRes.rows.map((r) => ({
                id: r.id,
                localDate: r.local_date.slice(0, 10),
                serviceId: r.service_id,
                closed: r.closed,
                overrideStart: r.override_start ? r.override_start.slice(0, 5) : null,
                overrideEnd: r.override_end ? r.override_end.slice(0, 5) : null,
                reason: r.reason,
              })),
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(
          403,
          "FORBIDDEN",
          "Permission schedule:write requise pour modifier les horaires.",
          requestId,
        );
      }
      if (outcome.kind === "invalid_exception") {
        return apiError(400, "INVALID_INPUT", outcome.message, requestId);
      }

      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    const pgCode = (error as { code?: string })?.code;
    if (pgCode === "23505") {
      return apiError(
        409,
        "CONFLICT",
        "Doublon détecté sur une exception calendaire (même date / même service).",
        requestId,
      );
    }
    logServerError("PUT /api/v1/restaurants/[id]/schedules failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
