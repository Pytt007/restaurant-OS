import { apiError, apiSuccess, apiValidationError, getRequestId } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolvePortabilityObjectStorage } from "@/lib/object-storage";
import {
  createExportDownloadLinkInTx,
  requirePortabilityOwner,
  verifyOptionalOwnerPassword,
} from "@/lib/portability-engine";
import { mapPortabilityError, uuidParamSchema } from "@/lib/portability-route-helpers";
import { createExportDownloadLinkBodySchema } from "@ros/contracts";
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

    const parsed = createExportDownloadLinkBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      await verifyOptionalOwnerPassword(pool, authCtx.user.id, parsed.data?.currentPassword);

      const storage = await resolvePortabilityObjectStorage();
      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(
            client,
            restaurantId,
            authCtx.user.id,
            "data:export:download",
          );
          return createExportDownloadLinkInTx(
            client,
            restaurantId,
            jobId,
            authCtx.user.id,
            new Date(),
            storage,
          );
        },
        { userId: authCtx.user.id },
      );

      if (!outcome.ok) {
        return apiError(outcome.status, outcome.code, outcome.message, requestId);
      }
      return apiSuccess(outcome.link, requestId);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "POST /data/exports/[jobId]/download-link");
  }
}
