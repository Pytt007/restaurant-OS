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
import { isLocalEmailSimulatorAllowed } from "@/lib/email-provider";
import {
  NotificationEngineError,
  scheduleUniqueReminderInTx,
} from "@/lib/notification-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { scheduleReminderBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reservationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reservationId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(reservationId).success
    ) {
      return apiError(
        400,
        "INVALID_INPUT",
        "Identifiant de restaurant ou de réservation invalide.",
        requestId,
      );
    }

    const parsedBody = await parseJsonBody(request, requestId);
    if (!parsedBody.ok) return parsedBody.response;

    const validated = scheduleReminderBodySchema.safeParse(parsedBody.body ?? {});
    if (!validated.success) {
      return apiValidationError(validated.error, requestId);
    }

    // nowOverrideIso n'est honoré qu'en local|test pour la testabilité déterministe
    const nowUtc =
      validated.data.nowOverrideIso && isLocalEmailSimulatorAllowed()
        ? new Date(validated.data.nowOverrideIso)
        : new Date();

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const outcome = await withTenantTransaction(pool, restaurantId, async (client) => {
        const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
        if (!actor) return { kind: "not_found" as const };
        if (
          !actor.isPrimaryOwner &&
          !actorHasPermission(actor, "schedule:write") &&
          !actorHasPermission(actor, "reservation:update")
        ) {
          return { kind: "forbidden" as const };
        }

        const scheduled = await scheduleUniqueReminderInTx(client, {
          restaurantId,
          reservationId,
          channel: validated.data.channel,
          explicitImportOptIn: validated.data.explicitImportOptIn,
          nowUtc,
        });
        return { kind: "ok" as const, scheduled };
      });

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Restaurant introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(
          403,
          "FORBIDDEN",
          "Permission schedule:write, reservation:update ou rôle propriétaire requise.",
          requestId,
        );
      }

      return apiSuccess(outcome.scheduled.data, requestId, outcome.scheduled.httpStatus);
    });
  } catch (err) {
    if (err instanceof NotificationEngineError) {
      return apiError(err.status, err.code, err.message, requestId);
    }
    logServerError(
      "Erreur POST /api/v1/restaurants/[restaurantId]/notifications/reminders/[reservationId]/schedule",
      requestId,
      err,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
