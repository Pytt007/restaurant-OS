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
  createImportJobInTx,
  listImportJobsInTx,
  requirePortabilityOwner,
} from "@/lib/portability-engine";
import { mapPortabilityError, uuidParamSchema } from "@/lib/portability-route-helpers";
import { createImportJobBodySchema } from "@ros/contracts";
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

      const data = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(client, restaurantId, authCtx.user.id, "data:import");
          return listImportJobsInTx(client, restaurantId);
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "GET /data/imports");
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

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = createImportJobBodySchema.safeParse(parsedJson.body);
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
          return createImportJobInTx(client, restaurantId, authCtx.user.id, parsed.data);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ job }, requestId, 201);
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "POST /data/imports");
  }
}
