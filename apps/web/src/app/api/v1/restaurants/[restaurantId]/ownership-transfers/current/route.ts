import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { withTenantTransaction } from "@ros/db";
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

          // Expiration inline
          await client.query(
            `UPDATE ownership_transfers
             SET state = 'expired', updated_at = now()
             WHERE restaurant_id = $1
               AND state = 'awaiting_acceptance'
               AND expires_at <= now()`,
            [restaurantId],
          );

          const trRes = await client.query<{
            id: string;
            from_user_id: string;
            from_name: string;
            to_user_id: string;
            to_name: string;
            to_email: string;
            state: string;
            initiated_at: Date;
            expires_at: Date;
          }>(
            `SELECT ot.id, ot.from_user_id, uf.name AS from_name,
                    ot.to_user_id, ut.name AS to_name, ut.email AS to_email,
                    ot.state, ot.initiated_at, ot.expires_at
             FROM ownership_transfers ot
             INNER JOIN auth_user uf ON uf.id = ot.from_user_id
             INNER JOIN auth_user ut ON ut.id = ot.to_user_id
             WHERE ot.restaurant_id = $1 AND ot.state = 'awaiting_acceptance'
             ORDER BY ot.created_at DESC
             LIMIT 1`,
            [restaurantId],
          );

          const current = trRes.rows[0] ?? null;
          const isRecipient = current?.to_user_id === authCtx.user.id;
          const isOwner = Boolean(actor?.isPrimaryOwner);

          if (!isOwner && !isRecipient) {
            return actor ? { kind: "forbidden" as const } : { kind: "not_found" as const };
          }

          let eligibleRecipients: Array<{ userId: string; name: string; email: string }> = [];
          if (isOwner) {
            const membersRes = await client.query<{ user_id: string; name: string; email: string }>(
              `SELECT m.user_id, u.name, u.email
               FROM memberships m
               INNER JOIN auth_user u ON u.id = m.user_id
               WHERE m.restaurant_id = $1
                 AND m.status = 'active'
                 AND m.user_id <> $2
               ORDER BY u.name ASC`,
              [restaurantId, authCtx.user.id],
            );
            eligibleRecipients = membersRes.rows.map((r) => ({
              userId: r.user_id,
              name: r.name,
              email: r.email,
            }));
          }

          return {
            kind: "ok" as const,
            data: {
              isPrimaryOwner: isOwner,
              isRecipient,
              currentTransfer: current
                ? {
                    id: current.id,
                    restaurantId,
                    fromUserId: current.from_user_id,
                    fromUserName: current.from_name,
                    toUserId: current.to_user_id,
                    toUserName: current.to_name,
                    toUserEmail: current.to_email,
                    state: current.state,
                    initiatedAt: current.initiated_at.toISOString(),
                    expiresAt: current.expires_at.toISOString(),
                  }
                : null,
              eligibleRecipients,
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Accès réservé au propriétaire ou au bénéficiaire concerné.", requestId);
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/ownership-transfers/current failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
