import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { SYSTEM_ROLE_IDS, withTenantTransaction, withUserContextTransaction } from "@ros/db";
import { isExpiredAtExclusive } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ transferId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { transferId } = await context.params;
    if (!uuidSchema.safeParse(transferId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de transfert invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Session authentifiée du bénéficiaire requise.", requestId);
      }

      // Étape 1 : résolution du transfert dans le contexte utilisateur (RLS : from_user_id ou to_user_id)
      const lookup = await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
        const res = await client.query<{
          id: string;
          restaurant_id: string;
          from_user_id: string;
          to_user_id: string;
          state: string;
          expires_at: Date;
        }>(
          `SELECT id, restaurant_id, from_user_id, to_user_id, state, expires_at
           FROM ownership_transfers
           WHERE id = $1`,
          [transferId],
        );
        return res.rows[0] ?? null;
      });

      if (!lookup) {
        return apiError(404, "NOT_FOUND", "Demande de transfert introuvable ou inaccessible.", requestId);
      }

      if (lookup.to_user_id !== authCtx.user.id) {
        return apiError(
          403,
          "FORBIDDEN",
          "Seul le bénéficiaire désigné authentifié peut accepter ce transfert (DEC-043).",
          requestId,
        );
      }

      // Étape 2 : finalisation atomique sous verrou restaurant (SEC-005, SEC-006)
      const outcome = await withTenantTransaction(
        pool,
        lookup.restaurant_id,
        async (client) => {
          const restRes = await client.query<{ id: string; primary_owner_user_id: string }>(
            `SELECT id, primary_owner_user_id FROM restaurants WHERE id = $1 FOR UPDATE`,
            [lookup.restaurant_id],
          );
          const rest = restRes.rows[0];
          if (!rest) return { kind: "not_found" as const };

          const trRes = await client.query<{
            id: string;
            from_user_id: string;
            to_user_id: string;
            state: string;
            expires_at: Date;
          }>(
            `SELECT id, from_user_id, to_user_id, state, expires_at
             FROM ownership_transfers
             WHERE id = $1
             FOR UPDATE`,
            [transferId],
          );
          const tr = trRes.rows[0];
          if (!tr) return { kind: "not_found" as const };

          if (tr.state === "revoked" || tr.state === "rejected" || tr.state === "completed") {
            return { kind: "conflict" as const, state: tr.state };
          }

          // Borne exclusive à 48h (DEC-046, SEC-006)
          if (tr.state === "expired" || isExpiredAtExclusive(tr.expires_at, new Date())) {
            await client.query(
              `UPDATE ownership_transfers SET state = 'expired', updated_at = now() WHERE id = $1`,
              [tr.id],
            );
            return { kind: "expired" as const };
          }

          // Vérifie que l'initiateur est toujours le propriétaire courant
          if (rest.primary_owner_user_id !== tr.from_user_id) {
            return { kind: "conflict" as const, state: "stale_owner" };
          }

          // Mutation atomique : 1 seul owner avant, 1 seul owner après, ancien perd droits owner (SEC-005)
          await client.query(
            `UPDATE restaurants
             SET primary_owner_user_id = $2, updated_at = now()
             WHERE id = $1`,
            [lookup.restaurant_id, tr.to_user_id],
          );

          await client.query(
            `UPDATE memberships
             SET role_code = 'manager', role_id = $3, updated_at = now()
             WHERE restaurant_id = $1 AND user_id = $2`,
            [lookup.restaurant_id, tr.from_user_id, SYSTEM_ROLE_IDS.manager],
          );

          await client.query(
            `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status, joined_at)
             VALUES ($1, $2, 'owner', $3, 'active', now())
             ON CONFLICT (restaurant_id, user_id)
             DO UPDATE SET role_code = 'owner',
                           role_id = $3,
                           status = 'active',
                           left_at = NULL,
                           updated_at = now()`,
            [tr.to_user_id, lookup.restaurant_id, SYSTEM_ROLE_IDS.owner],
          );

          await client.query(
            `UPDATE ownership_transfers
             SET state = 'completed', accepted_at = now(), updated_at = now()
             WHERE id = $1`,
            [tr.id],
          );

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'ownership_transfer_completed', 'critical', 'success', $3::jsonb)`,
            [
              lookup.restaurant_id,
              authCtx.user.id,
              JSON.stringify({ transferId: tr.id, previousOwnerId: tr.from_user_id, requestId }),
            ],
          );

          return {
            kind: "ok" as const,
            data: {
              transferId: tr.id,
              restaurantId: lookup.restaurant_id,
              newOwnerUserId: tr.to_user_id,
              previousOwnerUserId: tr.from_user_id,
              state: "completed" as const,
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Demande de transfert introuvable.", requestId);
      }
      if (outcome.kind === "expired") {
        return apiError(410, "LINK_EXPIRED", "La demande de transfert a expiré après 48 heures (DEC-046).", requestId);
      }
      if (outcome.kind === "conflict") {
        return apiError(
          409,
          "CONFLICT",
          "Cette demande de transfert a été révoquée ou n'est plus finalisable.",
          requestId,
        );
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    logServerError("POST /api/v1/ownership-transfers/[id]/accept failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
