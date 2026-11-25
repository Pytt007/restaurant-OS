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
import { resolveTenantActor } from "@/lib/rbac";
import { ReportsEngineError, shareSavedReportInTx } from "@/lib/reports-engine";
import { shareReportBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/[restaurantId]/reports/[reportId]/shares (L12 — REPORT-002, DEC-045)
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reportId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reportId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(reportId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = shareReportBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const share = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new ReportsEngineError(404, "NOT_FOUND", "Restaurant inaccessible ou introuvable.");
          }
          return shareSavedReportInTx(client, {
            restaurantId,
            actor,
            reportId,
            recipientMembershipId: parsed.data.recipientMembershipId,
            requestId,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ share }, requestId, 201);
    });
  } catch (error) {
    if (error instanceof ReportsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("POST /api/v1/restaurants/[id]/reports/[rid]/shares failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
