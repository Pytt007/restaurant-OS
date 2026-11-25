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
import { createZoneBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import {
  PLAN_ENTITLEMENTS_V42,
  canAddActiveZone,
  normalizeEntityName,
  type PlanCode,
} from "@ros/domain";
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
          if (!actorHasPermission(actor, "table:read") && !actorHasPermission(actor, "zone:write")) {
            return { kind: "forbidden" as const };
          }

          const [restRes, zonesRes] = await Promise.all([
            client.query<{ current_plan_code: PlanCode }>(
              `SELECT current_plan_code FROM restaurants WHERE id = $1`,
              [restaurantId],
            ),
            client.query<{
              id: string;
              name: string;
              is_active: boolean;
              sort_order: number;
              tables_count: number;
              active_tables_count: number;
            }>(
              `SELECT z.id, z.name, z.is_active, z.sort_order,
                      count(t.id)::int AS tables_count,
                      count(t.id) FILTER (WHERE t.is_active = true)::int AS active_tables_count
               FROM zones z
               LEFT JOIN dining_tables t ON t.zone_id = z.id AND t.restaurant_id = z.restaurant_id
               WHERE z.restaurant_id = $1
               GROUP BY z.id
               ORDER BY z.sort_order ASC, z.name ASC`,
              [restaurantId],
            ),
          ]);

          const planCode = restRes.rows[0]?.current_plan_code ?? "pro";
          const ent = PLAN_ENTITLEMENTS_V42[planCode];

          return {
            kind: "ok" as const,
            data: {
              planCode,
              maxActiveZones: ent.maxActiveZones,
              floorPlan2D: ent.floorPlan2D,
              canWriteZones: actorHasPermission(actor, "zone:write"),
              zones: zonesRes.rows.map((r) => ({
                id: r.id,
                name: r.name,
                isActive: r.is_active,
                sortOrder: Number(r.sort_order),
                tablesCount: Number(r.tables_count),
                activeTablesCount: Number(r.active_tables_count),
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
    logServerError("GET /api/v1/restaurants/[id]/zones failed", requestId, error);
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

      const parsed = createZoneBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const nameNormalized = normalizeEntityName(parsed.data.name);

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

            // Verrou FOR UPDATE sur le restaurant pour garantir l'entitlement Starter 1 zone en concurrence
            const restRes = await client.query<{ current_plan_code: PlanCode }>(
              `SELECT current_plan_code FROM restaurants WHERE id = $1 FOR UPDATE`,
              [restaurantId],
            );
            const planCode = restRes.rows[0]?.current_plan_code;
            if (!planCode) return { kind: "not_found" as const };

            if (parsed.data.isActive) {
              const countRes = await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM zones WHERE restaurant_id = $1 AND is_active = true`,
                [restaurantId],
              );
              const activeCount = countRes.rows[0]?.cnt ?? 0;
              if (!canAddActiveZone(planCode, activeCount)) {
                return {
                  kind: "plan_limit" as const,
                  message:
                    "La formule Starter est limitée à 1 seule zone active (01_PRD §3, DEC-009). Passez en Pro/Premium pour gérer plusieurs zones.",
                };
              }
            }

            const insertRes = await client.query<{
              id: string;
              name: string;
              is_active: boolean;
              sort_order: number;
            }>(
              `INSERT INTO zones (restaurant_id, name, name_normalized, is_active, sort_order)
               VALUES ($1, $2, $3, $4, $5)
               RETURNING id, name, is_active, sort_order`,
              [
                restaurantId,
                parsed.data.name.trim(),
                nameNormalized,
                parsed.data.isActive,
                parsed.data.sortOrder,
              ],
            );

            const zone = insertRes.rows[0]!;
            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'zone_created', 'low', 'success', $3::jsonb)`,
              [restaurantId, authCtx.user.id, JSON.stringify({ zoneId: zone.id, requestId })],
            );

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
        if (outcome.kind === "forbidden") {
          return apiError(403, "FORBIDDEN", outcome.message, requestId);
        }
        if (outcome.kind === "plan_limit") {
          return apiError(403, "FORBIDDEN", outcome.message, requestId);
        }

        return apiSuccess(outcome.data, requestId, 201);
      } catch (err) {
        if ((err as { code?: string })?.code === "23505") {
          return apiError(409, "CONFLICT", "Une zone portant ce nom existe déjà.", requestId);
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/zones failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
