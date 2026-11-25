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
import { createTableCombinationBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { normalizeEntityName } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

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

      const parsed = createTableCombinationBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const uniqueTableIds = Array.from(new Set(parsed.data.tableIds));
      if (uniqueTableIds.length < 2) {
        return apiError(
          400,
          "INVALID_INPUT",
          "Une combinaison doit regrouper au moins 2 tables distinctes.",
          requestId,
        );
      }

      const nameNormalized = normalizeEntityName(parsed.data.name);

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

            const tablesRes = await client.query<{
              id: string;
              label: string;
              max_capacity: number;
              is_active: boolean;
            }>(
              `SELECT id, label, max_capacity, is_active
               FROM dining_tables
               WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
              [restaurantId, uniqueTableIds],
            );

            if (tablesRes.rows.length !== uniqueTableIds.length) {
              return {
                kind: "invalid_tables" as const,
                message: "Toutes les tables d'une combinaison doivent appartenir à ce restaurant.",
              };
            }

            const sumMaxCapacity = tablesRes.rows.reduce(
              (acc, t) => acc + Number(t.max_capacity),
              0,
            );
            if (parsed.data.totalCapacity > sumMaxCapacity) {
              return {
                kind: "invalid_capacity" as const,
                message: `La capacité totale (${parsed.data.totalCapacity}) ne peut pas dépasser la somme des capacités maximales des tables membres (${sumMaxCapacity}).`,
              };
            }

            const comboRes = await client.query<{
              id: string;
              name: string;
              min_capacity: number;
              total_capacity: number;
              is_active: boolean;
            }>(
              `INSERT INTO table_combinations (
                 restaurant_id, name, name_normalized, min_capacity, total_capacity, is_active
               )
               VALUES ($1, $2, $3, $4, $5, $6)
               RETURNING id, name, min_capacity, total_capacity, is_active`,
              [
                restaurantId,
                parsed.data.name.trim(),
                nameNormalized,
                parsed.data.minCapacity,
                parsed.data.totalCapacity,
                parsed.data.isActive,
              ],
            );
            const combo = comboRes.rows[0]!;

            for (const tid of uniqueTableIds) {
              await client.query(
                `INSERT INTO table_combination_members (restaurant_id, combination_id, table_id)
                 VALUES ($1, $2, $3)`,
                [restaurantId, combo.id, tid],
              );
            }

            return {
              kind: "ok" as const,
              data: {
                id: combo.id,
                name: combo.name,
                minCapacity: Number(combo.min_capacity),
                totalCapacity: Number(combo.total_capacity),
                isActive: combo.is_active,
                tableIds: uniqueTableIds,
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
        if (outcome.kind === "invalid_tables" || outcome.kind === "invalid_capacity") {
          return apiError(422, "BUSINESS_RULE", outcome.message, requestId);
        }

        return apiSuccess(outcome.data, requestId, 201);
      } catch (err) {
        if ((err as { code?: string })?.code === "23505") {
          return apiError(
            409,
            "CONFLICT",
            "Une combinaison portant ce nom existe déjà.",
            requestId,
          );
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/table-combinations failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
