import {
  apiError,
  apiSuccess,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { FneEngineError, listAdminBillingDocumentsInTx } from "@/lib/fne-engine";
import { withSaasAdminTransaction } from "@ros/db";

const ALLOWED_STATUSES = new Set(["pending_fne_verification", "issued", "failed"]);

/**
 * GET /api/v1/admin/billing-documents
 * Liste les reçus & factures FNE DGI pour la Super Administration SaaS.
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

      const url = new URL(request.url);
      const rawStatus = url.searchParams.get("status")?.trim();
      const status =
        rawStatus && ALLOWED_STATUSES.has(rawStatus)
          ? (rawStatus as "pending_fne_verification" | "issued" | "failed")
          : undefined;
      const limitParam = Number(url.searchParams.get("limit") ?? "50");
      const limit = Number.isFinite(limitParam) ? limitParam : 50;

      const data = await withSaasAdminTransaction(pool, authCtx.user.id, async (client) => {
        return listAdminBillingDocumentsInTx(client, { status, limit });
      });

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof FneEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError("GET /api/v1/admin/billing-documents failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
