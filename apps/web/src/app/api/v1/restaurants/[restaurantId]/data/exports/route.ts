import { apiError, apiSuccess, apiValidationError, getRequestId } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolvePortabilityObjectStorage } from "@/lib/object-storage";
import {
  createExportJobInTx,
  listExportJobsInTx,
  requirePortabilityOwner,
  verifyOptionalOwnerPassword,
} from "@/lib/portability-engine";
import { mapPortabilityError, uuidParamSchema } from "@/lib/portability-route-helpers";
import { createExportJobBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidParamSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const storage = await resolvePortabilityObjectStorage();
      const data = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(client, restaurantId, authCtx.user.id, "data:export");
          return listExportJobsInTx(client, restaurantId, new Date(), storage);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "GET /data/exports");
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidParamSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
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

    const parsed = createExportJobBodySchema.safeParse(rawBody);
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
      const job = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(client, restaurantId, authCtx.user.id, "data:export");
          return createExportJobInTx(
            client,
            restaurantId,
            authCtx.user.id,
            parsed.data,
            new Date(),
            storage,
          );
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ job }, requestId, 201);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "POST /data/exports");
  }
}
