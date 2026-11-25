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
import {
  PlanChangeEngineError,
  acknowledgeFinancialResolutionByOwnerInTx,
} from "@/lib/plan-change-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { acknowledgeFinancialResolutionBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/{restaurantId}/financial-resolutions/{resolutionId}/acknowledge (L09 — DEC-059)
 * Accord explicite du propriétaire sur une proposition de résolution financière SaaS.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; resolutionId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, resolutionId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(resolutionId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide (UUID requis).", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = acknowledgeFinancialResolutionBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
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
          const updated = await acknowledgeFinancialResolutionByOwnerInTx(client, {
            restaurantId,
            resolutionId,
            ownerUserId: authCtx.user.id,
          });
          return { kind: "ok" as const, updated };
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

      return apiSuccess({ resolution: outcome.updated }, requestId);
    });
  } catch (error) {
    if (error instanceof PlanChangeEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError(
      "POST /api/v1/restaurants/[id]/financial-resolutions/[rid]/acknowledge failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
