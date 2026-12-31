import { apiError, apiSuccess, getRequestId } from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import { loadReservationDayPassTicketInTx } from "@/lib/daypass-engine";
import {
  isDepositSimulatorAvailable,
  loadReservationDepositSummaryInTx,
} from "@/lib/deposit-policy-db";
import { loadReservationPreorderSummaryInTx } from "@/lib/digital-menu-engine";
import { loadReservationEventTicketInTx } from "@/lib/events-engine";
import { hashToken } from "@/lib/rbac";
import {
  buildRestaurantLogoPublicUrl,
  isMissingLogoColumnError,
} from "@/lib/restaurant-logo";
import { cleanupExpiredPendingReservationsInTx } from "@/lib/reservation-engine";
import {
  extractPrivateReservationToken,
  mapReservationEngineError,
} from "@/lib/reservation-route-helpers";
import { withReservationTokenLookup, withTenantTransaction } from "@ros/db";
import {
  canSelfCancelReservation,
  isPrivateTokenExpired,
  type ReservationState,
  type SelfCancelCutoffHours,
} from "@ros/domain";

/**
 * GET /api/v1/public/reservations/{reference} (04_Contrats_API.md §B, DEC-069)
 * - Vérification stricte du jeton privé (SHA-256)
 * - Retourne 410 LINK_EXPIRED si révoqué ou expiré (+24h après début) sans fuite PII
 * - Anti-énumération : 404 uniforme si référence ou jeton inconnu
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ reference: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { reference } = await context.params;
    const normalizedRef = reference.trim().toUpperCase();
    const rawToken = extractPrivateReservationToken(request);
    if (!rawToken || !/^ROS-[A-Z0-9]{6,12}$/.test(normalizedRef)) {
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

      const detail = await withTenantTransaction(pool, tokenRow.restaurant_id, async (client) => {
        await cleanupExpiredPendingReservationsInTx(client, tokenRow.restaurant_id, nowUtc);

        type PrivateResRow = {
          public_reference: string;
          restaurant_name: string;
          restaurant_slug: string;
          logo_updated_at?: Date | null;
          timezone: string;
          self_cancel_cutoff_hours: SelfCancelCutoffHours;
          party_size: number;
          service_name: string;
          service_start: Date;
          service_end: Date;
          duration_minutes: number;
          state: ReservationState;
          expires_at: Date | null;
          customer_name: string;
        };
        let res;
        try {
          res = await client.query<PrivateResRow>(
            `SELECT r.public_reference, rest.name AS restaurant_name, rest.slug AS restaurant_slug,
                    rest.logo_updated_at, rest.timezone, rest.self_cancel_cutoff_hours,
                    r.party_size, r.service_name, r.service_start, r.service_end,
                    r.duration_minutes, r.state, r.expires_at, c.name AS customer_name
             FROM reservations r
             INNER JOIN restaurants rest ON rest.id = r.restaurant_id
             INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
             WHERE r.id = $1 AND r.restaurant_id = $2
             LIMIT 1`,
            [tokenRow.reservation_id, tokenRow.restaurant_id],
          );
        } catch (err) {
          if (!isMissingLogoColumnError(err)) throw err;
          res = await client.query<PrivateResRow>(
            `SELECT r.public_reference, rest.name AS restaurant_name, rest.slug AS restaurant_slug,
                    rest.timezone, rest.self_cancel_cutoff_hours,
                    r.party_size, r.service_name, r.service_start, r.service_end,
                    r.duration_minutes, r.state, r.expires_at, c.name AS customer_name
             FROM reservations r
             INNER JOIN restaurants rest ON rest.id = r.restaurant_id
             INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
             WHERE r.id = $1 AND r.restaurant_id = $2
             LIMIT 1`,
            [tokenRow.reservation_id, tokenRow.restaurant_id],
          );
        }
        const row = res.rows[0];
        if (!row || row.public_reference !== normalizedRef) return null;

        const selfCancelAllowed =
          (row.state === "pending" || row.state === "confirmed") &&
          canSelfCancelReservation(nowUtc, new Date(row.service_start), row.self_cancel_cutoff_hours);
        // Requêtes séquentielles sur le PoolClient (zéro requête concurrente sur un même client pg)
        const deposit = await loadReservationDepositSummaryInTx(
          client,
          tokenRow.restaurant_id,
          tokenRow.reservation_id,
        );
        const preorder = await loadReservationPreorderSummaryInTx(
          client,
          tokenRow.restaurant_id,
          tokenRow.reservation_id,
        );
        const eventTicket = await loadReservationEventTicketInTx(
          client,
          tokenRow.restaurant_id,
          tokenRow.reservation_id,
        );
        const dayPassTicket = await loadReservationDayPassTicketInTx(
          client,
          tokenRow.restaurant_id,
          tokenRow.reservation_id,
        );

        return {
          reservationReference: row.public_reference,
          restaurantName: row.restaurant_name,
          restaurantSlug: row.restaurant_slug,
          restaurantLogoUrl: buildRestaurantLogoPublicUrl(row.restaurant_slug, row.logo_updated_at),
          timezone: row.timezone,
          customerName: row.customer_name,
          partySize: Number(row.party_size),
          serviceName: row.service_name,
          startsAt: new Date(row.service_start).toISOString(),
          endsAt: new Date(row.service_end).toISOString(),
          durationMinutes: Number(row.duration_minutes),
          state: row.state,
          expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
          selfCancelCutoffHours: Number(row.self_cancel_cutoff_hours),
          canSelfCancel: selfCancelAllowed,
          deposit,
          depositSimulatorAvailable: isDepositSimulatorAvailable(),
          preorder,
          eventTicket,
          dayPassTicket,
        };
      });

      if (!detail) {
        return apiError(404, "NOT_FOUND", "Lien de réservation introuvable ou invalide.", requestId);
      }

      return apiSuccess(detail, requestId);
    });
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "GET /api/v1/public/reservations/[reference] failed",
    );
  }
}
