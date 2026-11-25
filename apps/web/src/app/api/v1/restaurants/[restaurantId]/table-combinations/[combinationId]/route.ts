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
import { updateTableCombinationBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { normalizeEntityName } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; combinationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, combinationId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(combinationId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = updateTableCombinationBodySchema.safeParse(parsedJson.body);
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
            if (!actorHasPermission(actor, "table:write")) {
              return { kind: "forbidden" as const };
            }

            const existingRes = await client.query<{
              id: string;
              name: string;
              name_normalized: string;
              min_capacity: number;
              total_capacity: number;
              is_active: boolean;
            }>(
              `SELECT id, name, name_normalized, min_capacity, total_capacity, is_active
               FROM table_combinations
               WHERE id = $1 AND restaurant_id = $2`,
              [combinationId, restaurantId],
            );
            const ex = existingRes.rows[0];
            if (!ex) return { kind: "not_found" as const };

            const currentMembersRes = await client.query<{ table_id: string }>(
              `SELECT table_id FROM table_combination_members
               WHERE restaurant_id = $1 AND combination_id = $2`,
              [restaurantId, combinationId],
            );

            const nextTableIds = parsed.data.tableIds
              ? Array.from(new Set(parsed.data.tableIds))
              : currentMembersRes.rows.map((r) => r.table_id);

            if (nextTableIds.length < 2) {
              return {
                kind: "business_rule" as const,
                message: "Une combinaison doit regrouper au moins 2 tables distinctes.",
              };
            }

            const tablesRes = await client.query<{
              id: string;
              label: string;
              max_capacity: number;
            }>(
              `SELECT id, label, max_capacity
               FROM dining_tables
               WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
              [restaurantId, nextTableIds],
            );
            if (tablesRes.rows.length !== nextTableIds.length) {
              return {
                kind: "business_rule" as const,
                message: "Tables membres invalides pour ce restaurant.",
              };
            }

            const nextMin = parsed.data.minCapacity ?? Number(ex.min_capacity);
            const nextTotal = parsed.data.totalCapacity ?? Number(ex.total_capacity);
            const sumMax = tablesRes.rows.reduce((acc, t) => acc + Number(t.max_capacity), 0);

            if (nextTotal < nextMin || nextTotal > sumMax) {
              return {
                kind: "business_rule" as const,
                message: `Capacités incohérentes : min=${nextMin}, total=${nextTotal}, somme tables=${sumMax}.`,
              };
            }

            const nextName = parsed.data.name?.trim() ?? ex.name;
            const nextNorm = parsed.data.name ? normalizeEntityName(nextName) : ex.name_normalized;
            const nextActive = parsed.data.isActive ?? ex.is_active;

            await client.query(
              `UPDATE table_combinations
               SET name = $3, name_normalized = $4, min_capacity = $5,
                   total_capacity = $6, is_active = $7, updated_at = now()
               WHERE id = $1 AND restaurant_id = $2`,
              [combinationId, restaurantId, nextName, nextNorm, nextMin, nextTotal, nextActive],
            );

            if (parsed.data.tableIds) {
              await client.query(
                `DELETE FROM table_combination_members
                 WHERE restaurant_id = $1 AND combination_id = $2`,
                [restaurantId, combinationId],
              );
              for (const tid of nextTableIds) {
                await client.query(
                  `INSERT INTO table_combination_members (restaurant_id, combination_id, table_id)
                   VALUES ($1, $2, $3)`,
                  [restaurantId, combinationId, tid],
                );
              }
            }

            return {
              kind: "ok" as const,
              data: {
                id: combinationId,
                name: nextName,
                minCapacity: nextMin,
                totalCapacity: nextTotal,
                isActive: nextActive,
                tableIds: nextTableIds,
                tableLabels: tablesRes.rows.map((t) => t.label).sort(),
              },
            };
          },
          { userId: authCtx.user.id },
        );

        if (outcome.kind === "not_found") {
          return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
        }
        if (outcome.kind === "forbidden") {
          return apiError(403, "FORBIDDEN", "Permission table:write requise.", requestId);
        }
        if (outcome.kind === "business_rule") {
          return apiError(422, "BUSINESS_RULE", outcome.message, requestId);
        }
        return apiSuccess(outcome.data, requestId);
      } catch (err) {
        if ((err as { code?: string })?.code === "23505") {
          return apiError(409, "CONFLICT", "Une combinaison portant ce nom existe déjà.", requestId);
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError(
      "PATCH /api/v1/restaurants/[id]/table-combinations/[combinationId] failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
