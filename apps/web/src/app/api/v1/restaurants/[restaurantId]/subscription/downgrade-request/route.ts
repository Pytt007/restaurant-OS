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
  loadDowngradeOverviewInTx,
  scheduleDowngradeInTx,
} from "@/lib/plan-change-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { hashRequestPayload, readRequiredIdempotencyKey } from "@/lib/reservation-engine";
import { scheduleDowngradeBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/{restaurantId}/subscription/downgrade-request (L09)
 * Prévisualisation guidée des changements de formule (membres actifs, zones actives,
 * réservations futures impactées, demande programmée en cours).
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
          const data = await loadDowngradeOverviewInTx(client, restaurantId);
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
      "GET /api/v1/restaurants/[id]/subscription/downgrade-request failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * POST /api/v1/restaurants/{restaurantId}/subscription/downgrade-request (L09 — PLAN-013, PLAN-014)
 * Programme une descente de formule à la fin du cycle courant avec pré-validation stricte
 * des membres conservés, zones conservées et réservations futures.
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

      const parsed = scheduleDowngradeBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const requestHash = hashRequestPayload({
        restaurantId,
        targetPlanCode: parsed.data.targetPlanCode,
        retainMemberIds: [...parsed.data.retainMemberIds].sort(),
        retainZoneIds: [...parsed.data.retainZoneIds].sort(),
        clientAcknowledged: parsed.data.clientAcknowledged,
      });

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "billing:change")) {
            return { kind: "forbidden" as const };
          }

          const scheduled = await scheduleDowngradeInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            targetPlanCode: parsed.data.targetPlanCode,
            retainMemberIds: parsed.data.retainMemberIds,
            retainZoneIds: parsed.data.retainZoneIds,
            idempotencyKey,
            requestHash,
          });
          return { kind: "ok" as const, scheduled };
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

      return apiSuccess(outcome.scheduled.data, requestId, outcome.scheduled.httpStatus);
    });
  } catch (error) {
    if (error instanceof PlanChangeEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError(
      "POST /api/v1/restaurants/[id]/subscription/downgrade-request failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
