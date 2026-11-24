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
import {
  actorHasPermission,
  resolveTenantActor,
  verifyOwnerReauthAndTotp,
} from "@/lib/rbac";
import { initiateOwnershipTransferBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { computeOwnershipTransferExpiresAt } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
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

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = initiateOwnershipTransferBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      // Étape 1 : contrôle préalable de propriété + droit protégé ownership:transfer (SEC-002)
      const preCheck = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actor.isPrimaryOwner || !actorHasPermission(actor, "ownership:transfer")) {
            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'ownership_transfer_unauthorized', 'critical', 'denied', $3::jsonb)`,
              [restaurantId, authCtx.user.id, JSON.stringify({ roleCode: actor.roleCode, requestId })],
            );
            return { kind: "forbidden" as const };
          }
          return { kind: "ok" as const };
        },
        { userId: authCtx.user.id },
      );

      if (preCheck.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (preCheck.kind === "forbidden") {
        return apiError(
          403,
          "FORBIDDEN",
          "Seul le propriétaire principal peut initier un transfert de propriété (DEC-037, DEC-039).",
          requestId,
        );
      }

      if (parsed.data.toUserId === authCtx.user.id) {
        return apiError(
          400,
          "INVALID_INPUT",
          "Le bénéficiaire doit être un utilisateur distinct du propriétaire actuel.",
          requestId,
        );
      }

      // Étape 2 : réauthentification mot de passe + vérification TOTP obligatoire (DEC-043, SEC-004)
      const reauth = await verifyOwnerReauthAndTotp(
        pool,
        authCtx.user.id,
        parsed.data.currentPassword,
        parsed.data.totpCode,
      );

      if (!reauth.ok) {
        await withTenantTransaction(
          pool,
          restaurantId,
          async (client) => {
            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'ownership_transfer_reauth_failed', 'high', 'denied', $3::jsonb)`,
              [restaurantId, authCtx.user.id, JSON.stringify({ reason: reauth.reason, requestId })],
            );
          },
          { userId: authCtx.user.id },
        );

        const message =
          reauth.reason === "TOTP_NOT_ENABLED"
            ? "Le second facteur TOTP doit être activé avant tout transfert de propriété (DEC-043, DEC-066)."
            : reauth.reason === "INVALID_TOTP"
              ? "Code TOTP invalide."
              : "Mot de passe de réauthentification invalide.";

        return apiError(403, "FORBIDDEN", message, requestId);
      }

      // Étape 3 : création transactionnelle du transfert (1 seul pending / 48h — DEC-046, DEC-070)
      const initiatedAt = new Date();
      const expiresAt = computeOwnershipTransferExpiresAt(initiatedAt);

      try {
        const outcome = await withTenantTransaction(
          pool,
          restaurantId,
          async (client) => {
            await client.query(`SELECT id FROM restaurants WHERE id = $1 FOR UPDATE`, [restaurantId]);

            // Expiration inline des transferts échus
            await client.query(
              `UPDATE ownership_transfers
               SET state = 'expired', updated_at = now()
               WHERE restaurant_id = $1
                 AND state = 'awaiting_acceptance'
                 AND expires_at <= now()`,
              [restaurantId],
            );

            const existing = await client.query<{ id: string }>(
              `SELECT id FROM ownership_transfers
               WHERE restaurant_id = $1 AND state = 'awaiting_acceptance'`,
              [restaurantId],
            );
            if ((existing.rowCount ?? 0) > 0) {
              return { kind: "conflict" as const };
            }

            // Vérifie que le bénéficiaire existe (et idéalement est membre ou utilisateur connu)
            const targetUser = await client.query<{ id: string; name: string; email: string }>(
              `SELECT id, name, email FROM auth_user WHERE id = $1`,
              [parsed.data.toUserId],
            );
            if (targetUser.rowCount === 0) {
              return { kind: "invalid_target" as const };
            }

            const insertRes = await client.query<{
              id: string;
              state: string;
              initiated_at: Date;
              expires_at: Date;
            }>(
              `INSERT INTO ownership_transfers (
                 restaurant_id, from_user_id, to_user_id, state,
                 initiated_at, expires_at, owner_reauthenticated_at, second_factor_verified_at
               )
               VALUES ($1, $2, $3, 'awaiting_acceptance', $4, $5, $6, $6)
               RETURNING id, state, initiated_at, expires_at`,
              [
                restaurantId,
                authCtx.user.id,
                parsed.data.toUserId,
                initiatedAt.toISOString(),
                expiresAt.toISOString(),
                reauth.verifiedAt.toISOString(),
              ],
            );
            const tr = insertRes.rows[0]!;

            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'ownership_transfer_requested', 'high', 'success', $3::jsonb)`,
              [
                restaurantId,
                authCtx.user.id,
                JSON.stringify({ transferId: tr.id, toUserId: parsed.data.toUserId, requestId }),
              ],
            );

            return {
              kind: "ok" as const,
              data: {
                id: tr.id,
                restaurantId,
                fromUserId: authCtx.user.id,
                toUserId: parsed.data.toUserId,
                toUserName: targetUser.rows[0]!.name,
                state: tr.state,
                initiatedAt: tr.initiated_at.toISOString(),
                expiresAt: tr.expires_at.toISOString(),
              },
            };
          },
          { userId: authCtx.user.id },
        );

        if (outcome.kind === "conflict") {
          return apiError(
            409,
            "CONFLICT",
            "Une demande de transfert de propriété est déjà en attente pour cet établissement (DEC-070).",
            requestId,
          );
        }
        if (outcome.kind === "invalid_target") {
          return apiError(400, "INVALID_INPUT", "Bénéficiaire introuvable.", requestId);
        }

        return apiSuccess(outcome.data, requestId, 201);
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr.code === "23505") {
          return apiError(
            409,
            "CONFLICT",
            "Une demande de transfert est déjà en cours pour ce restaurant.",
            requestId,
          );
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/ownership-transfers failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
