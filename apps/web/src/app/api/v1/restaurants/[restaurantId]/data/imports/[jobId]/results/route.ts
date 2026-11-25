import { apiError, apiSuccess, getRequestId } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { listImportResultsInTx, requirePortabilityOwner } from "@/lib/portability-engine";
import { mapPortabilityError, uuidParamSchema } from "@/lib/portability-route-helpers";
import { withTenantTransaction } from "@ros/db";

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string; jobId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, jobId } = await context.params;
    if (
      !uuidParamSchema.safeParse(restaurantId).success ||
      !uuidParamSchema.safeParse(jobId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    const url = new URL(request.url);
    const cursorRaw = url.searchParams.get("cursor");
    const limitRaw = url.searchParams.get("limit");
    const cursorRowNumber = cursorRaw ? Number(cursorRaw) : 0;
    const limit = limitRaw ? Number(limitRaw) : 50;

    if (!Number.isInteger(cursorRowNumber) || cursorRowNumber < 0) {
      return apiError(400, "INVALID_INPUT", "Paramètre cursor invalide.", requestId);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      return apiError(400, "INVALID_INPUT", "Paramètre limit invalide (1..200).", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const page = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(client, restaurantId, authCtx.user.id, "data:import");
          return listImportResultsInTx(client, restaurantId, jobId, {
            cursorRowNumber,
            limit,
          });
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      return apiSuccess(page, requestId);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "GET /data/imports/[jobId]/results");
  }
}
