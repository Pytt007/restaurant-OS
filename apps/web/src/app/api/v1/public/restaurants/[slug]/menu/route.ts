import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import { loadPublicDigitalMenuInTx } from "@/lib/digital-menu-engine";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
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

    return await withAppPool(async (pool) => {
      const data = await withTenantTransaction(
        pool,
        resolved.id,
        async (client) => loadPublicDigitalMenuInTx(client, resolved.id),
        { readOnly: true },
      );
      if (!data) {
        return apiError(404, "NOT_FOUND", "Carte introuvable.", requestId);
      }
      const res = apiSuccess(data, requestId);
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    logServerError("GET /api/v1/public/restaurants/[slug]/menu failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
