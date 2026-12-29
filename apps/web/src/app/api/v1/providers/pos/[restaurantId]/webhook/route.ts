import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import {
  PosSpendEngineError,
  processInboundPosWebhook,
} from "@/lib/pos-spend-engine";
import { posInboundWebhookPayloadSchema } from "@ros/contracts";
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

    const rawBody = await request.text();
    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(rawBody);
    } catch {
      return apiError(400, "INVALID_INPUT", "JSON webhook POS invalide.", requestId);
    }

    const parsed = posInboundWebhookPayloadSchema.safeParse(jsonBody);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    const signatureHeader = request.headers.get("x-pos-signature");

    return await withAppPool(async (pool) => {
      const result = await processInboundPosWebhook({
        pool,
        restaurantId,
        rawBody,
        signatureHeader,
        payload: parsed.data,
      });
      return apiSuccess(result, requestId);
    });
  } catch (error) {
    if (error instanceof PosSpendEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/providers/pos/[restaurantId]/webhook failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
