import { apiError, apiSuccess, apiValidationError, getRequestId, logServerError } from "@/lib/api-response";
import { loadRestaurantAvailabilitySnapshot } from "@/lib/availability-db";
import { withAppPool } from "@/lib/db-request";
import {
  applyPublicWidgetCors,
  handlePublicWidgetPreflight,
  loadPublicRestaurantBySlug,
} from "@/lib/widget-cors";
import { availabilityQuerySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { AVAILABILITY_POLICY_V42, computeAvailabilitySlots } from "@ros/domain";

/**
 * OPTIONS /api/v1/public/restaurants/{slug}/availability — preflight CORS widget strict.
 */
export async function OPTIONS(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  const { slug } = await context.params;
  return handlePublicWidgetPreflight(request, slug, "GET, OPTIONS", requestId);
}

/**
 * GET /api/v1/public/restaurants/{slug}/availability (04_Contrats_API.md §B — lecture seule L03/L05).
 * Ne révèle jamais les IDs internes de tables/combinaisons, l'équipe, le CRM ni les paramètres privés.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug } = await context.params;

    const url = new URL(request.url);
    const parsedQuery = availabilityQuerySchema.safeParse({
      date: url.searchParams.get("date") ?? "",
      partySize: url.searchParams.get("partySize") ?? "",
      serviceId: url.searchParams.get("serviceId") || undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
    }

    const resolved = await loadPublicRestaurantBySlug(slug);
    if (!resolved) {
      return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
    }

    return await withAppPool(async (pool) => {
      const nowUtc = new Date();
      const outcome = await withTenantTransaction(
        pool,
        resolved.id,
        async (client) => {
          const snapshot = await loadRestaurantAvailabilitySnapshot(
            client,
            resolved.id,
            parsedQuery.data.date,
          );
          if (!snapshot) return null;

          const pausedUntilDate = snapshot.restaurant.onlineBookingPausedUntil
            ? new Date(snapshot.restaurant.onlineBookingPausedUntil)
            : null;
          const onlineBookingPaused = Boolean(
            pausedUntilDate && pausedUntilDate.getTime() > nowUtc.getTime(),
          );

          const computed = computeAvailabilitySlots({
            localDate: parsedQuery.data.date,
            timeZone: snapshot.restaurant.timezone,
            partySize: parsedQuery.data.partySize,
            nowUtc,
            schedules: snapshot.schedules,
            exceptions: snapshot.exceptions,
            tables: snapshot.tables,
            combinations: snapshot.combinations,
            activeBlocks: snapshot.activeBlocks,
            serviceId: parsedQuery.data.serviceId,
            onlineBookingPausedUntilUtc: pausedUntilDate,
          });

          return {
            computed,
            onlineBookingPaused,
            onlineBookingPausedUntil: onlineBookingPaused
              ? snapshot.restaurant.onlineBookingPausedUntil
              : null,
          };
        },
        { readOnly: true },
      );

      if (!outcome) {
        return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
      }

      const { computed, onlineBookingPaused, onlineBookingPausedUntil } = outcome;

      // Réponse publique minimisée : jamais d'IDs de tables ou de combinaisons exposés au client
      const response = apiSuccess(
        {
          slug: resolved.slug,
          restaurantName: resolved.name,
          timezone: resolved.timezone,
          date: parsedQuery.data.date,
          partySize: parsedQuery.data.partySize,
          onlineBookingPaused,
          onlineBookingPausedUntil,
          policy: {
            slotStepMinutes: AVAILABILITY_POLICY_V42.slotStepMinutes,
            bookingHorizonDays: AVAILABILITY_POLICY_V42.bookingHorizonDays,
            minNoticeMinutes: AVAILABILITY_POLICY_V42.minNoticeMinutes,
          },
          withinBookingWindow: computed.withinBookingWindow,
          reasonIfOutsideWindow: computed.reasonIfOutsideWindow,
          slots: computed.slots.map((s) => ({
            serviceId: s.serviceId,
            serviceName: s.serviceName,
            startsAt: s.startsAt,
            endsAt: s.endsAt,
            durationMinutes: s.durationMinutes,
            available: s.available,
          })),
        },
        requestId,
      );
      response.headers.set("Cache-Control", "no-store");
      return applyPublicWidgetCors(response, request, resolved, "GET, OPTIONS");
    });
  } catch (error) {
    logServerError("GET /api/v1/public/restaurants/[slug]/availability failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
