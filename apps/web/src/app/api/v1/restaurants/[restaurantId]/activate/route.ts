import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  SubscriptionEngineError,
  activateRestaurantWithTrialCheckInTx,
} from "@/lib/subscription-engine";
import { activateRestaurantBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/{restaurantId}/activate
 * Activation commerciale explicite après configuration minimale (`PLAN-001`, `PLAN-002`, `PLAN-003`).
 * - Réservé au propriétaire principal (`billing:change`, DEC-039).
 * - Déclenche l'essai Pro 14 jours sans carte bancaire UNIQUEMENT si l'organisation n'a pas encore consommé son essai (DEC-003, DEC-016).
 * - Sinon active l'établissement en état `restricted` (aucun nouvel essai automatique).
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

    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      let jsonBody: unknown;
      try {
        jsonBody = JSON.parse(rawText);
      } catch {
        return apiError(400, "INVALID_INPUT", "Corps JSON invalide.", requestId);
      }
      const parsed = activateRestaurantBodySchema.safeParse(jsonBody);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }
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

          const activated = await activateRestaurantWithTrialCheckInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
          });
          return { kind: "ok" as const, data: activated };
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
          "Seul le propriétaire principal (billing:change) peut activer l'établissement.",
          requestId,
        );
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    if (error instanceof SubscriptionEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("POST /api/v1/restaurants/[id]/activate failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
