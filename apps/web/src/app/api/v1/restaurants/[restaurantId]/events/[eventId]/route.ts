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
  EventsEngineError,
  deleteRestaurantEventInTx,
  updateRestaurantEventInTx,
} from "@/lib/events-engine";
import { resolveTenantActor } from "@/lib/rbac";
import { patchRestaurantEventBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; eventId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, eventId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(eventId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = patchRestaurantEventBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const event = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new EventsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return updateRestaurantEventInTx(client, restaurantId, eventId, actor, parsed.data);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ event }, requestId);
    });
  } catch (error) {
    if (error instanceof EventsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "PATCH /api/v1/restaurants/[restaurantId]/events/[eventId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ restaurantId: string; eventId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, eventId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(eventId).success) {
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
            throw new EventsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          await deleteRestaurantEventInTx(client, restaurantId, eventId, actor);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ deleted: true }, requestId);
    });
  } catch (error) {
    if (error instanceof EventsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "DELETE /api/v1/restaurants/[restaurantId]/events/[eventId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
