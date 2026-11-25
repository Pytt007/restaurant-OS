import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import {
  commitImportJobInTx,
  requirePortabilityOwner,
  verifyOptionalOwnerPassword,
} from "@/lib/portability-engine";
import { mapPortabilityError, uuidParamSchema } from "@/lib/portability-route-helpers";
import { hashRequestPayload, readRequiredIdempotencyKey } from "@/lib/reservation-engine";
import { commitImportJobBodySchema } from "@ros/contracts";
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

    const idempotencyKey = readRequiredIdempotencyKey(request);
    if (!idempotencyKey) {
      return apiError(
        400,
        "INVALID_INPUT",
        "En-tête Idempotency-Key obligatoire (4 à 128 caractères) pour confirmer un import (DEC-086).",
        requestId,
      );
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = commitImportJobBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      await verifyOptionalOwnerPassword(pool, authCtx.user.id, parsed.data.currentPassword);

      const requestHash = hashRequestPayload({
        jobId,
        previewVersion: parsed.data.previewVersion,
        selectedRowNumbers: [...parsed.data.selectedRowNumbers].sort((a, b) => a - b),
      });

      const result = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(
            client,
            restaurantId,
            authCtx.user.id,
            "data:import:commit",
          );
          return commitImportJobInTx(client, {
            restaurantId,
            jobId,
            actorUserId: authCtx.user.id,
            idempotencyKey,
            requestHash,
            body: parsed.data,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess(result, requestId);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "POST /data/imports/[jobId]/commit");
  }
}
