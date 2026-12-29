import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import {
  DayPassEngineError,
  deleteDayPassOfferInTx,
  updateDayPassOfferInTx,
} from "@/lib/daypass-engine";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { patchDayPassOfferBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; offerId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, offerId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(offerId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = patchDayPassOfferBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new DayPassEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          await updateDayPassOfferInTx(client, restaurantId, offerId, actor, parsed.data);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ updated: true }, requestId);
    });
  } catch (error) {
    if (error instanceof DayPassEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "PATCH /api/v1/restaurants/[restaurantId]/day-pass/[offerId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ restaurantId: string; offerId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, offerId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(offerId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new DayPassEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          await deleteDayPassOfferInTx(client, restaurantId, offerId, actor);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ deleted: true }, requestId);
    });
  } catch (error) {
    if (error instanceof DayPassEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "DELETE /api/v1/restaurants/[restaurantId]/day-pass/[offerId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
