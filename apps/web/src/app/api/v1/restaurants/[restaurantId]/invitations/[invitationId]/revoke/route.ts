import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; invitationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, invitationId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(invitationId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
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
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "member:invite")) {
            return { kind: "forbidden" as const };
          }

          await client.query(`SELECT id FROM restaurants WHERE id = $1 FOR UPDATE`, [restaurantId]);

          const updated = await client.query<{ id: string }>(
            `UPDATE invitations
             SET status = 'revoked', revoked_at = now(), updated_at = now()
             WHERE id = $1 AND restaurant_id = $2 AND status = 'pending'
             RETURNING id`,
            [invitationId, restaurantId],
          );

          if (updated.rowCount === 0) {
            return { kind: "conflict" as const };
          }

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'invitation_revoked', 'low', 'success', $3::jsonb)`,
            [restaurantId, authCtx.user.id, JSON.stringify({ invitationId, requestId })],
          );

          await recordAuditEventNonBlockingInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            eventFamily: "staff",
            action: "invitation_revoked",
            objectKind: "invitation",
            objectId: invitationId,
            diff: { status: "revoked", requestId },
          });

          return { kind: "ok" as const };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission member:invite requise.", requestId);
      }
      if (outcome.kind === "conflict") {
        return apiError(409, "CONFLICT", "Invitation introuvable ou déjà clôturée.", requestId);
      }

      return apiSuccess({ invitationId, status: "revoked" }, requestId, 200);
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/invitations/[iid]/revoke failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
