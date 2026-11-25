import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { PlanChangeEngineError, cancelScheduledDowngradeInTx } from "@/lib/plan-change-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { cancelDowngradeBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/{restaurantId}/subscription/downgrade-request/cancel (L09)
 * Annule la descente programmée avant l'échéance du cycle courant.
 */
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

      const rawText = await request.text();
      let reason: string | undefined;
      if (rawText.trim().length > 0) {
        let parsedRaw: unknown;
        try {
          parsedRaw = JSON.parse(rawText);
        } catch {
          return apiError(400, "INVALID_INPUT", "Corps JSON invalide.", requestId);
        }
        const parsed = cancelDowngradeBodySchema.safeParse(parsedRaw);
        if (!parsed.success) {
          return apiValidationError(parsed.error, requestId);
        }
        reason = parsed.data.reason;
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
          const canceled = await cancelScheduledDowngradeInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            reason,
          });
          return { kind: "ok" as const, canceled };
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

      return apiSuccess({ request: outcome.canceled }, requestId);
    });
  } catch (error) {
    if (error instanceof PlanChangeEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError(
      "POST /api/v1/restaurants/[id]/subscription/downgrade-request/cancel failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
