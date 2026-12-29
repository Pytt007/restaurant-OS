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
  SmartReviewsEngineError,
  performStaffReviewAction,
} from "@/lib/smart-reviews-engine";
import { staffReviewActionBodySchema } from "@ros/contracts";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reviewId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reviewId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(reviewId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiant invalide.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = staffReviewActionBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const result = await performStaffReviewAction(pool, {
        restaurantId,
        reviewId,
        userId: authCtx.user.id,
        body: parsed.data,
      });

      return apiSuccess(result, requestId);
    });
  } catch (error) {
    if (error instanceof SmartReviewsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/restaurants/[restaurantId]/reviews/[reviewId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
