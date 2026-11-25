import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { recordAuditEventInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { reconcileReportLifecycleInTx } from "@/lib/reports-engine";
import { updateMemberRoleBodySchema } from "@ros/contracts";
import { SYSTEM_ROLE_IDS, withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function PATCH(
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

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = updateMemberRoleBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      if (parsed.data.roleId === SYSTEM_ROLE_IDS.owner) {
        return apiError(
          403,
          "FORBIDDEN",
          "Le rôle Propriétaire ne peut être attribué que via transfert de propriété (DEC-037).",
          requestId,
        );
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actor.isPrimaryOwner && !actorHasPermission(actor, "role:write")) {
            return { kind: "forbidden" as const, message: "Permission insuffisante pour modifier le rôle." };
          }

          const restRes = await client.query<{ primary_owner_user_id: string; current_plan_code: string }>(
            `SELECT primary_owner_user_id, current_plan_code FROM restaurants WHERE id = $1 FOR UPDATE`,
            [restaurantId],
          );
          const rest = restRes.rows[0];
          if (!rest) return { kind: "not_found" as const };

          const targetRes = await client.query<{ id: string; user_id: string }>(
            `SELECT id, user_id FROM memberships WHERE id = $1 AND restaurant_id = $2`,
            [memberId, restaurantId],
          );
          const target = targetRes.rows[0];
          if (!target) return { kind: "not_found" as const };

          if (target.user_id === rest.primary_owner_user_id) {
            return {
              kind: "forbidden" as const,
              message: "Impossible de modifier directement le rôle du propriétaire principal.",
            };
          }

          const roleRes = await client.query<{
            id: string;
            code: string;
            label: string;
            is_system: boolean;
          }>(`SELECT id, code, label, is_system FROM roles WHERE id = $1`, [parsed.data.roleId]);
          const role = roleRes.rows[0];
          if (!role) return { kind: "invalid" as const };

          if (!role.is_system && rest.current_plan_code !== "premium") {
            return {
              kind: "forbidden" as const,
              message: "Les rôles personnalisés nécessitent la formule Premium (DEC-031).",
            };
          }

          const nextRoleCode = role.is_system ? role.code : "custom";
          await client.query(
            `UPDATE memberships SET role_id = $2, role_code = $3, updated_at = now() WHERE id = $1`,
            [memberId, role.id, nextRoleCode],
          );

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'member_role_updated', 'medium', 'success', $3::jsonb)`,
            [restaurantId, authCtx.user.id, JSON.stringify({ memberId, roleId: role.id, requestId })],
          );

          // L12 (REPORT-005 / AUDIT-001) : révocation immédiate des partages si report:read perdu + journal d'audit Premium
          await reconcileReportLifecycleInTx(client, restaurantId);
          await recordAuditEventInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            eventFamily: "permissions",
            action: "member_role_updated",
            objectKind: "membership",
            objectId: memberId,
            diff: { targetUserId: target.user_id, roleId: role.id, roleCode: nextRoleCode, roleLabel: role.label, requestId },
          });

          return {
            kind: "ok" as const,
            data: { memberId, roleId: role.id, roleCode: nextRoleCode, roleLabel: role.label },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", outcome.message, requestId);
      }
      if (outcome.kind === "invalid") {
        return apiError(400, "INVALID_INPUT", "Rôle introuvable.", requestId);
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    logServerError("PATCH /api/v1/restaurants/[id]/members/[mid]/role failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
