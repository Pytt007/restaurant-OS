import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import {
  isLocalhostOriginAllowedInEnv,
  loadPublicRestaurantBySlug,
} from "@/lib/widget-cors";
import { buildWidgetFrameAncestorsDirective, isWidgetEnabledForPlan } from "@ros/domain";

/**
 * GET /api/v1/public/restaurants/{slug}/widget-policy
 * Endpoint technique minimal (zéro PII, zéro ID interne) utilisé par le middleware CSP
 * pour calculer dynamiquement `Content-Security-Policy: frame-ancestors` par établissement.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug } = await context.params;
    const ctx = await loadPublicRestaurantBySlug(slug);
    if (!ctx) {
      return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
    }

    const widgetEnabled = isWidgetEnabledForPlan(ctx.planCode);
    const frameAncestors = buildWidgetFrameAncestorsDirective(
      ctx.planCode,
      ctx.widgetAllowedOrigins,
      { allowLocalhost: isLocalhostOriginAllowedInEnv() },
    );

    const response = apiSuccess(
      {
        widgetEnabled,
        frameAncestors,
      },
      requestId,
    );
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    logServerError("GET /api/v1/public/restaurants/[slug]/widget-policy failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
