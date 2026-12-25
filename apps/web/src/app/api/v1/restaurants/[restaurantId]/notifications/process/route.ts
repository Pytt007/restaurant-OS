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
  EmailProviderProductionBlockedError,
  getActiveEmailProvider,
} from "@/lib/email-provider";
import { processDueNotificationOutbox } from "@/lib/notification-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { processNotificationsBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
    }

    const parsedBody = await parseJsonBody(request, requestId);
    if (!parsedBody.ok) return parsedBody.response;

    const validated = processNotificationsBodySchema.safeParse(parsedBody.body ?? {});
    if (!validated.success) {
      return apiValidationError(validated.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const authz = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actor.isPrimaryOwner && !actorHasPermission(actor, "schedule:write")) {
            return { kind: "forbidden" as const };
          }
          return { kind: "ok" as const };
        },
        { readOnly: true },
      );

      if (authz.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Restaurant introuvable.", requestId);
      }
      if (authz.kind === "forbidden") {
        return apiError(
          403,
          "FORBIDDEN",
          "Permission schedule:write ou rôle propriétaire requis pour déclencher le traitement outbox local.",
          requestId,
        );
      }

      // Contrôle fail-closed 503 : simulateur local en local/test ou Brevo authentifié en staging/prod
      let emailProvider;
      try {
        emailProvider = getActiveEmailProvider();
      } catch (err) {
        if (err instanceof EmailProviderProductionBlockedError) {
          return apiError(503, "PROVIDER_UNAVAILABLE", err.message, requestId);
        }
        throw err;
      }

      const nowUtc =
        validated.data.nowOverrideIso && emailProvider.isSimulator
          ? new Date(validated.data.nowOverrideIso)
          : new Date();

      const result = await processDueNotificationOutbox(pool, {
        restaurantId,
        limit: validated.data.limit,
        mode: validated.data.mode,
        outboxId: validated.data.outboxId,
        nowUtc,
        simulateOutcome: emailProvider.isSimulator ? validated.data.simulateOutcome : undefined,
        reconcileOutcome: emailProvider.isSimulator ? validated.data.reconcileOutcome : undefined,
        emailProvider,
      });

      return apiSuccess(result, requestId, 200);
    });
  } catch (err) {
    if (err instanceof EmailProviderProductionBlockedError) {
      return apiError(503, "PROVIDER_UNAVAILABLE", err.message, requestId);
    }
    logServerError(
      "Erreur POST /api/v1/restaurants/[restaurantId]/notifications/process",
      requestId,
      err,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
