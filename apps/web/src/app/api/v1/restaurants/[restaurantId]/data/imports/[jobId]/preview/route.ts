import { apiError, apiSuccess, apiValidationError, getRequestId } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { previewImportJobInTx, requirePortabilityOwner } from "@/lib/portability-engine";
import { mapPortabilityError, uuidParamSchema } from "@/lib/portability-route-helpers";
import { previewImportJobBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";

export async function POST(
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

    let rawBody: unknown = undefined;
    const text = await request.text();
    if (text.trim().length > 0) {
      try {
        rawBody = JSON.parse(text);
      } catch {
        return apiError(400, "INVALID_INPUT", "Corps JSON invalide.", requestId);
      }
    }

    const parsed = previewImportJobBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const job = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(client, restaurantId, authCtx.user.id, "data:import");
          return previewImportJobInTx(client, restaurantId, jobId, authCtx.user.id, parsed.data);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ job }, requestId);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "POST /data/imports/[jobId]/preview");
  }
}
