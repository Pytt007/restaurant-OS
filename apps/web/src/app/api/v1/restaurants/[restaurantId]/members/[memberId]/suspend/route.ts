import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { recordAuditEventInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { reconcileReportLifecycleInTx } from "@/lib/reports-engine";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; memberId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, memberId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(memberId).success) {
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
          if (!actorHasPermission(actor, "member:suspend")) {
            return { kind: "forbidden" as const, message: "Permission member:suspend requise." };
          }

          const rest = await client.query<{ primary_owner_user_id: string }>(
            `SELECT primary_owner_user_id FROM restaurants WHERE id = $1 FOR UPDATE`,
            [restaurantId],
          );
          const ownerUserId = rest.rows[0]?.primary_owner_user_id;

          const targetRes = await client.query<{ id: string; user_id: string; status: string }>(
            `SELECT id, user_id, status FROM memberships WHERE id = $1 AND restaurant_id = $2`,
            [memberId, restaurantId],
          );
          const target = targetRes.rows[0];
          if (!target) return { kind: "not_found" as const };

          // Protection absolue du propriétaire principal
          if (target.user_id === ownerUserId) {
            return {
              kind: "forbidden" as const,
              message: "Impossible de suspendre le propriétaire principal de l'établissement.",
            };
          }

          if (target.status !== "active") {
            return { kind: "conflict" as const };
          }

          // SEAT-003 : suspension libère le siège sans suppression ni perte d'historique
          await client.query(
            `UPDATE memberships SET status = 'suspended', updated_at = now() WHERE id = $1`,
            [memberId],
          );

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'member_suspended', 'medium', 'success', $3::jsonb)`,
            [restaurantId, authCtx.user.id, JSON.stringify({ memberId, requestId })],
          );

          // L12 : bascule immédiate des rapports créés par le membre en historical_readonly + révocation partages + audit Premium
          await reconcileReportLifecycleInTx(client, restaurantId);
          await recordAuditEventInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            eventFamily: "staff",
            action: "member_suspended",
            objectKind: "membership",
            objectId: memberId,
            diff: { targetUserId: target.user_id, previousStatus: target.status, nextStatus: "suspended", requestId },
          });

          return { kind: "ok" as const };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", outcome.message, requestId);
      }
      if (outcome.kind === "conflict") {
        return apiError(409, "CONFLICT", "Ce membre n'est pas en statut actif.", requestId);
      }

      return apiSuccess({ memberId, status: "suspended" }, requestId, 200);
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/members/[mid]/suspend failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
