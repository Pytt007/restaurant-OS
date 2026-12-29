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
  DigitalMenuEngineError,
  getStaffDigitalMenuOverviewInTx,
  updateDigitalMenuSettingsInTx,
} from "@/lib/digital-menu-engine";
import { resolveTenantActor } from "@/lib/rbac";
import { putDigitalMenuSettingsBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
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
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new DigitalMenuEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return getStaffDigitalMenuOverviewInTx(client, restaurantId, actor);
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof DigitalMenuEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("GET /api/v1/restaurants/[restaurantId]/menu failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = putDigitalMenuSettingsBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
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
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new DigitalMenuEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return updateDigitalMenuSettingsInTx(client, restaurantId, actor, parsed.data);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof DigitalMenuEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("PUT /api/v1/restaurants/[restaurantId]/menu failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
