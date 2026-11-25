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
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import { updateZoneBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { canAddActiveZone, normalizeEntityName } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; zoneId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, zoneId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(zoneId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = updateZoneBodySchema.safeParse(parsedJson.body);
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
            if (!actorHasPermission(actor, "zone:write")) {
              return { kind: "forbidden" as const, message: "Permission zone:write requise." };
            }

            // Synchronisation inline de l'abonnement sous verrou FOR UPDATE (DEC-009, DEC-052)
            const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId);
            if (!syncedSub) return { kind: "not_found" as const };
            const planCode = syncedSub.effectivePlanCode;

            const existingRes = await client.query<{
              id: string;
              name: string;
              name_normalized: string;
              is_active: boolean;
              sort_order: number;
            }>(
              `SELECT id, name, name_normalized, is_active, sort_order
               FROM zones
               WHERE id = $1 AND restaurant_id = $2`,
              [zoneId, restaurantId],
            );
            const existing = existingRes.rows[0];
            if (!existing) return { kind: "not_found" as const };

            // Si réactivation sur Starter : vérifie qu'aucune autre zone active n'existe
            if (parsed.data.isActive === true && !existing.is_active) {
              const activeOther = await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM zones
                 WHERE restaurant_id = $1 AND is_active = true AND id <> $2`,
                [restaurantId, zoneId],
              );
              if (!canAddActiveZone(planCode, activeOther.rows[0]?.cnt ?? 0)) {
                return {
                  kind: "plan_limit" as const,
                  message:
                    "Impossible d'activer une seconde zone sur la formule Starter (1 zone active max).",
                };
              }
            }

            const nextName = parsed.data.name?.trim() ?? existing.name;
            const nextNorm = parsed.data.name ? normalizeEntityName(nextName) : existing.name_normalized;
            const nextActive = parsed.data.isActive ?? existing.is_active;
            const nextSort = parsed.data.sortOrder ?? existing.sort_order;

            const updatedRes = await client.query<{
              id: string;
              name: string;
              is_active: boolean;
              sort_order: number;
            }>(
              `UPDATE zones
               SET name = $3, name_normalized = $4, is_active = $5, sort_order = $6, updated_at = now()
               WHERE id = $1 AND restaurant_id = $2
               RETURNING id, name, is_active, sort_order`,
              [zoneId, restaurantId, nextName, nextNorm, nextActive, nextSort],
            );

            const zone = updatedRes.rows[0]!;
            return {
              kind: "ok" as const,
              data: {
                id: zone.id,
                name: zone.name,
                isActive: zone.is_active,
                sortOrder: Number(zone.sort_order),
              },
            };
          },
          { userId: authCtx.user.id },
        );

        if (outcome.kind === "not_found") {
          return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
        }
        if (outcome.kind === "forbidden" || outcome.kind === "plan_limit") {
          return apiError(403, "FORBIDDEN", outcome.message, requestId);
        }

        return apiSuccess(outcome.data, requestId);
      } catch (err) {
        if ((err as { code?: string })?.code === "23505") {
          return apiError(409, "CONFLICT", "Une zone portant ce nom existe déjà.", requestId);
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("PATCH /api/v1/restaurants/[id]/zones/[zoneId] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
