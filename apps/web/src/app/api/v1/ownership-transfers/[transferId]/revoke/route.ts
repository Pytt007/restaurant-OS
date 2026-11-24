import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { withTenantTransaction, withUserContextTransaction } from "@ros/db";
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
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const lookup = await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
        const res = await client.query<{
          id: string;
          restaurant_id: string;
          from_user_id: string;
          state: string;
        }>(
          `SELECT id, restaurant_id, from_user_id, state
           FROM ownership_transfers
           WHERE id = $1`,
          [transferId],
        );
        return res.rows[0] ?? null;
      });

      if (!lookup) {
        return apiError(404, "NOT_FOUND", "Demande de transfert introuvable.", requestId);
      }
      if (lookup.from_user_id !== authCtx.user.id) {
        return apiError(
          403,
          "FORBIDDEN",
          "Seul le propriétaire actuel initiateur peut révoquer ce transfert (DEC-057).",
          requestId,
        );
      }

      const outcome = await withTenantTransaction(
        pool,
        lookup.restaurant_id,
        async (client) => {
          await client.query(`SELECT id FROM restaurants WHERE id = $1 FOR UPDATE`, [
            lookup.restaurant_id,
          ]);

          const trRes = await client.query<{ id: string; state: string }>(
            `SELECT id, state FROM ownership_transfers WHERE id = $1 FOR UPDATE`,
            [transferId],
          );
          const tr = trRes.rows[0];
          if (!tr) return { kind: "not_found" as const };

          if (tr.state === "completed") {
            return { kind: "conflict" as const };
          }
          // Idempotent si déjà révoqué (04_Contrats_API.md §E)
          if (tr.state === "revoked") {
            return { kind: "ok" as const };
          }

          await client.query(
            `UPDATE ownership_transfers
             SET state = 'revoked', revoked_at = now(), updated_at = now()
             WHERE id = $1`,
            [transferId],
          );

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'ownership_transfer_revoked', 'high', 'success', $3::jsonb)`,
            [lookup.restaurant_id, authCtx.user.id, JSON.stringify({ transferId, requestId })],
          );

          return { kind: "ok" as const };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Demande de transfert introuvable.", requestId);
      }
      if (outcome.kind === "conflict") {
        return apiError(409, "CONFLICT", "Un transfert déjà finalisé ne peut plus être révoqué.", requestId);
      }

      return apiSuccess({ transferId, state: "revoked" }, requestId, 200);
    });
  } catch (error) {
    logServerError("POST /api/v1/ownership-transfers/[id]/revoke failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
