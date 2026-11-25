import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import { hashToken } from "@/lib/rbac";
import { transitionReservationInTransaction } from "@/lib/reservation-engine";
import {
  extractPrivateReservationToken,
  mapReservationEngineError,
} from "@/lib/reservation-route-helpers";
import { publicCancelReservationBodySchema } from "@ros/contracts";
import { withReservationTokenLookup, withTenantTransaction } from "@ros/db";
import { isPrivateTokenExpired } from "@ros/domain";

/**
 * POST /api/v1/public/reservations/{reference}/cancel (04_Contrats_API.md §B, RES-004, RES-005, QUOTA-003)
 * - Politique d'annulation autonome 0/2/6/24h (inclusive à l'instant exact du seuil)
 * - Libère les allocations de tables, conserve l'unité Starter consommée
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ reference: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { reference } = await context.params;
    const normalizedRef = reference.trim().toUpperCase();
    if (!/^ROS-[A-Z0-9]{6,12}$/.test(normalizedRef)) {
      return apiError(404, "NOT_FOUND", "Lien de réservation introuvable ou invalide.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = publicCancelReservationBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    const rawToken = extractPrivateReservationToken(request, parsed.data.token);
    if (!rawToken) {
      return apiError(404, "NOT_FOUND", "Lien de réservation introuvable ou invalide.", requestId);
    }

    const tokenHash = hashToken(rawToken);
    const nowUtc = new Date();

    return await withAppPool(async (pool) => {
      const tokenRow = await withReservationTokenLookup(pool, tokenHash, async (client) => {
        const res = await client.query<{
          restaurant_id: string;
          reservation_id: string;
          expires_at: Date;
          revoked_at: Date | null;
        }>(
          `SELECT restaurant_id, reservation_id, expires_at, revoked_at
           FROM reservation_access_tokens
           WHERE token_hash = $1
           LIMIT 1`,
          [tokenHash],
        );
        return res.rows[0] ?? null;
      });

      if (!tokenRow) {
        return apiError(404, "NOT_FOUND", "Lien de réservation introuvable ou invalide.", requestId);
      }
      if (tokenRow.revoked_at || isPrivateTokenExpired(nowUtc, new Date(tokenRow.expires_at))) {
        return apiError(
          410,
          "LINK_EXPIRED",
          "Ce lien privé de réservation est révoqué ou expiré.",
          requestId,
        );
      }

      const canceled = await withTenantTransaction(pool, tokenRow.restaurant_id, async (client) => {
        const refCheck = await client.query<{ public_reference: string }>(
          `SELECT public_reference FROM reservations WHERE id = $1 AND restaurant_id = $2`,
          [tokenRow.reservation_id, tokenRow.restaurant_id],
        );
        if (refCheck.rows[0]?.public_reference !== normalizedRef) {
          return null;
        }

        return transitionReservationInTransaction(client, {
          restaurantId: tokenRow.restaurant_id,
          reservationId: tokenRow.reservation_id,
          targetState: "canceled",
          actorUserId: null,
          actorKind: "guest",
          reason: parsed.data.reason ?? "Annulation autonome client",
          nowUtc,
        });
      });

      if (!canceled) {
        return apiError(404, "NOT_FOUND", "Lien de réservation introuvable ou invalide.", requestId);
      }

      return apiSuccess(
        {
          reservationReference: canceled.publicReference,
          state: canceled.state,
          canceledAt: canceled.canceledAt,
        },
        requestId,
      );
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "POST /api/v1/public/reservations/[reference]/cancel failed",
    );
  }
}
