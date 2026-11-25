import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { loadNotificationsOverviewInTx } from "@/lib/notification-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { notificationsListQuerySchema } from "@ros/contracts";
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
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
    }

    const url = new URL(request.url);
    const parsedQuery = notificationsListQuerySchema.safeParse({
      state: url.searchParams.get("state") || undefined,
      eventType: url.searchParams.get("eventType") || undefined,
      limit: url.searchParams.get("limit") || undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "dashboard:read")) {
            return { kind: "forbidden" as const };
          }

          const canProcess =
            actor.isPrimaryOwner || actorHasPermission(actor, "schedule:write");

          const data = await loadNotificationsOverviewInTx(client, {
            restaurantId,
            stateFilter: parsedQuery.data.state,
            eventTypeFilter: parsedQuery.data.eventType,
            limit: parsedQuery.data.limit,
            canProcessOutbox: canProcess,
            canScheduleReminders: canProcess,
          });
          if (!data) return { kind: "not_found" as const };
          return { kind: "ok" as const, data };
        },
        { readOnly: true },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Restaurant introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(
          403,
          "FORBIDDEN",
          "Permission dashboard:read requise pour consulter les notifications et rappels.",
          requestId,
        );
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (err) {
    logServerError("Erreur GET /api/v1/restaurants/[restaurantId]/notifications", requestId, err);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
