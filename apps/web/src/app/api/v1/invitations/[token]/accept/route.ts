import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { hashToken } from "@/lib/rbac";
import { withInvitationTokenLookup, withTenantTransaction } from "@ros/db";
import { isExpiredAtExclusive } from "@ros/domain";

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { token } = await context.params;
    if (!token || token.length < 16 || token.length > 128) {
      return apiError(410, "LINK_EXPIRED", "Jeton d'invitation invalide ou expiré.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise pour accepter l'invitation.", requestId);
      }

      const tokenHash = hashToken(token);

      // Étape 1 : résolution isolée de l'invitation par hash SHA-256 uniquement
      const lookup = await withInvitationTokenLookup(pool, tokenHash, async (client) => {
        const res = await client.query<{
          id: string;
          restaurant_id: string;
          recipient_canonical: string;
          role_id: string;
          status: "pending" | "accepted" | "revoked" | "expired";
          expires_at: Date;
        }>(
          `SELECT id, restaurant_id, recipient_canonical, role_id, status, expires_at
           FROM invitations
           WHERE token_hash = $1`,
          [tokenHash],
        );
        return res.rows[0] ?? null;
      });

      if (!lookup) {
        return apiError(410, "LINK_EXPIRED", "Jeton d'invitation invalide ou expiré.", requestId);
      }

      // Étape 2 : transaction atomique verrouillée sur le restaurant cible
      const outcome = await withTenantTransaction(
        pool,
        lookup.restaurant_id,
        async (client) => {
          await client.query(`SELECT id FROM restaurants WHERE id = $1 FOR UPDATE`, [
            lookup.restaurant_id,
          ]);

          const invRes = await client.query<{
            id: string;
            restaurant_id: string;
            recipient_canonical: string;
            role_id: string;
            status: "pending" | "accepted" | "revoked" | "expired";
            expires_at: Date;
          }>(
            `SELECT id, restaurant_id, recipient_canonical, role_id, status, expires_at
             FROM invitations
             WHERE id = $1
             FOR UPDATE`,
            [lookup.id],
          );
          const inv = invRes.rows[0];
          if (!inv || inv.status !== "pending") {
            return { kind: "expired" as const };
          }

          // Contrôle inline d'expiration à borne exclusive (SEAT-002 / DEC-034)
          if (isExpiredAtExclusive(inv.expires_at, new Date())) {
            await client.query(
              `UPDATE invitations SET status = 'expired', updated_at = now() WHERE id = $1`,
              [inv.id],
            );
            return { kind: "expired" as const };
          }

          // Vérifie la correspondance d'identité si invitation par e-mail
          if (
            inv.recipient_canonical.includes("@") &&
            authCtx.user.email.trim().toLowerCase() !== inv.recipient_canonical
          ) {
            return { kind: "identity_mismatch" as const };
          }

          const roleRes = await client.query<{ code: string; is_system: boolean }>(
            `SELECT code, is_system FROM roles WHERE id = $1`,
            [inv.role_id],
          );
          const roleRow = roleRes.rows[0];
          if (!roleRow) {
            return { kind: "expired" as const };
          }
          const membershipRoleCode = roleRow.is_system ? roleRow.code : "custom";

          // Convertit le siège réservé pending en siège actif (sans double comptage)
          await client.query(
            `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status, joined_at)
             VALUES ($1, $2, $3, $4, 'active', now())
             ON CONFLICT (restaurant_id, user_id)
             DO UPDATE SET role_code = EXCLUDED.role_code,
                           role_id = EXCLUDED.role_id,
                           status = 'active',
                           left_at = NULL,
                           updated_at = now()`,
            [authCtx.user.id, inv.restaurant_id, membershipRoleCode, inv.role_id],
          );

          await client.query(
            `UPDATE invitations
             SET status = 'accepted',
                 accepted_at = now(),
                 accepted_by_user_id = $2,
                 updated_at = now()
             WHERE id = $1`,
            [inv.id, authCtx.user.id],
          );

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'invitation_accepted', 'low', 'success', $3::jsonb)`,
            [inv.restaurant_id, authCtx.user.id, JSON.stringify({ invitationId: inv.id, requestId })],
          );

          return {
            kind: "ok" as const,
            data: {
              invitationId: inv.id,
              restaurantId: inv.restaurant_id,
              roleCode: membershipRoleCode,
              roleId: inv.role_id,
              status: "accepted" as const,
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "expired") {
        return apiError(410, "LINK_EXPIRED", "Cette invitation est expirée ou n'est plus valide.", requestId);
      }
      if (outcome.kind === "identity_mismatch") {
        return apiError(
          403,
          "FORBIDDEN",
          "Cette invitation est destinée à une autre adresse e-mail.",
          requestId,
        );
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    logServerError("POST /api/v1/invitations/[token]/accept failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
