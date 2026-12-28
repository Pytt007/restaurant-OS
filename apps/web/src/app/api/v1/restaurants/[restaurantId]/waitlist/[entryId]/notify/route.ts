import {
  apiError,
  apiSuccess,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import { resolveTenantActor } from "@/lib/rbac";
import {
  WaitlistEngineError,
  notifyWaitlistEntryInTx,
} from "@/lib/waitlist-engine";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; entryId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, entryId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(entryId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const entry = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new WaitlistEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return notifyWaitlistEntryInTx(client, {
            restaurantId,
            actor,
            entryId,
          });
        },
        { userId: authCtx.user.id },
      );

      await flushLiveEmailOutboxBestEffort(pool, restaurantId);
      return apiSuccess({ entry }, requestId);
    });
  } catch (error) {
    if (error instanceof WaitlistEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/restaurants/[restaurantId]/waitlist/[entryId]/notify failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
