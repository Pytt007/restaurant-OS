import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { ReportsEngineError, copySavedReportInTx } from "@/lib/reports-engine";
import { copySavedReportBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/[restaurantId]/reports/[reportId]/copy (L12 — REPORT-004, DEC-047)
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

      const rawText = await request.text();
      let body: unknown = {};
      if (rawText.trim().length > 0) {
        try {
          body = JSON.parse(rawText);
        } catch {
          return apiError(400, "INVALID_INPUT", "Corps JSON invalide.", requestId);
        }
      }

      const parsed = copySavedReportBodySchema.safeParse(body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const report = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new ReportsEngineError(404, "NOT_FOUND", "Restaurant inaccessible ou introuvable.");
          }
          return copySavedReportInTx(client, {
            restaurantId,
            actor,
            reportId,
            title: parsed.data.title,
            requestId,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ report }, requestId, 201);
    });
  } catch (error) {
    if (error instanceof ReportsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("POST /api/v1/restaurants/[id]/reports/[rid]/copy failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
