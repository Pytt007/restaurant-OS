import { apiError, apiSuccess, getRequestId } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolvePortabilityObjectStorage } from "@/lib/object-storage";
import { getExportJobInTx, requirePortabilityOwner } from "@/lib/portability-engine";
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

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const storage = await resolvePortabilityObjectStorage();
      const job = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(client, restaurantId, authCtx.user.id, "data:export");
          return getExportJobInTx(client, restaurantId, jobId, new Date(), storage);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ job }, requestId);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "GET /data/exports/[jobId]");
  }
}
