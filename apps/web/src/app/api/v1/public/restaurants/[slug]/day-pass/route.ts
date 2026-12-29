import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { listDayPassOffersForDateInTx } from "@/lib/daypass-engine";
import { withAppPool } from "@/lib/db-request";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { withTenantTransaction } from "@ros/db";
import { utcToLocalDateString } from "@ros/domain";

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
    const rawDate = url.searchParams.get("date")?.trim();
    const localDate =
      rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : utcToLocalDateString(new Date(), resolved.timezone);

    return await withAppPool(async (pool) => {
      const offers = await withTenantTransaction(
        pool,
        resolved.id,
        async (client) =>
          listDayPassOffersForDateInTx(client, resolved.id, localDate, {
            activeOnly: true,
          }),
        { readOnly: true },
      );
      const res = apiSuccess({ localDate, offers }, requestId);
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    logServerError(
      "GET /api/v1/public/restaurants/[slug]/day-pass failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
