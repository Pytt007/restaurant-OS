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
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import { resolveTenantActor } from "@/lib/rbac";
import {
  WaitlistEngineError,
  convertWaitlistEntryToReservationInTx,
} from "@/lib/waitlist-engine";
import { convertWaitlistBodySchema } from "@ros/contracts";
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

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = convertWaitlistBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const result = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new WaitlistEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return convertWaitlistEntryToReservationInTx(client, {
            restaurantId,
            actor,
            entryId,
            startsAtIso: parsed.data.startsAt,
            preferredTableId: parsed.data.preferredTableId,
          });
        },
        { userId: authCtx.user.id },
      );

      await flushLiveEmailOutboxBestEffort(pool, restaurantId);
      return apiSuccess(result, requestId);
    });
  } catch (error) {
    if (error instanceof WaitlistEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/restaurants/[restaurantId]/waitlist/[entryId]/convert failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
