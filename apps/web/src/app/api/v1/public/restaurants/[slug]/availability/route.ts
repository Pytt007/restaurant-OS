import { apiError, apiSuccess, apiValidationError, getRequestId, logServerError } from "@/lib/api-response";
import { loadRestaurantAvailabilitySnapshot } from "@/lib/availability-db";
import { withAppPool } from "@/lib/db-request";
import { availabilityQuerySchema } from "@ros/contracts";
import { withPublicSlugLookup, withTenantTransaction } from "@ros/db";
import { AVAILABILITY_POLICY_V42, computeAvailabilitySlots } from "@ros/domain";

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;

/**
 * GET /api/v1/public/restaurants/{slug}/availability (04_Contrats_API.md §B — lecture seule L03).
 * Ne révèle jamais les IDs internes de tables/combinaisons, l'équipe, le CRM ni les paramètres privés.
 * Aucune création de réservation ici (périmètre Lot 4).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug } = await context.params;
    const normalizedSlug = slug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
    }

    const url = new URL(request.url);
    const parsedQuery = availabilityQuerySchema.safeParse({
      date: url.searchParams.get("date") ?? "",
      partySize: url.searchParams.get("partySize") ?? "",
      serviceId: url.searchParams.get("serviceId") || undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const resolved = await withPublicSlugLookup(pool, normalizedSlug, async (client) => {
        const res = await client.query<{ id: string; name: string; slug: string; timezone: string }>(
          `SELECT id, name, slug, timezone FROM restaurants WHERE slug = $1 LIMIT 1`,
          [normalizedSlug],
        );
        return res.rows[0] ?? null;
      });

      if (!resolved) {
        return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
      }

      const computed = await withTenantTransaction(
        pool,
        resolved.id,
        async (client) => {
          const snapshot = await loadRestaurantAvailabilitySnapshot(
            client,
            resolved.id,
            parsedQuery.data.date,
          );
          if (!snapshot) return null;

          return computeAvailabilitySlots({
            localDate: parsedQuery.data.date,
            timeZone: snapshot.restaurant.timezone,
            partySize: parsedQuery.data.partySize,
            nowUtc: new Date(),
            schedules: snapshot.schedules,
            exceptions: snapshot.exceptions,
            tables: snapshot.tables,
            combinations: snapshot.combinations,
            activeBlocks: snapshot.activeBlocks,
            serviceId: parsedQuery.data.serviceId,
          });
        },
        { readOnly: true },
      );

      if (!computed) {
        return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
      }

      // Réponse publique minimisée : jamais d'IDs de tables ou de combinaisons exposés au client
      return apiSuccess(
        {
          slug: resolved.slug,
          restaurantName: resolved.name,
          timezone: resolved.timezone,
          date: parsedQuery.data.date,
          partySize: parsedQuery.data.partySize,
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
    });
  } catch (error) {
    logServerError("GET /api/v1/public/restaurants/[slug]/availability failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
