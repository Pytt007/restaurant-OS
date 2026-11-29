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
  loadReservationSummaryInTx,
  updateOrReassignReservationInTransaction,
} from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { updateReservationBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reservationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reservationId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(reservationId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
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
          if (!actorHasPermission(actor, "reservation:read")) {
            return { kind: "forbidden" as const };
          }

          await cleanupExpiredPendingReservationsInTx(client, restaurantId, new Date());
          const summary = await loadReservationSummaryInTx(client, restaurantId, reservationId);
          if (!summary) return { kind: "not_found" as const };

          const eventsRes = await client.query<{
            id: string;
            actor_kind: string;
            from_state: string | null;
            to_state: string;
            event_type: string;
            metadata_redacted: Record<string, unknown> | null;
            occurred_at: Date;
          }>(
            `SELECT id, actor_kind, from_state, to_state, event_type, metadata_redacted, occurred_at
             FROM reservation_events
             WHERE restaurant_id = $1 AND reservation_id = $2
             ORDER BY occurred_at ASC`,
            [restaurantId, reservationId],
          );

          return {
            kind: "ok" as const,
            data: {
              reservation: summary,
              events: eventsRes.rows.map((e) => ({
                id: e.id,
                actorKind: e.actor_kind,
                fromState: e.from_state,
                toState: e.to_state,
                eventType: e.event_type,
                metadataRedacted: e.metadata_redacted ?? {},
                occurredAt: new Date(e.occurred_at).toISOString(),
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
        return apiError(403, "FORBIDDEN", "Permission reservation:read requise.", requestId);
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "GET /api/v1/restaurants/[id]/reservations/[reservationId] failed",
    );
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reservationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reservationId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(reservationId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      // Protection anti-contournement : interdit toute modification de `startsAt` via PATCH
      if (
        parsedJson.body &&
        typeof parsedJson.body === "object" &&
        "startsAt" in parsedJson.body &&
        (parsedJson.body as Record<string, unknown>).startsAt !== undefined
      ) {
        return apiError(
          422,
          "BUSINESS_RULE",
          "La modification de la date ou de l'heure doit passer par l'endpoint dédié POST /reschedule.",
          requestId,
        );
      }

      const parsed = updateReservationBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "reservation:update")) {
            return { kind: "forbidden" as const };
          }

          const updated = await updateOrReassignReservationInTransaction(client, {
            restaurantId,
            reservationId,
            actorUserId: authCtx.user.id,
            expectedVersion: parsed.data.expectedVersion,
            partySize: parsed.data.partySize,
            destinationZoneId: parsed.data.preferredZoneId,
            targetTableId: parsed.data.preferredTableId,
            notes: parsed.data.notes,
            eventType: "reservation_updated",
          });
          return { kind: "ok" as const, data: updated };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission reservation:update requise.", requestId);
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "PATCH /api/v1/restaurants/[id]/reservations/[reservationId] failed",
    );
  }
}
