import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { BillingEngineError, processJekoWebhook } from "@/lib/billing-engine";
import { withAppPool } from "@/lib/db-request";
import { JekoProductionBlockedError } from "@ros/providers";

/**
 * POST /api/v1/providers/jeko/webhook (04_Contrats_API §F, 08_Paiement §2.7, PAY-001..003)
 * - Lit le CORPS BRUT exact (`request.text()`) avant tout parsing JSON.
 * - Vérifie la signature HMAC-SHA256 en temps constant (`x-jeko-signature`).
 * - Aucun secret ni charge brute sensible n'est journalisé.
 * - Déduplication atomique (`UNIQUE(provider, external_event_id)`), réconciliation GET serveur,
 *   protection contre le désordre et imputation unique du cycle d'abonnement.
 */
export async function POST(request: Request) {
  const requestId = getRequestId(request);
  try {
    const rawBody = await request.text();
    const signatureHeader = request.headers.get("x-jeko-signature");
    const timestampHeader = request.headers.get("x-jeko-timestamp");

    return await withAppPool(async (pool) => {
      const result = await processJekoWebhook({
        pool,
        rawBody,
        signatureHeader,
        timestampHeader,
      });

      if (result.error) {
        return apiError(result.httpStatus, result.error.code, result.error.message, requestId);
      }
      return apiSuccess(result.data, requestId, result.httpStatus);
    });
  } catch (error) {
    if (error instanceof BillingEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    if (error instanceof JekoProductionBlockedError) {
      return apiError(503, "PROVIDER_UNAVAILABLE", error.message, requestId);
    }
    logServerError("POST /api/v1/providers/jeko/webhook failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
