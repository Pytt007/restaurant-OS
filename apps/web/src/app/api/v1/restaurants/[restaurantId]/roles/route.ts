import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import { createCustomRoleBodySchema, PERMISSION_CATALOG } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { PLAN_ENTITLEMENTS_V42, validateCustomRolePermissions } from "@ros/domain";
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
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "role:read")) {
            return { kind: "forbidden" as const };
          }

          const rolesRes = await client.query<{
            id: string;
            code: string;
            label: string;
            is_system: boolean;
            restaurant_id: string | null;
          }>(
            `SELECT id, code, label, is_system, restaurant_id
             FROM roles
             ORDER BY is_system DESC, created_at ASC`,
          );

          const permsRes = await client.query<{ role_id: string; permission_code: string }>(
            `SELECT role_id, permission_code FROM role_permissions`,
          );

          const permsByRole = new Map<string, string[]>();
          for (const row of permsRes.rows) {
            const list = permsByRole.get(row.role_id) ?? [];
            list.push(row.permission_code);
            permsByRole.set(row.role_id, list);
          }

          return {
            kind: "ok" as const,
            data: {
              planCode: actor.planCode,
              customRolesAllowed: PLAN_ENTITLEMENTS_V42[actor.planCode].customRolesPremium,
              canWriteRoles: actorHasPermission(actor, "role:write"),
              permissionCatalog: PERMISSION_CATALOG,
              roles: rolesRes.rows.map((r) => ({
                id: r.id,
                code: r.code,
                label: r.label,
                isSystem: r.is_system,
                permissions: (permsByRole.get(r.id) ?? []).sort(),
              })),
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission role:read requise.", requestId);
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/roles failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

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

      const parsed = createCustomRoleBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      try {
        const outcome = await withTenantTransaction(
          pool,
          restaurantId,
          async (client) => {
            const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
            if (!actor) return { kind: "not_found" as const };
            if (!actorHasPermission(actor, "role:write")) {
              return { kind: "forbidden" as const, message: "Permission role:write requise." };
            }

            if (["owner", "manager", "receptionist"].includes(parsed.data.code)) {
              return {
                kind: "conflict" as const,
                message: "Les codes de rôles système sont réservés.",
              };
            }

            const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId);
            const effectivePlanCode = syncedSub?.effectivePlanCode ?? actor.planCode;

            // SEC-003 / DEC-031 / DEC-039 / DEC-052 : bloquer et journaliser toute tentative d'attribution de droit protégé
            const validation = validateCustomRolePermissions(
              effectivePlanCode,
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
                    reason: validation.reason,
                    offending: validation.offending,
                    requestId,
                  }),
                ],
              );

              if (validation.reason === "PLAN_NOT_PREMIUM") {
                return {
                  kind: "forbidden" as const,
                  message: "Les rôles personnalisés sont réservés à la formule Premium (DEC-031).",
                };
              }
              if (validation.reason === "PROTECTED_PERMISSION") {
                return {
                  kind: "forbidden" as const,
                  message: `Droits protégés non délégables (DEC-039) : ${validation.offending.join(", ")}.`,
                };
              }
              return {
                kind: "invalid" as const,
                message: `Permissions inconnues : ${validation.offending.join(", ")}.`,
              };
            }

            const roleRes = await client.query<{ id: string; code: string; label: string }>(
              `INSERT INTO roles (restaurant_id, code, label, is_system)
               VALUES ($1, $2, $3, false)
               RETURNING id, code, label`,
              [restaurantId, parsed.data.code, parsed.data.label],
            );
            const role = roleRes.rows[0]!;

            for (const permCode of validation.normalizedPermissions) {
              await client.query(
                `INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, $2)`,
                [role.id, permCode],
              );
            }

            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'custom_role_created', 'medium', 'success', $3::jsonb)`,
              [
                restaurantId,
                authCtx.user.id,
                JSON.stringify({ roleId: role.id, code: role.code, requestId }),
              ],
            );

            await recordAuditEventNonBlockingInTx(client, {
              restaurantId,
              actorUserId: authCtx.user.id,
              actorKind: actor.isPrimaryOwner ? "owner" : "staff",
              eventFamily: "permissions",
              action: "custom_role_created",
              objectKind: "role",
              objectId: role.id,
              diff: {
                roleCode: role.code,
                label: role.label,
                permissionsCount: validation.normalizedPermissions.length,
                requestId,
              },
            });

            return {
              kind: "ok" as const,
              data: {
                id: role.id,
                code: role.code,
                label: role.label,
                isSystem: false,
                permissions: validation.normalizedPermissions.sort(),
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
        if (outcome.kind === "invalid") {
          return apiError(400, "INVALID_INPUT", outcome.message, requestId);
        }
        if (outcome.kind === "conflict") {
          return apiError(409, "CONFLICT", outcome.message, requestId);
        }

        return apiSuccess(outcome.data, requestId, 201);
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr.code === "23505") {
          return apiError(409, "CONFLICT", "Ce code de rôle existe déjà pour ce restaurant.", requestId);
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/roles failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
