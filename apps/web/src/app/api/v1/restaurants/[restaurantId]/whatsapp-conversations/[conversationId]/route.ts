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
import { resolveTenantActor } from "@/lib/rbac";
import {
  WhatsAppAiEngineError,
  getWhatsAppConversationThreadInTx,
  staffActOnWhatsAppConversation,
} from "@/lib/whatsapp-ai-engine";
import { staffWhatsAppConversationActionBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string; conversationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, conversationId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(conversationId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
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
            throw new WhatsAppAiEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return getWhatsAppConversationThreadInTx(client, restaurantId, conversationId, actor);
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof WhatsAppAiEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "GET /api/v1/restaurants/[restaurantId]/whatsapp-conversations/[conversationId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; conversationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, conversationId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(conversationId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = staffWhatsAppConversationActionBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const data = await staffActOnWhatsAppConversation({
        pool,
        restaurantId,
        conversationId,
        userId: authCtx.user.id,
        resolveActor: (client) => resolveTenantActor(client, restaurantId, authCtx.user.id),
        body: parsed.data,
      });

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof WhatsAppAiEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/restaurants/[restaurantId]/whatsapp-conversations/[conversationId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
