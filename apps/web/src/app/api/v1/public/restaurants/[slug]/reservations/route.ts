import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import {
  createReservationInTransaction,
  hashRequestPayload,
  readRequiredIdempotencyKey,
} from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { createPublicReservationBodySchema } from "@ros/contracts";
import { withPublicSlugLookup, withTenantTransaction } from "@ros/db";

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;

/**
 * POST /api/v1/public/restaurants/{slug}/reservations (04_Contrats_API.md §B)
 * - Réservation sans compte client
 * - Idempotency-Key obligatoire (même clé + payload différent => 409)
 * - Aucune table imposée par le client
 */
export async function POST(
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

    const idempotencyKey = readRequiredIdempotencyKey(request);
    if (!idempotencyKey) {
      return apiError(
        400,
        "INVALID_INPUT",
        "En-tête Idempotency-Key obligatoire (4 à 128 caractères).",
        requestId,
      );
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = createPublicReservationBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const resolved = await withPublicSlugLookup(pool, normalizedSlug, async (client) => {
        const res = await client.query<{ id: string; slug: string; name: string }>(
          `SELECT id, slug, name FROM restaurants WHERE slug = $1 LIMIT 1`,
          [normalizedSlug],
        );
        return res.rows[0] ?? null;
      });
      if (!resolved) {
        return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
      }

      const requestHash = hashRequestPayload({
        slug: normalizedSlug,
        ...parsed.data,
      });

      const result = await withTenantTransaction(pool, resolved.id, async (client) => {
        return createReservationInTransaction(client, {
          restaurantId: resolved.id,
          actorUserId: null,
          actorKind: "guest",
          actorScope: `public:${normalizedSlug}`,
          idempotencyKey,
          requestHash,
          startsAtUtc: new Date(parsed.data.startsAt),
          partySize: parsed.data.partySize,
          source: parsed.data.source,
          customer: {
            name: parsed.data.name,
            phone: parsed.data.phone,
            email: parsed.data.email,
            notes: parsed.data.notes,
          },
          preferredZoneId: parsed.data.preferredZoneId,
        });
      });

      // Réponse publique minimisée : jamais d'IDs internes de tables exposés au client
      const { reservation, privateToken, privateLink } = result.data;
      return apiSuccess(
        {
          reservationReference: reservation.publicReference,
          state: reservation.state,
          partySize: reservation.partySize,
          serviceName: reservation.serviceName,
          startsAt: reservation.startsAt,
          endsAt: reservation.endsAt,
          durationMinutes: reservation.durationMinutes,
          expiresAt: reservation.expiresAt,
          idempotentReplay: result.idempotentReplay,
          ...(privateToken ? { privateToken } : {}),
          ...(privateLink ? { privateLink } : {}),
        },
        requestId,
        result.httpStatus,
      );
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "POST /api/v1/public/restaurants/[slug]/reservations failed",
    );
  }
}
