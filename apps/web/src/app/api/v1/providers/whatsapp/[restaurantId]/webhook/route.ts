import {
  MAX_JSON_BODY_BYTES,
  apiError,
  apiSuccess,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import {
  WhatsAppAiEngineError,
  processRestaurantWhatsAppWebhookPost,
  verifyRestaurantWhatsAppWebhookChallenge,
} from "@/lib/whatsapp-ai-engine";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/providers/whatsapp/{restaurantId}/webhook
 * Vérification du challenge d'abonnement Meta Cloud API (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
    }

    const url = new URL(request.url);
    const mode = url.searchParams.get("hub.mode");
    const verifyToken = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");

    return await withAppPool(async (pool) => {
      const check = await verifyRestaurantWhatsAppWebhookChallenge({
        pool,
        restaurantId,
        mode,
        verifyToken,
        challenge,
      });

      if (!check.verified) {
        return apiError(403, "FORBIDDEN", "Jeton de vérification webhook invalide.", requestId);
      }

      return new Response(check.challenge, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    });
  } catch (error) {
    logServerError(
      "GET /api/v1/providers/whatsapp/[restaurantId]/webhook failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * POST /api/v1/providers/whatsapp/{restaurantId}/webhook
 * Réception des messages entrants Meta Cloud API authentifiés par `X-Hub-Signature-256` (HMAC-SHA256 temps constant).
 */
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

    const declaredLength = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_BODY_BYTES) {
      return apiError(413, "INVALID_INPUT", "Charge utile webhook trop volumineuse.", requestId);
    }

    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_JSON_BODY_BYTES) {
      return apiError(413, "INVALID_INPUT", "Charge utile webhook trop volumineuse.", requestId);
    }

    const signatureHeader = request.headers.get("x-hub-signature-256");

    return await withAppPool(async (pool) => {
      const outcome = await processRestaurantWhatsAppWebhookPost({
        pool,
        restaurantId,
        rawBody,
        signatureHeader,
      });
      return apiSuccess(outcome, requestId);
    });
  } catch (error) {
    if (error instanceof WhatsAppAiEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/providers/whatsapp/[restaurantId]/webhook failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
