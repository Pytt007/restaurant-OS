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
import { createOccupancyBlockBodySchema } from "@ros/contracts";
import {
  InactiveTableAllocationError,
  OccupancyConflictError,
  allocateTableSetInTransaction,
  withTenantTransaction,
} from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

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

      const parsed = createOccupancyBlockBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      try {
        const outcome = await withTenantTransaction(
          pool,
          restaurantId,
          async (client) => {
            const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
            if (!actor) return { kind: "not_found" as const };
            if (!actorHasPermission(actor, "table:write")) {
              return { kind: "forbidden" as const };
            }

            const allocation = await allocateTableSetInTransaction(client, {
              restaurantId,
              tableIds: [parsed.data.tableId],
              startsAtUtc: new Date(parsed.data.startsAt),
              endsAtUtc: new Date(parsed.data.endsAt),
              reason: parsed.data.reason,
              blockKind: "manual_block",
              createdByUserId: authCtx.user.id,
            });

            return {
              kind: "ok" as const,
              data: {
                id: allocation.blockIds[0]!,
                tableId: parsed.data.tableId,
                startsAt: allocation.startsAt,
                endsAt: allocation.endsAt,
                reason: parsed.data.reason.trim(),
                active: true,
              },
            };
          },
          { userId: authCtx.user.id },
        );

        if (outcome.kind === "not_found") {
          return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
        }
        if (outcome.kind === "forbidden") {
          return apiError(403, "FORBIDDEN", "Permission table:write requise.", requestId);
        }

        return apiSuccess(outcome.data, requestId, 201);
      } catch (err) {
        if (err instanceof OccupancyConflictError) {
          return apiError(
            409,
            "CONFLICT",
            "Cette table possède déjà un bloc d'occupation chevauchant l'intervalle [début, fin).",
            requestId,
          );
        }
        if (err instanceof InactiveTableAllocationError) {
          return apiError(422, "BUSINESS_RULE", err.message, requestId);
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/occupancy-blocks failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
