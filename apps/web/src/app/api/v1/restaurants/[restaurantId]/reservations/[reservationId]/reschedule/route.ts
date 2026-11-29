import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  hashRequestPayload,
  rescheduleReservationInTransaction,
} from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { rescheduleReservationBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/{restaurantId}/reservations/{reservationId}/reschedule
 * Replanification atomique dédiée d'une réservation (`pending` ou `confirmed` uniquement).
 * - Permission `reservation:update`
 * - Concurrence optimiste (`expectedVersion`) + idempotence (`Idempotency-Key` optionnelle, validée si fournie)
 * - Conservation ID / référence / historique / lien privé (expiration recalée) / imputation quota Starter cycle création
 * - Synchronisation rappels + notification locale `reservation_modified` + journal d'audit détaillé
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reservationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reservationId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(reservationId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    const rawIdemKey = request.headers.get("idempotency-key")?.trim();
    if (rawIdemKey !== undefined && (rawIdemKey.length < 4 || rawIdemKey.length > 128)) {
      return apiError(
        400,
        "INVALID_INPUT",
        "En-tête Idempotency-Key invalide (4 à 128 caractères).",
        requestId,
      );
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = rescheduleReservationBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const requestHash = rawIdemKey
        ? hashRequestPayload({
            reservationId,
            ...parsed.data,
          })
        : undefined;

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "reservation:update")) {
            return { kind: "forbidden" as const };
          }

          const result = await rescheduleReservationInTransaction(client, {
            restaurantId,
            reservationId,
            actorUserId: authCtx.user.id,
            expectedVersion: parsed.data.expectedVersion,
            startsAtUtc: new Date(parsed.data.startsAt),
            partySize: parsed.data.partySize,
            destinationZoneId: parsed.data.preferredZoneId,
            targetTableId: parsed.data.preferredTableId,
            reason: parsed.data.reason,
            idempotencyKey: rawIdemKey ?? null,
            requestHash,
          });
          return { kind: "ok" as const, result };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission reservation:update requise.", requestId);
      }

      const res = apiSuccess(
        {
          ...outcome.result.data,
          idempotentReplay: outcome.result.idempotentReplay,
        },
        requestId,
        200,
      );
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "POST /api/v1/restaurants/[id]/reservations/[reservationId]/reschedule failed",
    );
  }
}
