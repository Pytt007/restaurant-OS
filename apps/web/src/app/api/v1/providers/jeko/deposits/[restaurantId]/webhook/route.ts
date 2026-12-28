import {
  MAX_JSON_BODY_BYTES,
  apiError,
  apiSuccess,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import {
  DepositEngineError,
  processRestaurantDepositJekoWebhook,
} from "@/lib/deposit-engine";
import { JekoProductionBlockedError } from "@ros/providers";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/providers/jeko/deposits/{restaurantId}/webhook
 * Webhook dédié au compte Jèko marchand du restaurant :
 * - Vérifie la signature HMAC-SHA256 temps constant avec le secret du restaurant
 * - Réconcilie côté serveur via GET /partner_api/payment_requests/{id}
 * - Confirme automatiquement la réservation `pending` -> `confirmed` et envoie le reçu d'acompte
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

    const signatureHeader =
      request.headers.get("jeko-signature") ?? request.headers.get("x-jeko-signature");
    const eventHeader = request.headers.get("jeko-event");

    return await withAppPool(async (pool) => {
      const outcome = await processRestaurantDepositJekoWebhook({
        pool,
        restaurantId,
        rawBody,
        signatureHeader,
        eventHeader,
      });
      return apiSuccess(outcome, requestId);
    });
  } catch (error) {
    if (error instanceof DepositEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    if (error instanceof JekoProductionBlockedError) {
      return apiError(503, "PROVIDER_UNAVAILABLE", error.message, requestId);
    }
    logServerError(
      "POST /api/v1/providers/jeko/deposits/[restaurantId]/webhook failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
