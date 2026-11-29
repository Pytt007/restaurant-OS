import { apiError, apiSuccess, apiValidationError, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { loadRestaurantAvailabilitySnapshot } from "@/lib/availability-db";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { availabilityQuerySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { AVAILABILITY_POLICY_V42, computeAvailabilitySlots } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
    }

    const url = new URL(request.url);
    const parsedQuery = availabilityQuerySchema.safeParse({
      date: url.searchParams.get("date") ?? "",
      partySize: url.searchParams.get("partySize") ?? "",
      serviceId: url.searchParams.get("serviceId") || undefined,
      zoneId: url.searchParams.get("zoneId") || undefined,
      excludeReservationId: url.searchParams.get("excludeReservationId") || undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (
            !actorHasPermission(actor, "table:read") &&
            !actorHasPermission(actor, "reservation:read")
          ) {
            return { kind: "forbidden" as const };
          }

          const snapshot = await loadRestaurantAvailabilitySnapshot(
            client,
            restaurantId,
            parsedQuery.data.date,
            { excludeReservationId: parsedQuery.data.excludeReservationId },
          );
          if (!snapshot) return { kind: "not_found" as const };

          const nowUtc = new Date();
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
            zoneId: parsedQuery.data.zoneId,
          });

          return {
            kind: "ok" as const,
            data: {
              restaurantId: snapshot.restaurant.id,
              timezone: snapshot.restaurant.timezone,
              date: parsedQuery.data.date,
              partySize: parsedQuery.data.partySize,
              policy: AVAILABILITY_POLICY_V42,
              withinBookingWindow: computed.withinBookingWindow,
              reasonIfOutsideWindow: computed.reasonIfOutsideWindow,
              slots: computed.slots,
            },
          };
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission table:read requise.", requestId);
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/availability failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
