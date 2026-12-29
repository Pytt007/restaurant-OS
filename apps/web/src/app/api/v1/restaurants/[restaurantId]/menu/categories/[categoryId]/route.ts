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
  deleteMenuCategoryInTx,
  updateMenuCategoryInTx,
} from "@/lib/digital-menu-engine";
import { resolveTenantActor } from "@/lib/rbac";
import { patchMenuCategoryBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; categoryId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, categoryId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(categoryId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = patchMenuCategoryBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const category = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new DigitalMenuEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return updateMenuCategoryInTx(client, restaurantId, categoryId, actor, parsed.data);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ category }, requestId);
    });
  } catch (error) {
    if (error instanceof DigitalMenuEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "PATCH /api/v1/restaurants/[restaurantId]/menu/categories/[categoryId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ restaurantId: string; categoryId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, categoryId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(categoryId).success) {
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
            throw new DigitalMenuEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          await deleteMenuCategoryInTx(client, restaurantId, categoryId, actor);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ deleted: true }, requestId);
    });
  } catch (error) {
    if (error instanceof DigitalMenuEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "DELETE /api/v1/restaurants/[restaurantId]/menu/categories/[categoryId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
