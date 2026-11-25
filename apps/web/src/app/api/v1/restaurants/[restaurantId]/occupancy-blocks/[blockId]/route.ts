import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function DELETE(
  request: Request,
  context: { params: Promise<{ restaurantId: string; blockId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, blockId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(blockId).success) {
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
          if (!actorHasPermission(actor, "table:write")) {
            return { kind: "forbidden" as const };
          }

          const updated = await client.query<{ id: string }>(
            `UPDATE occupancy_blocks
             SET active = false, updated_at = now()
             WHERE id = $1 AND restaurant_id = $2 AND active = true AND block_kind = 'manual_block'
             RETURNING id`,
            [blockId, restaurantId],
          );

          if (updated.rowCount === 0) {
            return { kind: "not_found" as const };
          }
          return { kind: "ok" as const, id: updated.rows[0]!.id };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Bloc d'occupation introuvable ou déjà levé.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission table:write requise.", requestId);
      }

      return apiSuccess({ id: outcome.id, active: false }, requestId);
    });
  } catch (error) {
    logServerError("DELETE /api/v1/restaurants/[id]/occupancy-blocks/[blockId] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
