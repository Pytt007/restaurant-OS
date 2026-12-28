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
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  WhatsAppAiEngineError,
  processInboundWhatsAppOrSandboxMessage,
} from "@/lib/whatsapp-ai-engine";
import { simulateWhatsAppAiChatBodySchema } from "@ros/contracts";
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
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = simulateWhatsAppAiChatBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      // Vérifie d'abord que l'utilisateur appartient bien au restaurant
      await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          if (
            !actor.isPrimaryOwner &&
            !actorHasPermission(actor, "reservation:read") &&
            !actorHasPermission(actor, "dashboard:read")
          ) {
            throw new WhatsAppAiEngineError(403, "FORBIDDEN", "Droits insuffisants.");
          }
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      const outcome = await processInboundWhatsAppOrSandboxMessage(pool, {
        restaurantId,
        channelSource: "sandbox",
        fromPhoneE164: parsed.data.guestPhone?.trim() || "+2250700000000",
        guestName: parsed.data.guestName ?? null,
        bodyText: parsed.data.message,
        resetConversation: parsed.data.resetConversation,
        actorUserId: authCtx.user.id,
      });

      return apiSuccess(outcome, requestId);
    });
  } catch (error) {
    if (error instanceof WhatsAppAiEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/restaurants/[restaurantId]/whatsapp-sandbox failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
