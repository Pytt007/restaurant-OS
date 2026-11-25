import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import {
  PlanChangeEngineError,
  listTenantFinancialResolutionsInTx,
} from "@/lib/plan-change-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/{restaurantId}/financial-resolutions (L09)
 * Liste les dossiers de résolution financière propres au restaurant (propriétaire `billing:change`).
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
          if (!actorHasPermission(actor, "billing:change")) {
            return { kind: "forbidden" as const };
          }
          const data = await listTenantFinancialResolutionsInTx(client, restaurantId);
          return { kind: "ok" as const, data };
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
          "Permission protégée billing:change (propriétaire principal) requise.",
          requestId,
        );
      }

      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    if (error instanceof PlanChangeEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError(
      "GET /api/v1/restaurants/[id]/financial-resolutions failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
