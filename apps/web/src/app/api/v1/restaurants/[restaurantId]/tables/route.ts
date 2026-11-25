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
import { createTableBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import {
  PLAN_ENTITLEMENTS_V42,
  canUseFloorPlan2D,
  normalizeEntityName,
  type PlanCode,
} from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

function hasFloorPlan2DCoords(input: {
  posX?: number | null | undefined;
  posY?: number | null | undefined;
  width?: number | null | undefined;
  height?: number | null | undefined;
  rotation?: number | null | undefined;
}): boolean {
  return (
    (input.posX !== undefined && input.posX !== null) ||
    (input.posY !== undefined && input.posY !== null) ||
    (input.width !== undefined && input.width !== null) ||
    (input.height !== undefined && input.height !== null) ||
    (input.rotation !== undefined && input.rotation !== null)
  );
}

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
          if (!actorHasPermission(actor, "table:read")) {
            return { kind: "forbidden" as const };
          }

          const [restRes, zonesRes, tablesRes, combosRes, comboMembersRes, blocksRes] =
            await Promise.all([
              client.query<{
                id: string;
                name: string;
                timezone: string;
                current_plan_code: PlanCode;
              }>(
                `SELECT id, name, timezone, current_plan_code FROM restaurants WHERE id = $1`,
                [restaurantId],
              ),
              client.query<{
                id: string;
                name: string;
                is_active: boolean;
                sort_order: number;
              }>(
                `SELECT id, name, is_active, sort_order
                 FROM zones
                 WHERE restaurant_id = $1
                 ORDER BY sort_order ASC, name ASC`,
                [restaurantId],
              ),
              client.query<{
                id: string;
                zone_id: string;
                zone_name: string;
                zone_is_active: boolean;
                label: string;
                min_capacity: number;
                max_capacity: number;
                is_active: boolean;
                pos_x: string | null;
                pos_y: string | null;
                width: string | null;
                height: string | null;
                rotation: string | null;
              }>(
                `SELECT t.id, t.zone_id, z.name AS zone_name, z.is_active AS zone_is_active,
                        t.label, t.min_capacity, t.max_capacity, t.is_active,
                        t.pos_x::text, t.pos_y::text, t.width::text, t.height::text, t.rotation::text
                 FROM dining_tables t
                 INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
                 WHERE t.restaurant_id = $1
                 ORDER BY z.sort_order ASC, t.label ASC`,
                [restaurantId],
              ),
              client.query<{
                id: string;
                name: string;
                min_capacity: number;
                total_capacity: number;
                is_active: boolean;
              }>(
                `SELECT id, name, min_capacity, total_capacity, is_active
                 FROM table_combinations
                 WHERE restaurant_id = $1
                 ORDER BY name ASC`,
                [restaurantId],
              ),
              client.query<{ combination_id: string; table_id: string; table_label: string }>(
                `SELECT m.combination_id, m.table_id, t.label AS table_label
                 FROM table_combination_members m
                 INNER JOIN dining_tables t ON t.id = m.table_id AND t.restaurant_id = m.restaurant_id
                 WHERE m.restaurant_id = $1
                 ORDER BY t.label ASC`,
                [restaurantId],
              ),
              client.query<{
                id: string;
                table_id: string;
                table_label: string;
                starts_at: Date;
                ends_at: Date;
                reason: string;
                block_kind: string;
                active: boolean;
              }>(
                `SELECT b.id, b.table_id, t.label AS table_label,
                        lower(b.period) AS starts_at, upper(b.period) AS ends_at,
                        b.reason, b.block_kind, b.active
                 FROM occupancy_blocks b
                 INNER JOIN dining_tables t ON t.id = b.table_id AND t.restaurant_id = b.restaurant_id
                 WHERE b.restaurant_id = $1 AND b.active = true
                 ORDER BY lower(b.period) ASC`,
                [restaurantId],
              ),
            ]);

          const rest = restRes.rows[0];
          if (!rest) return { kind: "not_found" as const };
          const ent = PLAN_ENTITLEMENTS_V42[rest.current_plan_code];

          const membersByCombo = new Map<string, Array<{ tableId: string; label: string }>>();
          for (const row of comboMembersRes.rows) {
            const list = membersByCombo.get(row.combination_id) ?? [];
            list.push({ tableId: row.table_id, label: row.table_label });
            membersByCombo.set(row.combination_id, list);
          }

          return {
            kind: "ok" as const,
            data: {
              restaurant: {
                id: rest.id,
                name: rest.name,
                timezone: rest.timezone,
                planCode: rest.current_plan_code,
              },
              entitlements: {
                maxActiveZones: ent.maxActiveZones,
                floorPlan2D: ent.floorPlan2D,
              },
              permissions: {
                canWriteTables: actorHasPermission(actor, "table:write"),
                canWriteZones: actorHasPermission(actor, "zone:write"),
              },
              zones: zonesRes.rows.map((zRow) => ({
                id: zRow.id,
                name: zRow.name,
                isActive: zRow.is_active,
                sortOrder: Number(zRow.sort_order),
              })),
              tables: tablesRes.rows.map((tRow) => ({
                id: tRow.id,
                zoneId: tRow.zone_id,
                zoneName: tRow.zone_name,
                zoneIsActive: tRow.zone_is_active,
                label: tRow.label,
                minCapacity: Number(tRow.min_capacity),
                maxCapacity: Number(tRow.max_capacity),
                isActive: tRow.is_active,
                // Plan 2D exposé uniquement sur Pro/Premium (Starter = gestion en liste)
                layout2d: ent.floorPlan2D
                  ? {
                      posX: tRow.pos_x !== null ? Number(tRow.pos_x) : null,
                      posY: tRow.pos_y !== null ? Number(tRow.pos_y) : null,
                      width: tRow.width !== null ? Number(tRow.width) : null,
                      height: tRow.height !== null ? Number(tRow.height) : null,
                      rotation: tRow.rotation !== null ? Number(tRow.rotation) : null,
                    }
                  : null,
              })),
              combinations: combosRes.rows.map((cRow) => {
                const members = membersByCombo.get(cRow.id) ?? [];
                return {
                  id: cRow.id,
                  name: cRow.name,
                  minCapacity: Number(cRow.min_capacity),
                  totalCapacity: Number(cRow.total_capacity),
                  isActive: cRow.is_active,
                  tableIds: members.map((m) => m.tableId),
                  tableLabels: members.map((m) => m.label),
                };
              }),
              occupancyBlocks: blocksRes.rows.map((bRow) => ({
                id: bRow.id,
                tableId: bRow.table_id,
                tableLabel: bRow.table_label,
                startsAt: new Date(bRow.starts_at).toISOString(),
                endsAt: new Date(bRow.ends_at).toISOString(),
                reason: bRow.reason,
                blockKind: bRow.block_kind,
                active: bRow.active,
              })),
            },
          };
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission table:read requise.", requestId);
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/tables failed", requestId, error);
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

      const parsed = createTableBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const labelNormalized = normalizeEntityName(parsed.data.label);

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

            const restRes = await client.query<{ current_plan_code: PlanCode }>(
              `SELECT current_plan_code FROM restaurants WHERE id = $1`,
              [restaurantId],
            );
            const planCode = restRes.rows[0]?.current_plan_code;
            if (!planCode) return { kind: "not_found" as const };

            if (!canUseFloorPlan2D(planCode) && hasFloorPlan2DCoords(parsed.data)) {
              return {
                kind: "forbidden" as const,
                message:
                  "Les coordonnées de plan de salle 2D sont réservées aux formules Pro et Premium (01_PRD §3).",
              };
            }

            // Vérifie que la zone appartient au restaurant
            const zoneRes = await client.query<{ id: string }>(
              `SELECT id FROM zones WHERE id = $1 AND restaurant_id = $2`,
              [parsed.data.zoneId, restaurantId],
            );
            if (zoneRes.rowCount === 0) {
              return {
                kind: "invalid_zone" as const,
                message: "Zone introuvable dans cet établissement.",
              };
            }

            const allow2D = canUseFloorPlan2D(planCode);
            const insertRes = await client.query<{
              id: string;
              zone_id: string;
              label: string;
              min_capacity: number;
              max_capacity: number;
              is_active: boolean;
              pos_x: string | null;
              pos_y: string | null;
              width: string | null;
              height: string | null;
              rotation: string | null;
            }>(
              `INSERT INTO dining_tables (
                 restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity,
                 is_active, pos_x, pos_y, width, height, rotation
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
               RETURNING id, zone_id, label, min_capacity, max_capacity, is_active,
                         pos_x::text, pos_y::text, width::text, height::text, rotation::text`,
              [
                restaurantId,
                parsed.data.zoneId,
                parsed.data.label.trim(),
                labelNormalized,
                parsed.data.minCapacity,
                parsed.data.maxCapacity,
                parsed.data.isActive,
                allow2D ? (parsed.data.posX ?? null) : null,
                allow2D ? (parsed.data.posY ?? null) : null,
                allow2D ? (parsed.data.width ?? null) : null,
                allow2D ? (parsed.data.height ?? null) : null,
                allow2D ? (parsed.data.rotation ?? null) : null,
              ],
            );

            const t = insertRes.rows[0]!;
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
                      posX: t.pos_x !== null ? Number(t.pos_x) : null,
                      posY: t.pos_y !== null ? Number(t.pos_y) : null,
                      width: t.width !== null ? Number(t.width) : null,
                      height: t.height !== null ? Number(t.height) : null,
                      rotation: t.rotation !== null ? Number(t.rotation) : null,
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
        if (outcome.kind === "invalid_zone") {
          return apiError(400, "INVALID_INPUT", outcome.message, requestId);
        }

        return apiSuccess(outcome.data, requestId, 201);
      } catch (err) {
        if ((err as { code?: string })?.code === "23505") {
          return apiError(409, "CONFLICT", "Une table portant ce libellé existe déjà.", requestId);
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/tables failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
