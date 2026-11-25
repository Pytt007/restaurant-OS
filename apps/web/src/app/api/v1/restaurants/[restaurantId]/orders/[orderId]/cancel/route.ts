import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { BillingEngineError, cancelOpenOrderInTx } from "@/lib/billing-engine";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { cancelOrderBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/{restaurantId}/orders/{orderId}/cancel
 * Annule une commande ouverte (`created` / `pending`), réservé au propriétaire (`billing:change`).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; orderId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, orderId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(orderId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
    }

    let reason: string | undefined;
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      let body: unknown;
      try {
        body = JSON.parse(rawText);
      } catch {
        return apiError(400, "INVALID_INPUT", "Corps JSON invalide.", requestId);
      }
      const parsed = cancelOrderBodySchema.safeParse(body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }
      reason = parsed.data.reason;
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
          const order = await cancelOpenOrderInTx(client, {
            restaurantId,
            orderId,
            actorUserId: authCtx.user.id,
            reason,
          });
          return { kind: "ok" as const, data: order };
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
    logServerError("POST /api/v1/restaurants/[id]/orders/[orderId]/cancel failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
