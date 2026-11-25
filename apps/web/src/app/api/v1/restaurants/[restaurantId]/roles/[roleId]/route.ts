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
import { updateCustomRoleBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { validateCustomRolePermissions } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; roleId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, roleId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(roleId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = updateCustomRoleBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "role:write")) {
            return { kind: "forbidden" as const, message: "Permission role:write requise." };
          }

          const roleRes = await client.query<{
            id: string;
            code: string;
            label: string;
            is_system: boolean;
          }>(
            `SELECT id, code, label, is_system FROM roles WHERE id = $1 AND restaurant_id = $2`,
            [roleId, restaurantId],
          );
          const existing = roleRes.rows[0];
          if (!existing || existing.is_system) {
            return {
              kind: "forbidden" as const,
              message: "Les rôles système ne sont pas modifiables.",
            };
          }

          let nextPermissions: string[] | null = null;
          if (parsed.data.permissions) {
            const validation = validateCustomRolePermissions(
              actor.planCode,
              parsed.data.permissions,
            );
            if (!validation.ok) {
              await client.query(
                `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
                 VALUES ($1, $2, 'custom_role_privilege_escalation_blocked', 'high', 'denied', $3::jsonb)`,
                [
                  restaurantId,
                  authCtx.user.id,
                  JSON.stringify({
                    roleId,
                    reason: validation.reason,
                    offending: validation.offending,
                    requestId,
                  }),
                ],
              );

              if (validation.reason === "PLAN_NOT_PREMIUM") {
                return {
                  kind: "forbidden" as const,
                  message: "Les rôles personnalisés nécessitent la formule Premium (DEC-031).",
                };
              }
              return {
                kind: "forbidden" as const,
                message: `Droits protégés non délégables (DEC-039) : ${validation.offending.join(", ")}.`,
              };
            }
            nextPermissions = validation.normalizedPermissions;
          }

          const nextLabel = parsed.data.label ?? existing.label;
          await client.query(
            `UPDATE roles SET label = $2, updated_at = now() WHERE id = $1`,
            [roleId, nextLabel],
          );

          if (nextPermissions) {
            await client.query(`DELETE FROM role_permissions WHERE role_id = $1`, [roleId]);
            for (const code of nextPermissions) {
              await client.query(
                `INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, $2)`,
                [roleId, code],
              );
            }
          } else {
            const cur = await client.query<{ permission_code: string }>(
              `SELECT permission_code FROM role_permissions WHERE role_id = $1`,
              [roleId],
            );
            nextPermissions = cur.rows.map((r) => r.permission_code);
          }

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'custom_role_updated', 'medium', 'success', $3::jsonb)`,
            [restaurantId, authCtx.user.id, JSON.stringify({ roleId, requestId })],
          );

          // L12 (REPORT-005 / AUDIT-001) : révocation immédiate des partages si report:read retiré du rôle + audit Premium
          await reconcileReportLifecycleInTx(client, restaurantId);
          await recordAuditEventInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            eventFamily: "permissions",
            action: "custom_role_updated",
            objectKind: "role",
            objectId: roleId,
            diff: { roleCode: existing.code, label: nextLabel, permissionsCount: nextPermissions.length, requestId },
          });

          return {
            kind: "ok" as const,
            data: {
              id: roleId,
              code: existing.code,
              label: nextLabel,
              isSystem: false,
              permissions: nextPermissions.sort(),
            },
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

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    logServerError("PATCH /api/v1/restaurants/[id]/roles/[rid] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
