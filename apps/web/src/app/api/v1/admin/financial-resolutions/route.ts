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
  listAdminFinancialResolutionsInTx,
  openFinancialResolutionInTx,
} from "@/lib/plan-change-engine";
import { openFinancialResolutionBodySchema } from "@ros/contracts";
import { withSaasAdminTransaction } from "@ros/db";

/**
 * GET /api/v1/admin/financial-resolutions (L09 — Super Administration Financière SaaS)
 * Strictement réservé aux administrateurs actifs de `saas_admins`.
 */
export async function GET(request: Request) {
  const requestId = getRequestId(request);
  try {
    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const adminCheck = await pool.query<{ user_id: string }>(
        `SELECT user_id FROM saas_admins WHERE user_id = $1 AND status = 'active'`,
        [authCtx.user.id],
      );
      if (adminCheck.rowCount === 0) {
        return apiError(
          403,
          "FORBIDDEN",
          "Accès réservé à la Super Administration Financière SaaS.",
          requestId,
        );
      }

      const data = await withSaasAdminTransaction(pool, authCtx.user.id, async (client) => {
        return listAdminFinancialResolutionsInTx(client);
      });

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof PlanChangeEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError("GET /api/v1/admin/financial-resolutions failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * POST /api/v1/admin/financial-resolutions (L09 — Ouverture dossier financier SaaS)
 * Strictement réservé aux administrateurs actifs de `saas_admins`.
 */
export async function POST(request: Request) {
  const requestId = getRequestId(request);
  try {
    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const adminCheck = await pool.query<{ user_id: string }>(
        `SELECT user_id FROM saas_admins WHERE user_id = $1 AND status = 'active'`,
        [authCtx.user.id],
      );
      if (adminCheck.rowCount === 0) {
        return apiError(
          403,
          "FORBIDDEN",
          "Accès réservé à la Super Administration Financière SaaS.",
          requestId,
        );
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = openFinancialResolutionBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const resolution = await withSaasAdminTransaction(
        pool,
        authCtx.user.id,
        async (client) => {
          return openFinancialResolutionInTx(client, {
            adminUserId: authCtx.user.id,
            restaurantId: parsed.data.restaurantId,
            caseType: parsed.data.caseType,
            justification: parsed.data.justification,
            relatedCycles: parsed.data.relatedCycles,
          });
        },
        { tenantId: parsed.data.restaurantId },
      );

      return apiSuccess({ resolution }, requestId, 201);
    });
  } catch (error) {
    if (error instanceof PlanChangeEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError("POST /api/v1/admin/financial-resolutions failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
