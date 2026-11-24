import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { setActiveRestaurantBodySchema } from "@ros/contracts";
import { withUserContextTransaction } from "@ros/db";

export async function POST(request: Request) {
  const requestId = getRequestId(request);
  try {
    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = setActiveRestaurantBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const { restaurantId } = parsed.data;

      const result = await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
        const membership = await client.query<{ role_code: string }>(
          `SELECT role_code
           FROM memberships
           WHERE user_id = $1 AND restaurant_id = $2 AND status = 'active'`,
          [authCtx.user.id, restaurantId],
        );

        if (membership.rowCount === 0) {
          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES (NULL, $1, 'active_restaurant_switch_denied', 'medium', 'denied', $2::jsonb)`,
            [authCtx.user.id, JSON.stringify({ requestId })],
          );
          return null;
        }

        await client.query(
          `INSERT INTO user_active_contexts (session_id, user_id, active_restaurant_id, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (session_id)
           DO UPDATE SET active_restaurant_id = EXCLUDED.active_restaurant_id, updated_at = now()`,
          [authCtx.session.id, authCtx.user.id, restaurantId],
        );

        return {
          activeRestaurantId: restaurantId,
          roleCode: membership.rows[0]!.role_code,
        };
      });

      if (!result) {
        return apiError(
          403,
          "FORBIDDEN",
          "Vous n'avez pas accès à cet établissement.",
          requestId,
        );
      }

      return apiSuccess(result, requestId, 200);
    });
  } catch (error) {
    logServerError("POST /api/v1/me/active-restaurant failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
