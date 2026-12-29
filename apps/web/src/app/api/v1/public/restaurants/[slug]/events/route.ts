import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import { listPublicUpcomingEventsInTx } from "@/lib/events-engine";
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
      const events = await withTenantTransaction(
        pool,
        resolved.id,
        async (client) => listPublicUpcomingEventsInTx(client, resolved.id),
        { readOnly: true },
      );
      const res = apiSuccess({ events }, requestId);
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    logServerError("GET /api/v1/public/restaurants/[slug]/events failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
