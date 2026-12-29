import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import {
  SmartReviewsEngineError,
  loadPublicReviewFormInfoInTx,
  submitPublicGuestReviewInTx,
} from "@/lib/smart-reviews-engine";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { submitPublicGuestReviewBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug } = await context.params;
    const resolved = await loadPublicRestaurantBySlug(slug);
    if (!resolved) {
      return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
    }

    const url = new URL(request.url);
    const ref = url.searchParams.get("ref");

    return await withAppPool(async (pool) => {
      const data = await withTenantTransaction(
        pool,
        resolved.id,
        async (client) => loadPublicReviewFormInfoInTx(client, resolved.id, ref),
        { readOnly: true },
      );
      if (!data) {
        return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
      }
      const res = apiSuccess(data, requestId);
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    logServerError("GET /api/v1/public/restaurants/[slug]/reviews failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug } = await context.params;
    const resolved = await loadPublicRestaurantBySlug(slug);
    if (!resolved) {
      return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = submitPublicGuestReviewBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const result = await withTenantTransaction(pool, resolved.id, async (client) =>
        submitPublicGuestReviewInTx(client, resolved.id, parsed.data),
      );
      return apiSuccess(result, requestId, 201);
    });
  } catch (error) {
    if (error instanceof SmartReviewsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("POST /api/v1/public/restaurants/[slug]/reviews failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
