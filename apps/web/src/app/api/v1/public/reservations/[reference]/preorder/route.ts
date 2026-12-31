import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import {
  DigitalMenuEngineError,
  loadPublicDigitalMenuInTx,
  loadReservationPreorderSummaryInTx,
  saveGuestReservationPreorderInTx,
} from "@/lib/digital-menu-engine";
import { hashToken } from "@/lib/rbac";
import { extractPrivateReservationToken } from "@/lib/reservation-route-helpers";
import {
  putGuestPreorderBodySchema,
} from "@ros/contracts";
import {
  withReservationTokenLookup,
  withTenantTransaction,
  type Pool,
} from "@ros/db";
import { isPrivateTokenExpired } from "@ros/domain";

async function resolvePrivateReservationContext(
  pool: Pool,
  request: Request,
  reference: string,
  requestId: string,
) {
  const normalizedRef = reference.trim().toUpperCase();
  const rawToken = extractPrivateReservationToken(request);
  if (!rawToken || !/^ROS-[A-Z0-9]{6,12}$/.test(normalizedRef)) {
    return {
      ok: false as const,
      response: apiError(404, "NOT_FOUND", "Lien de réservation introuvable ou invalide.", requestId),
    };
  }

  const tokenHash = hashToken(rawToken);
  const nowUtc = new Date();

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
    return {
      ok: false as const,
      response: apiError(
        404,
        "NOT_FOUND",
        "Lien de réservation introuvable ou invalide.",
        requestId,
      ),
    };
  }

  if (tokenRow.revoked_at || isPrivateTokenExpired(nowUtc, new Date(tokenRow.expires_at))) {
    return {
      ok: false as const,
      response: apiError(
        410,
        "LINK_EXPIRED",
        "Ce lien privé de réservation est révoqué ou expiré.",
        requestId,
      ),
    };
  }

  return {
    ok: true as const,
    normalizedRef,
    restaurantId: tokenRow.restaurant_id,
    reservationId: tokenRow.reservation_id,
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ reference: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { reference } = await context.params;
    return await withAppPool(async (pool) => {
      const resolved = await resolvePrivateReservationContext(pool, request, reference, requestId);
      if (!resolved.ok) return resolved.response;

      const payload = await withTenantTransaction(
        pool,
        resolved.restaurantId,
        async (client) => {
          const refCheck = await client.query<{ public_reference: string }>(
            `SELECT public_reference FROM reservations WHERE restaurant_id = $1 AND id = $2 LIMIT 1`,
            [resolved.restaurantId, resolved.reservationId],
          );
          if (refCheck.rows[0]?.public_reference !== resolved.normalizedRef) {
            return null;
          }
          const preorder = await loadReservationPreorderSummaryInTx(
            client,
            resolved.restaurantId,
            resolved.reservationId,
          );
          const menu = await loadPublicDigitalMenuInTx(client, resolved.restaurantId);
          return {
            preorder,
            categories: menu?.categories ?? [],
            menuHighlightNote: menu?.restaurant.menuHighlightNote ?? null,
          };
        },
        { readOnly: true },
      );

      if (!payload) {
        return apiError(404, "NOT_FOUND", "Lien de réservation introuvable ou invalide.", requestId);
      }

      return apiSuccess(payload, requestId);
    });
  } catch (error) {
    if (error instanceof DigitalMenuEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "GET /api/v1/public/reservations/[reference]/preorder failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ reference: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { reference } = await context.params;
    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = putGuestPreorderBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const resolved = await resolvePrivateReservationContext(pool, request, reference, requestId);
      if (!resolved.ok) return resolved.response;

      const preorder = await withTenantTransaction(
        pool,
        resolved.restaurantId,
        async (client) => {
          const refCheck = await client.query<{ public_reference: string }>(
            `SELECT public_reference FROM reservations WHERE restaurant_id = $1 AND id = $2 LIMIT 1`,
            [resolved.restaurantId, resolved.reservationId],
          );
          if (refCheck.rows[0]?.public_reference !== resolved.normalizedRef) {
            throw new DigitalMenuEngineError(
              404,
              "NOT_FOUND",
              "Lien de réservation introuvable ou invalide.",
            );
          }
          return saveGuestReservationPreorderInTx(
            client,
            resolved.restaurantId,
            resolved.reservationId,
            parsed.data,
          );
        },
      );

      return apiSuccess({ preorder }, requestId);
    });
  } catch (error) {
    if (error instanceof DigitalMenuEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "PUT /api/v1/public/reservations/[reference]/preorder failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
