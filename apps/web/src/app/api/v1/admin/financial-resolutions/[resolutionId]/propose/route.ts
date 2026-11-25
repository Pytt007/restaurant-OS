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
  proposeFinancialResolutionInTx,
} from "@/lib/plan-change-engine";
import { proposeFinancialResolutionBodySchema } from "@ros/contracts";
import { withSaasAdminTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/admin/financial-resolutions/{resolutionId}/propose (L09 — DEC-028, DEC-049, DEC-058, DEC-059)
 * Documente une proposition sans jamais marquer payé ni appliquer sans l'accord du propriétaire.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ resolutionId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { resolutionId } = await context.params;
    if (!uuidSchema.safeParse(resolutionId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de dossier invalide.", requestId);
    }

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

      const parsed = proposeFinancialResolutionBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const targetTenantId = await withSaasAdminTransaction(pool, authCtx.user.id, async (client) => {
        const res = await client.query<{ restaurant_id: string }>(
          `SELECT restaurant_id FROM financial_resolutions WHERE id = $1 LIMIT 1`,
          [resolutionId],
        );
        return res.rows[0]?.restaurant_id ?? null;
      });
      if (!targetTenantId) {
        return apiError(404, "NOT_FOUND", "Dossier de résolution financière introuvable.", requestId);
      }

      const resolution = await withSaasAdminTransaction(
        pool,
        authCtx.user.id,
        async (client) => {
          return proposeFinancialResolutionInTx(client, {
            adminUserId: authCtx.user.id,
            resolutionId,
            actionKind: parsed.data.actionKind,
            targetPlanCode: parsed.data.targetPlanCode,
            summary: parsed.data.summary,
          });
        },
        { tenantId: targetTenantId },
      );

      return apiSuccess({ resolution }, requestId);
    });
  } catch (error) {
    if (error instanceof PlanChangeEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError(
      "POST /api/v1/admin/financial-resolutions/[id]/propose failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
