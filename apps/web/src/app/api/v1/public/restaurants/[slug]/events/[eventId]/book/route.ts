import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { sendOptInSmsBookingNotificationBestEffort } from "@/lib/campaigns-sms-engine";
import { withAppPool } from "@/lib/db-request";
import {
  EventsEngineError,
  createPublicEventBookingInTx,
} from "@/lib/events-engine";
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import { sendOptInWhatsAppBookingNotificationBestEffort } from "@/lib/whatsapp-ai-engine";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { createPublicEventBookingBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string; eventId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug, eventId } = await context.params;
    if (!uuidSchema.safeParse(eventId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant événement invalide.", requestId);
    }

    const resolved = await loadPublicRestaurantBySlug(slug);
    if (!resolved) {
      return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = createPublicEventBookingBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    const cookieHeader = request.headers.get("cookie") ?? "";
    const guestLocale: "fr" | "en" = /(?:^|;\s*)ros_locale=en(?:;|$)/i.test(cookieHeader)
      ? "en"
      : "fr";

    return await withAppPool(async (pool) => {
      const created = await withTenantTransaction(pool, resolved.id, async (client) =>
        createPublicEventBookingInTx(client, {
          restaurantId: resolved.id,
          eventId,
          body: parsed.data,
          locale: guestLocale,
        }),
      );

      await flushLiveEmailOutboxBestEffort(pool, resolved.id);
      const waText =
        guestLocale === "en"
          ? `Hello ${parsed.data.name}! Your ticket *${created.ticket.ticketCode}* for *${created.ticket.eventTitleEn || created.ticket.eventTitleFr}* at *${resolved.name}* (${created.ticket.seatsCount} seats) is registered.`
          : `Bonjour ${parsed.data.name} ! Votre billet *${created.ticket.ticketCode}* pour *${created.ticket.eventTitleFr}* chez *${resolved.name}* (${created.ticket.seatsCount} place(s)) est enregistré.`;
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
          ticket: created.ticket,
          deposit: created.deposit,
        },
        requestId,
        201,
      );
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    if (error instanceof EventsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/public/restaurants/[slug]/events/[eventId]/book failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
