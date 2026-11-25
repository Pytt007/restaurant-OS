import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { BillingEngineError, loadOrderDetailInTx } from "@/lib/billing-engine";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/{restaurantId}/orders/{orderId} (04_Contrats_API §F)
 * État serveur exact d'une commande, de ses tentatives, de son journal et de son document de facturation.
 * Strictement réservé au propriétaire principal (`billing:change`).
 * Supporte `?reconcile=true` lors du retour navigateur (`PAY-004` : ne marque JAMAIS paid si provider pending).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string; orderId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, orderId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(orderId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
    }

    const url = new URL(request.url);
    const reconcile =
      url.searchParams.get("reconcile") === "true" || url.searchParams.get("reconcile") === "1";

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
          const detail = await loadOrderDetailInTx(client, {
            restaurantId,
            orderId,
            reconcile,
          });
          if (!detail) return { kind: "not_found" as const };
          return { kind: "ok" as const, data: detail };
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
    if (error instanceof BillingEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("GET /api/v1/restaurants/[id]/orders/[orderId] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
