import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { ReportsEngineError, revokeReportShareInTx } from "@/lib/reports-engine";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * DELETE /api/v1/restaurants/[restaurantId]/reports/[reportId]/shares/[shareId] (L12 — DEC-050)
 */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reportId: string; shareId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reportId, shareId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(reportId).success ||
      !uuidSchema.safeParse(shareId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const result = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new ReportsEngineError(404, "NOT_FOUND", "Restaurant inaccessible ou introuvable.");
          }
          return revokeReportShareInTx(client, {
            restaurantId,
            actor,
            reportId,
            shareId,
            requestId,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess(result, requestId);
    });
  } catch (error) {
    if (error instanceof ReportsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "DELETE /api/v1/restaurants/[id]/reports/[rid]/shares/[sid] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
