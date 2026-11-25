import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { recordAuditEventInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { updateOrReassignReservationInTransaction } from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { reassignReservationBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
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

      const parsed = reassignReservationBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "reservation:reassign")) {
            return { kind: "forbidden" as const };
          }

          const updated = await updateOrReassignReservationInTransaction(client, {
            restaurantId,
            reservationId,
            actorUserId: authCtx.user.id,
            expectedVersion: parsed.data.expectedVersion,
            destinationZoneId: parsed.data.destinationZoneId,
            targetTableId: parsed.data.tableId,
            eventType: "reservation_reassigned",
          });

          await recordAuditEventInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            eventFamily: "reassignment",
            action: "reservation_reassigned",
            objectKind: "reservation",
            objectId: reservationId,
            diff: {
              destinationZoneId: parsed.data.destinationZoneId ?? null,
              tableId: parsed.data.tableId ?? null,
              requestId,
            },
          });

          return { kind: "ok" as const, data: updated };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission reservation:reassign requise.", requestId);
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "POST /api/v1/restaurants/[id]/reservations/[reservationId]/reassign failed",
    );
  }
}
