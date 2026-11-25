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
  readRequiredIdempotencyKey,
  reissuePrivateLinkInTransaction,
} from "@/lib/reservation-engine";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { reissueReservationLinkBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/{rid}/reservations/{id}/reissue-link (04_Contrats_API.md §D, DEC-038, DEC-042, DEC-044, DEC-068)
 * - Permission `reservation:recover` obligatoire
 * - `Idempotency-Key` et `expectedVersion` obligatoires
 * - Double preuve (canal enregistré accessible + vérifié ET preuve complémentaire non publique)
 * - Révoque atomiquement l'ancien jeton (410 immédiat) et émet la génération g+1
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

    const idempotencyKey = readRequiredIdempotencyKey(request);
    if (!idempotencyKey) {
      return apiError(
        400,
        "INVALID_INPUT",
        "En-tête Idempotency-Key obligatoire (4 à 128 caractères).",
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

      const parsed = reissueReservationLinkBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const requestHash = hashRequestPayload({
        restaurantId,
        reservationId,
        ...parsed.data,
      });

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "reservation:recover")) {
            return { kind: "forbidden" as const };
          }

          const reissued = await reissuePrivateLinkInTransaction(client, {
            restaurantId,
            reservationId,
            actorUserId: authCtx.user.id,
            expectedVersion: parsed.data.expectedVersion,
            idempotencyKey,
            requestHash,
            channel: parsed.data.channel,
            originalChannelAccessible: parsed.data.originalChannelAccessible,
            channelVerified: parsed.data.channelVerified,
            secondaryProofVerified: parsed.data.secondaryProofVerified,
            secondaryProofSummary: parsed.data.secondaryProofSummary,
          });
          return { kind: "ok" as const, reissued };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission reservation:recover requise.", requestId);
      }

      return apiSuccess(
        {
          ...outcome.reissued.data,
          idempotentReplay: outcome.reissued.idempotentReplay,
        },
        requestId,
      );
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "POST /api/v1/restaurants/[id]/reservations/[reservationId]/reissue-link failed",
    );
  }
}
