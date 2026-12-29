import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { sendOptInSmsBookingNotificationBestEffort } from "@/lib/campaigns-sms-engine";
import {
  DayPassEngineError,
  createPublicDayPassBookingInTx,
} from "@/lib/daypass-engine";
import { withAppPool } from "@/lib/db-request";
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import { sendOptInWhatsAppBookingNotificationBestEffort } from "@/lib/whatsapp-ai-engine";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { createPublicDayPassBookingBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string; offerId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug, offerId } = await context.params;
    if (!uuidSchema.safeParse(offerId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant d'offre Day-Pass invalide.", requestId);
    }

    const resolved = await loadPublicRestaurantBySlug(slug);
    if (!resolved) {
      return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = createPublicDayPassBookingBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    const cookieHeader = request.headers.get("cookie") ?? "";
    const guestLocale: "fr" | "en" = /(?:^|;\s*)ros_locale=en(?:;|$)/i.test(cookieHeader)
      ? "en"
      : "fr";

    return await withAppPool(async (pool) => {
      const created = await withTenantTransaction(pool, resolved.id, async (client) =>
        createPublicDayPassBookingInTx(client, {
          restaurantId: resolved.id,
          offerId,
          body: parsed.data,
          locale: guestLocale,
        }),
      );

      await flushLiveEmailOutboxBestEffort(pool, resolved.id);
      const waText =
        guestLocale === "en"
          ? `Hello ${parsed.data.name}! Your Day-Pass *${created.dayPass.passCode}* (${created.dayPass.offerTitleEn || created.dayPass.offerTitleFr}) on ${created.dayPass.bookingDate} at *${resolved.name}* is registered.`
          : `Bonjour ${parsed.data.name} ! Votre Day-Pass *${created.dayPass.passCode}* (${created.dayPass.offerTitleFr}) le ${created.dayPass.bookingDate} chez *${resolved.name}* est enregistré.`;
      await sendOptInWhatsAppBookingNotificationBestEffort(pool, {
        restaurantId: resolved.id,
        toPhoneE164: parsed.data.phone,
        guestName: parsed.data.name,
        locale: guestLocale,
        bodyText: waText,
        linkedReservationId: created.reservationId,
      });
      await sendOptInSmsBookingNotificationBestEffort(pool, {
        restaurantId: resolved.id,
        toPhoneE164: parsed.data.phone,
        bodyText: waText.replace(/\*/g, ""),
      });

      const res = apiSuccess(
        {
          reservationReference: created.reservationReference,
          state: created.state,
          privateToken: created.privateToken,
          privateLink: created.privateLink,
          dayPass: created.dayPass,
          deposit: created.deposit,
        },
        requestId,
        201,
      );
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    if (error instanceof DayPassEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/public/restaurants/[slug]/day-pass/[offerId]/book failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
