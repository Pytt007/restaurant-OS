import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { sendOptInSmsBookingNotificationBestEffort } from "@/lib/campaigns-sms-engine";
import { withAppPool } from "@/lib/db-request";
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import { sendOptInWhatsAppBookingNotificationBestEffort } from "@/lib/whatsapp-ai-engine";
import {
  createReservationInTransaction,
  hashRequestPayload,
  readRequiredIdempotencyKey,
} from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import {
  applyPublicWidgetCors,
  handlePublicWidgetPreflight,
  loadPublicRestaurantBySlug,
  resolveTrustedSameOrigins,
} from "@/lib/widget-cors";
import { createPublicReservationBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { isOriginAllowedForWidget, isWidgetEnabledForPlan } from "@ros/domain";

/**
 * OPTIONS /api/v1/public/restaurants/{slug}/reservations — preflight CORS widget strict.
 */
export async function OPTIONS(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  const { slug } = await context.params;
  return handlePublicWidgetPreflight(request, slug, "POST, OPTIONS", requestId);
}

/**
 * POST /api/v1/public/restaurants/{slug}/reservations (04_Contrats_API.md §B, L04 & L05)
 * - Réservation sans compte client via le moteur transactionnel L04
 * - Idempotency-Key obligatoire (même clé + payload différent => 409)
 * - Entitlement widget contrôlé serveur : Starter + source='widget' => 403 FORBIDDEN (DEC-009)
 * - CORS strict : aucune origine tierce non autorisée pour le widget
 * - Aucune table imposée par le client
 */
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

    const idempotencyKey = readRequiredIdempotencyKey(request);
    if (!idempotencyKey) {
      const errRes = apiError(
        400,
        "INVALID_INPUT",
        "En-tête Idempotency-Key obligatoire (4 à 128 caractères).",
        requestId,
      );
      return applyPublicWidgetCors(errRes, request, resolved, "POST, OPTIONS");
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) {
      return applyPublicWidgetCors(parsedJson.response, request, resolved, "POST, OPTIONS");
    }

    const parsed = createPublicReservationBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return applyPublicWidgetCors(
        apiValidationError(parsed.error, requestId),
        request,
        resolved,
        "POST, OPTIONS",
      );
    }

    // Garde-fou L05 (DEC-009) : Starter interdit pour source='widget'
    if (parsed.data.source === "widget") {
      if (!isWidgetEnabledForPlan(resolved.planCode)) {
        return apiError(
          403,
          "FORBIDDEN",
          "Le widget intégrable est réservé aux formules Pro et Premium (DEC-009).",
          requestId,
        );
      }

      const reqOrigin = request.headers.get("origin");
      if (
        reqOrigin &&
        !isOriginAllowedForWidget({
          requestOrigin: reqOrigin,
          planCode: resolved.planCode,
          allowedOrigins: resolved.widgetAllowedOrigins,
          trustedSameOrigins: resolveTrustedSameOrigins(),
        })
      ) {
        return apiError(
          403,
          "FORBIDDEN",
          "Origine non autorisée pour le widget de cet établissement.",
          requestId,
        );
      }
    }

    const cookieHeader = request.headers.get("cookie") ?? "";
    const guestLocale: "fr" | "en" = /(?:^|;\s*)ros_locale=en(?:;|$)/i.test(cookieHeader)
      ? "en"
      : "fr";

    return await withAppPool(async (pool) => {
      const requestHash = hashRequestPayload({
        slug: resolved.slug,
        ...parsed.data,
      });

      const result = await withTenantTransaction(pool, resolved.id, async (client) => {
        return createReservationInTransaction(client, {
          restaurantId: resolved.id,
          actorUserId: null,
          actorKind: "guest",
          actorScope: `public:${resolved.slug}`,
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
          locale: guestLocale,
        });
      });

      if (!result.idempotentReplay) {
        await flushLiveEmailOutboxBestEffort(pool, resolved.id);
        if (parsed.data.phone) {
          const resSummary = result.data.reservation;
          const waText =
            guestLocale === "en"
              ? `Hello ${parsed.data.name}! Your booking at *${resolved.name}* (${resSummary.publicReference}) for ${resSummary.partySize} guests is ${resSummary.state === "confirmed" ? "confirmed" : "registered"}.`
              : `Bonjour ${parsed.data.name} ! Votre réservation chez *${resolved.name}* (${resSummary.publicReference}) pour ${resSummary.partySize} personnes est ${resSummary.state === "confirmed" ? "confirmée" : "bien enregistrée"}.`;
          await sendOptInWhatsAppBookingNotificationBestEffort(pool, {
            restaurantId: resolved.id,
            toPhoneE164: parsed.data.phone,
            guestName: parsed.data.name,
            locale: guestLocale,
            bodyText: waText,
            linkedReservationId: resSummary.id,
          });
          await sendOptInSmsBookingNotificationBestEffort(pool, {
            restaurantId: resolved.id,
            toPhoneE164: parsed.data.phone,
            bodyText: waText.replace(/\*/g, ""),
          });
        }
      }

      // Réponse publique minimisée : jamais d'IDs internes de tables exposés au client
      const { reservation, privateToken, privateLink, deposit } = result.data;
      const response = apiSuccess(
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
          ...(deposit ? { deposit } : {}),
        },
        requestId,
        result.httpStatus,
      );
      response.headers.set("Cache-Control", "no-store");
      return applyPublicWidgetCors(response, request, resolved, "POST, OPTIONS");
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "POST /api/v1/public/restaurants/[slug]/reservations failed",
    );
  }
}
