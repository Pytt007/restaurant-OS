import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  cleanupExpiredPendingReservationsInTx,
  createReservationInTransaction,
  hashRequestPayload,
  readRequiredIdempotencyKey,
} from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { createStaffReservationBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import {
  computeMonthlyCycleKey,
  evaluateStarterQuota,
  type ConfirmationMode,
  type PlanCode,
  type ReservationSource,
  type ReservationState,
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

    const url = new URL(request.url);
    const stateFilter = url.searchParams.get("state")?.trim() || null;
    const limitParam = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? "50") || 50));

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

          const cycleKey = computeMonthlyCycleKey(nowUtc, Number(rest.quota_cycle_anchor_day));
          const ledgerRes = await client.query<{ total_units: number }>(
            `SELECT COALESCE(SUM(units), 0)::int AS total_units
             FROM quota_ledger
             WHERE restaurant_id = $1 AND cycle_key = $2`,
            [restaurantId, cycleKey],
          );
          const quota = evaluateStarterQuota(
            rest.current_plan_code,
            ledgerRes.rows[0]?.total_units ?? 0,
          );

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
             ORDER BY r.service_start DESC
             LIMIT $3`,
            [restaurantId, stateFilter, limitParam],
          );

          const resIds = listRes.rows.map((r) => r.id);
          const allocMap = new Map<string, Array<{ tableId: string; label: string }>>();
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
              const arr = allocMap.get(row.reservation_id) ?? [];
              arr.push({ tableId: row.table_id, label: row.label });
              allocMap.set(row.reservation_id, arr);
            }
          }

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
              reservations: listRes.rows.map((row) => {
                const allocs = allocMap.get(row.id) ?? [];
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
                  createdAt: new Date(row.created_at).toISOString(),
                };
              }),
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
