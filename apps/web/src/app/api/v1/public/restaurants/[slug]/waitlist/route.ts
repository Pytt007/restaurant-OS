import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import {
  WaitlistEngineError,
  createWaitlistEntryInTx,
} from "@/lib/waitlist-engine";
import {
  applyPublicWidgetCors,
  handlePublicWidgetPreflight,
  loadPublicRestaurantBySlug,
  resolveTrustedSameOrigins,
} from "@/lib/widget-cors";
import { createPublicWaitlistBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { isOriginAllowedForWidget, isWidgetEnabledForPlan } from "@ros/domain";

export async function OPTIONS(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  const { slug } = await context.params;
  return handlePublicWidgetPreflight(request, slug, "POST, OPTIONS", requestId);
}

/**
 * POST /api/v1/public/restaurants/{slug}/waitlist
 * Inscription sans compte sur la liste d'attente publique ou widget lorsque le service est complet.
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

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) {
      return applyPublicWidgetCors(parsedJson.response, request, resolved, "POST, OPTIONS");
    }

    const parsed = createPublicWaitlistBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return applyPublicWidgetCors(
        apiValidationError(parsed.error, requestId),
        request,
        resolved,
        "POST, OPTIONS",
      );
    }

    if (parsed.data.source === "widget") {
      if (!isWidgetEnabledForPlan(resolved.planCode)) {
        return apiError(
          403,
          "FORBIDDEN",
          "Le widget intégrable est réservé aux formules Pro et Premium.",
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
      const entry = await withTenantTransaction(pool, resolved.id, async (client) => {
        return createWaitlistEntryInTx(client, {
          restaurantId: resolved.id,
          actorUserId: null,
          actorKind: "guest",
          requestedDate: parsed.data.date,
          partySize: parsed.data.partySize,
          preferredServiceName: parsed.data.preferredServiceName,
          preferredTimeLabel: parsed.data.preferredTimeLabel,
          name: parsed.data.name,
          phone: parsed.data.phone,
          email: parsed.data.email,
          notes: parsed.data.notes,
          source: parsed.data.source,
          locale: guestLocale,
        });
      });

      await flushLiveEmailOutboxBestEffort(pool, resolved.id);

      const response = apiSuccess(
        {
          waitlistReference: entry.publicReference,
          requestedDate: entry.requestedDate,
          partySize: entry.partySize,
          preferredServiceName: entry.preferredServiceName,
          preferredTimeLabel: entry.preferredTimeLabel,
          state: entry.state,
        },
        requestId,
        201,
      );
      response.headers.set("Cache-Control", "no-store");
      return applyPublicWidgetCors(response, request, resolved, "POST, OPTIONS");
    });
  } catch (error) {
    if (error instanceof WaitlistEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("POST /api/v1/public/restaurants/[slug]/waitlist failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
