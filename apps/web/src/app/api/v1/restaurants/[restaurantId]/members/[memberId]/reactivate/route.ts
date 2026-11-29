import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, lockAndEvaluateSeats, resolveTenantActor } from "@/lib/rbac";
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
          if (!actorHasPermission(actor, "member:reactivate")) {
            return { kind: "forbidden" as const };
          }

          // SEAT-004 : verrouille le restaurant et contrôle la disponibilité d'un siège libre
          const locked = await lockAndEvaluateSeats(client, restaurantId);
          if (!locked) return { kind: "not_found" as const };

          const targetRes = await client.query<{ id: string; status: string }>(
            `SELECT id, status FROM memberships WHERE id = $1 AND restaurant_id = $2`,
            [memberId, restaurantId],
          );
          const target = targetRes.rows[0];
          if (!target) return { kind: "not_found" as const };
          if (target.status !== "suspended") return { kind: "conflict" as const };

          if (!locked.seats.canConsumeAdditionalSeat) {
            return { kind: "seat_limit" as const, seats: locked.seats };
          }

          await client.query(
            `UPDATE memberships SET status = 'active', updated_at = now() WHERE id = $1`,
            [memberId],
          );

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'member_reactivated', 'medium', 'success', $3::jsonb)`,
            [restaurantId, authCtx.user.id, JSON.stringify({ memberId, requestId })],
          );

          await recordAuditEventNonBlockingInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            eventFamily: "staff",
            action: "member_reactivated",
            objectKind: "membership",
            objectId: memberId,
            diff: { fromStatus: "suspended", toStatus: "active", requestId },
          });

          return { kind: "ok" as const };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission member:reactivate requise.", requestId);
      }
      if (outcome.kind === "conflict") {
        return apiError(409, "CONFLICT", "Ce membre n'est pas suspendu.", requestId);
      }
      if (outcome.kind === "seat_limit") {
        return apiError(
          422,
          "BUSINESS_RULE",
          `Aucun siège disponible pour réactiver ce membre (${outcome.seats.usedSeats}/${outcome.seats.maxSeats}).`,
          requestId,
        );
      }

      return apiSuccess({ memberId, status: "active" }, requestId, 200);
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/members/[mid]/reactivate failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
