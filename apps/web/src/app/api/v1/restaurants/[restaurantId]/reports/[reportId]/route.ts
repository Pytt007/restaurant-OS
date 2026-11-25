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
import {
  ReportsEngineError,
  getSavedReportInTx,
  updateSavedReportInTx,
} from "@/lib/reports-engine";
import { updateSavedReportBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/[restaurantId]/reports/[reportId]
 */
export async function GET(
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

      const report = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new ReportsEngineError(404, "NOT_FOUND", "Restaurant inaccessible ou introuvable.");
          }
          return getSavedReportInTx(client, { restaurantId, actor, reportId });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ report }, requestId);
    });
  } catch (error) {
    if (error instanceof ReportsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("GET /api/v1/restaurants/[id]/reports/[rid] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * PATCH /api/v1/restaurants/[restaurantId]/reports/[reportId] (L12 — REPORT-003/004)
 */
export async function PATCH(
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

      const parsed = updateSavedReportBodySchema.safeParse(parsedJson.body);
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
          return updateSavedReportInTx(client, {
            restaurantId,
            actor,
            reportId,
            title: parsed.data.title,
            config: parsed.data.config,
            expectedVersion: parsed.data.expectedVersion,
            requestId,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ report }, requestId);
    });
  } catch (error) {
    if (error instanceof ReportsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("PATCH /api/v1/restaurants/[id]/reports/[rid] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
