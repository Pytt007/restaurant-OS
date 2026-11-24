import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, lockAndEvaluateSeats, resolveTenantActor } from "@/lib/rbac";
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
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "member:read")) {
            return { kind: "forbidden" as const };
          }

          const locked = await lockAndEvaluateSeats(client, restaurantId);
          if (!locked) return { kind: "not_found" as const };

          const membersRes = await client.query<{
            id: string;
            user_id: string;
            user_name: string;
            user_email: string;
            role_id: string;
            role_code: string;
            role_label: string;
            status: "active" | "suspended" | "left";
            joined_at: Date;
          }>(
            `SELECT m.id, m.user_id, u.name AS user_name, u.email AS user_email,
                    m.role_id, m.role_code, ro.label AS role_label, m.status, m.joined_at
             FROM memberships m
             INNER JOIN auth_user u ON u.id = m.user_id
             INNER JOIN roles ro ON ro.id = m.role_id
             WHERE m.restaurant_id = $1
             ORDER BY (m.role_code = 'owner') DESC, m.joined_at ASC`,
            [restaurantId],
          );

          const invitationsRes = await client.query<{
            id: string;
            recipient_display: string;
            role_id: string;
            role_label: string;
            status: "pending" | "accepted" | "revoked" | "expired";
            expires_at: Date;
            created_at: Date;
          }>(
            `SELECT i.id, i.recipient_display, i.role_id, ro.label AS role_label,
                    i.status, i.expires_at, i.created_at
             FROM invitations i
             INNER JOIN roles ro ON ro.id = i.role_id
             WHERE i.restaurant_id = $1
             ORDER BY i.created_at DESC`,
            [restaurantId],
          );

          return {
            kind: "ok" as const,
            data: {
              restaurant: {
                id: locked.restaurant.id,
                name: locked.restaurant.name,
                planCode: locked.restaurant.currentPlanCode,
              },
              seats: locked.seats,
              members: membersRes.rows.map((m) => ({
                id: m.id,
                userId: m.user_id,
                name: m.user_name,
                email: m.user_email,
                roleId: m.role_id,
                roleCode: m.role_code,
                roleLabel: m.role_label,
                status: m.status,
                consumesSeat: m.status === "active",
                isPrimaryOwner: m.user_id === locked.restaurant.primaryOwnerUserId,
                joinedAt: m.joined_at.toISOString(),
              })),
              invitations: invitationsRes.rows.map((inv) => ({
                id: inv.id,
                recipient: inv.recipient_display,
                roleId: inv.role_id,
                roleLabel: inv.role_label,
                status: inv.status,
                consumesSeat: inv.status === "pending",
                expiresAt: inv.expires_at.toISOString(),
                createdAt: inv.created_at.toISOString(),
              })),
              actorPermissions: Array.from(actor.permissions),
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission member:read requise.", requestId);
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/members failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
