import {
  isActiveSaasAdmin,
  listAdminOrganizationsInTx,
} from "@/lib/admin-supervision-engine";
import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { adminListQuerySchema } from "@ros/contracts";
import { withSaasAdminTransaction } from "@ros/db";

/**
 * GET /api/v1/admin/organizations (L12 — Super Administration Opérationnelle lecture seule, 04_Contrats §H)
 * Strictement réservé aux administrateurs actifs de `saas_admins`.
 */
export async function GET(request: Request) {
  const requestId = getRequestId(request);
  try {
    const url = new URL(request.url);
    const parsedQuery = adminListQuerySchema.safeParse({
      search: url.searchParams.get("search") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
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

      const isAdmin = await isActiveSaasAdmin(pool, authCtx.user.id);
      if (!isAdmin) {
        return apiError(
          403,
          "FORBIDDEN",
          "Accès réservé aux administrateurs actifs de la Super Administration SaaS.",
          requestId,
        );
      }

      const data = await withSaasAdminTransaction(pool, authCtx.user.id, async (client) => {
        return listAdminOrganizationsInTx(client, parsedQuery.data);
      });

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    logServerError("GET /api/v1/admin/organizations failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
