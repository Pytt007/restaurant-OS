import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { AuditEngineError, listPremiumAuditEventsInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { auditQuerySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/[restaurantId]/audit (L12 — AUDIT-001..002, DEC-041/051/073)
 * Exige `audit:read` + formule Premium (`activityDashboardAndAuditLog`).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
    }

    const url = new URL(request.url);
    const parsedQuery = auditQuerySchema.safeParse({
      family: url.searchParams.get("family") ?? undefined,
      actorUserId: url.searchParams.get("actorUserId") ?? undefined,
      dateFrom: url.searchParams.get("dateFrom") ?? undefined,
      dateTo: url.searchParams.get("dateTo") ?? undefined,
      cursor: url.searchParams.get("cursor") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const data = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new AuditEngineError(404, "NOT_FOUND", "Restaurant inaccessible ou introuvable.");
          }
          return listPremiumAuditEventsInTx(client, {
            restaurantId,
            actor,
            family: parsedQuery.data.family,
            actorUserId: parsedQuery.data.actorUserId,
            dateFrom: parsedQuery.data.dateFrom,
            dateTo: parsedQuery.data.dateTo,
            cursor: parsedQuery.data.cursor,
            limit: parsedQuery.data.limit,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof AuditEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("GET /api/v1/restaurants/[id]/audit failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
