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
import { updateTableBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { canUseFloorPlan2D, normalizeEntityName } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; tableId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, tableId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(tableId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = updateTableBodySchema.safeParse(parsedJson.body);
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
              return { kind: "forbidden" as const, message: "Permission table:write requise." };
            }

            const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId);
            if (!syncedSub) return { kind: "not_found" as const };
            const planCode = syncedSub.effectivePlanCode;
            const allow2D = canUseFloorPlan2D(planCode);

            const has2DPatch =
              parsed.data.shape !== undefined ||
              parsed.data.posX !== undefined ||
              parsed.data.posY !== undefined ||
              parsed.data.width !== undefined ||
              parsed.data.height !== undefined ||
              parsed.data.rotation !== undefined ||
              parsed.data.isLocked !== undefined;

            if (!allow2D && has2DPatch) {
              return {
                kind: "forbidden" as const,
                message:
                  "L'édition des coordonnées 2D est réservée aux formules Pro et Premium (01_PRD §3).",
              };
            }

            const existingRes = await client.query<{
              id: string;
              zone_id: string;
              label: string;
              label_normalized: string;
              min_capacity: number;
              max_capacity: number;
              is_active: boolean;
              shape: "square" | "rectangle" | "round";
              is_locked: boolean;
              pos_x: string | null;
              pos_y: string | null;
              width: string | null;
              height: string | null;
              rotation: string | null;
            }>(
              `SELECT id, zone_id, label, label_normalized, min_capacity, max_capacity, is_active,
                      shape, is_locked,
                      pos_x::text, pos_y::text, width::text, height::text, rotation::text
               FROM dining_tables
               WHERE id = $1 AND restaurant_id = $2`,
              [tableId, restaurantId],
            );
            const ex = existingRes.rows[0];
            if (!ex) return { kind: "not_found" as const };

            if (parsed.data.zoneId && parsed.data.zoneId !== ex.zone_id) {
              const zoneCheck = await client.query<{ id: string }>(
                `SELECT id FROM zones WHERE id = $1 AND restaurant_id = $2`,
                [parsed.data.zoneId, restaurantId],
              );
              if (zoneCheck.rowCount === 0) {
                return { kind: "invalid_input" as const, message: "Zone cible introuvable." };
              }
            }

            const nextMin = parsed.data.minCapacity ?? Number(ex.min_capacity);
            const nextMax = parsed.data.maxCapacity ?? Number(ex.max_capacity);
            if (nextMax < nextMin) {
              return {
                kind: "invalid_input" as const,
                message: "La capacité maximale doit être >= à la capacité minimale.",
              };
            }

            const nextLabel = parsed.data.label?.trim() ?? ex.label;
            const nextNorm = parsed.data.label
              ? normalizeEntityName(nextLabel)
              : ex.label_normalized;

            const updatedRes = await client.query<{
              id: string;
              zone_id: string;
              label: string;
              min_capacity: number;
              max_capacity: number;
              is_active: boolean;
              shape: "square" | "rectangle" | "round";
              is_locked: boolean;
              pos_x: string | null;
              pos_y: string | null;
              width: string | null;
              height: string | null;
              rotation: string | null;
            }>(
              `UPDATE dining_tables
               SET zone_id = $3,
                   label = $4,
                   label_normalized = $5,
                   min_capacity = $6,
                   max_capacity = $7,
                   is_active = $8,
                   shape = $9,
                   is_locked = $10,
                   pos_x = $11,
                   pos_y = $12,
                   width = $13,
                   height = $14,
                   rotation = $15,
                   updated_at = now()
               WHERE id = $1 AND restaurant_id = $2
               RETURNING id, zone_id, label, min_capacity, max_capacity, is_active,
                         shape, is_locked,
                         pos_x::text, pos_y::text, width::text, height::text, rotation::text`,
              [
                tableId,
                restaurantId,
                parsed.data.zoneId ?? ex.zone_id,
                nextLabel,
                nextNorm,
                nextMin,
                nextMax,
                parsed.data.isActive ?? ex.is_active,
                parsed.data.shape !== undefined ? parsed.data.shape : ex.shape,
                parsed.data.isLocked !== undefined ? parsed.data.isLocked : ex.is_locked,
                parsed.data.posX !== undefined ? parsed.data.posX : ex.pos_x,
                parsed.data.posY !== undefined ? parsed.data.posY : ex.pos_y,
                parsed.data.width !== undefined ? parsed.data.width : ex.width,
                parsed.data.height !== undefined ? parsed.data.height : ex.height,
                parsed.data.rotation !== undefined ? parsed.data.rotation : ex.rotation,
              ],
            );

            const t = updatedRes.rows[0]!;
            return {
              kind: "ok" as const,
              data: {
                id: t.id,
                zoneId: t.zone_id,
                label: t.label,
                minCapacity: Number(t.min_capacity),
                maxCapacity: Number(t.max_capacity),
                isActive: t.is_active,
                layout2d: allow2D
                  ? {
                      shape: t.shape ?? "rectangle",
                      posX: t.pos_x !== null ? Number(t.pos_x) : null,
                      posY: t.pos_y !== null ? Number(t.pos_y) : null,
                      width: t.width !== null ? Number(t.width) : null,
                      height: t.height !== null ? Number(t.height) : null,
                      rotation: t.rotation !== null ? Number(t.rotation) : null,
                      isLocked: Boolean(t.is_locked),
                    }
                  : null,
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
        if (outcome.kind === "invalid_input") {
          return apiError(400, "INVALID_INPUT", outcome.message, requestId);
        }
        return apiSuccess(outcome.data, requestId);
      } catch (err) {
        if ((err as { code?: string })?.code === "23505") {
          return apiError(409, "CONFLICT", "Une table portant ce libellé existe déjà.", requestId);
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("PATCH /api/v1/restaurants/[id]/tables/[tableId] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ restaurantId: string; tableId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, tableId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(tableId).success) {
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
            return { kind: "forbidden" as const, message: "Permission table:write requise." };
          }

          const existingRes = await client.query<{ id: string; label: string }>(
            `SELECT id, label FROM dining_tables WHERE id = $1 AND restaurant_id = $2`,
            [tableId, restaurantId],
          );
          const ex = existingRes.rows[0];
          if (!ex) return { kind: "not_found" as const };

          // 1. Refuse si une réservation active/future est affectée à cette table
          const activeAllocRes = await client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt
             FROM reservation_table_allocations a
             INNER JOIN reservations r ON r.id = a.reservation_id AND r.restaurant_id = a.restaurant_id
             WHERE a.restaurant_id = $1
               AND a.table_id = $2
               AND a.active = true
               AND r.state IN ('pending', 'confirmed', 'checked_in', 'seated')`,
            [restaurantId, tableId],
          );
          if ((activeAllocRes.rows[0]?.cnt ?? 0) > 0) {
            return {
              kind: "conflict" as const,
              message: `La table ${ex.label} est affectée à une réservation en cours ou à venir. Réaffectez d'abord la réservation.`,
            };
          }

          // 2. Vérifie s'il existe des références historiques (réservations passées, combinaisons, blocs)
          const historyRes = await client.query<{ cnt: number }>(
            `SELECT (
               (SELECT count(*)::int FROM reservation_table_allocations WHERE restaurant_id = $1 AND table_id = $2) +
               (SELECT count(*)::int FROM table_combination_members WHERE restaurant_id = $1 AND table_id = $2) +
               (SELECT count(*)::int FROM occupancy_blocks WHERE restaurant_id = $1 AND table_id = $2)
             )::int AS cnt`,
            [restaurantId, tableId],
          );

          if ((historyRes.rows[0]?.cnt ?? 0) > 0) {
            const archivedNorm = `__arch_${tableId.replace(/-/g, "").slice(0, 24)}`;
            await client.query(
              `UPDATE dining_tables
               SET is_active = false,
                   label_normalized = $3,
                   updated_at = now()
               WHERE id = $1 AND restaurant_id = $2`,
              [tableId, restaurantId, archivedNorm],
            );
            return {
              kind: "ok" as const,
              data: { id: tableId, label: ex.label, mode: "deactivated" as const },
            };
          }

          await client.query(
            `DELETE FROM dining_tables WHERE id = $1 AND restaurant_id = $2`,
            [tableId, restaurantId],
          );
          return {
            kind: "ok" as const,
            data: { id: tableId, label: ex.label, mode: "deleted" as const },
          };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Table introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", outcome.message, requestId);
      }
      if (outcome.kind === "conflict") {
        return apiError(409, "CONFLICT", outcome.message, requestId);
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    logServerError("DELETE /api/v1/restaurants/[id]/tables/[tableId] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
