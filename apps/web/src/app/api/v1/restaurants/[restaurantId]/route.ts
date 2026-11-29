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
import { updateRestaurantBodySchema } from "@ros/contracts";
import { withTenantTransaction, withUserContextTransaction } from "@ros/db";
import { isValidIanaTimezone } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

interface RestaurantDetailRow {
  id: string;
  organization_id: string;
  slug: string;
  name: string;
  timezone: string;
  status: string;
  activated_at: Date | null;
  primary_owner_user_id: string;
  created_at: Date;
  updated_at: Date;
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

      const result = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const membership = await client.query<{ role_code: string }>(
            `SELECT role_code
             FROM memberships
             WHERE restaurant_id = $1 AND user_id = $2 AND status = 'active'`,
            [restaurantId, authCtx.user.id],
          );

          if (membership.rowCount === 0) {
            return null;
          }

          const rest = await client.query<RestaurantDetailRow>(
            `SELECT id, organization_id, slug, name, timezone, status, activated_at,
                    primary_owner_user_id, created_at, updated_at
             FROM restaurants
             WHERE id = $1`,
            [restaurantId],
          );
          const row = rest.rows[0];
          if (!row) return null;

          return {
            restaurant: row,
            roleCode: membership.rows[0]!.role_code,
          };
        },
        { userId: authCtx.user.id },
      );

      if (!result) {
        // SEC-001 : aucune fuite d'existence ni de PII inter-restaurant
        await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES (NULL, $1, 'cross_tenant_read_denied', 'high', 'denied', $2::jsonb)`,
            [authCtx.user.id, JSON.stringify({ requestId })],
          );
        });
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }

      const r = result.restaurant;
      return apiSuccess(
        {
          id: r.id,
          organizationId: r.organization_id,
          slug: r.slug,
          name: r.name,
          timezone: r.timezone,
          status: r.status,
          activatedAt: r.activated_at ? r.activated_at.toISOString() : null,
          roleCode: result.roleCode,
          isPrimaryOwner: r.primary_owner_user_id === authCtx.user.id,
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        },
        requestId,
        200,
      );
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function PATCH(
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

      const parsed = updateRestaurantBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      if (parsed.data.timezone !== undefined && !isValidIanaTimezone(parsed.data.timezone)) {
        return apiError(
          400,
          "INVALID_INPUT",
          "Fuseau horaire IANA invalide.",
          requestId,
          [{ field: "timezone", reason: "Fuseau IANA non reconnu." }],
        );
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const membership = await client.query<{ role_code: string }>(
            `SELECT role_code
             FROM memberships
             WHERE restaurant_id = $1 AND user_id = $2 AND status = 'active'`,
            [restaurantId, authCtx.user.id],
          );

          if (membership.rowCount === 0) {
            return { kind: "not_found" as const };
          }

          if (membership.rows[0]!.role_code !== "owner") {
            return { kind: "forbidden" as const };
          }

          const updated = await client.query<RestaurantDetailRow>(
            `UPDATE restaurants
             SET name = COALESCE($2, name),
                 timezone = COALESCE($3, timezone),
                 updated_at = now()
             WHERE id = $1
             RETURNING id, organization_id, slug, name, timezone, status, activated_at,
                       primary_owner_user_id, created_at, updated_at`,
            [restaurantId, parsed.data.name ?? null, parsed.data.timezone ?? null],
          );
          const row = updated.rows[0];
          if (!row) return { kind: "not_found" as const };

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'restaurant_updated', 'low', 'success', $3::jsonb)`,
            [
              restaurantId,
              authCtx.user.id,
              JSON.stringify({
                updatedFields: [
                  ...(parsed.data.name !== undefined ? ["name"] : []),
                  ...(parsed.data.timezone !== undefined ? ["timezone"] : []),
                ],
                requestId,
              }),
            ],
          );

          await recordAuditEventNonBlockingInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: row.primary_owner_user_id === authCtx.user.id ? "owner" : "staff",
            eventFamily: "sensitive_settings",
            action: "restaurant_updated",
            objectKind: "restaurant",
            objectId: restaurantId,
            diff: {
              updatedFields: [
                ...(parsed.data.name !== undefined ? ["name"] : []),
                ...(parsed.data.timezone !== undefined ? ["timezone"] : []),
              ],
              timezone: row.timezone,
              requestId,
            },
          });

          return { kind: "ok" as const, row };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES (NULL, $1, 'cross_tenant_write_denied', 'high', 'denied', $2::jsonb)`,
            [authCtx.user.id, JSON.stringify({ requestId })],
          );
        });
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }

      if (outcome.kind === "forbidden") {
        return apiError(
          403,
          "FORBIDDEN",
          "Seul le propriétaire peut modifier ces paramètres d'établissement.",
          requestId,
        );
      }

      const r = outcome.row;
      return apiSuccess(
        {
          id: r.id,
          organizationId: r.organization_id,
          slug: r.slug,
          name: r.name,
          timezone: r.timezone,
          status: r.status,
          activatedAt: r.activated_at ? r.activated_at.toISOString() : null,
          roleCode: "owner" as const,
          isPrimaryOwner: r.primary_owner_user_id === authCtx.user.id,
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        },
        requestId,
        200,
      );
    });
  } catch (error) {
    logServerError("PATCH /api/v1/restaurants/[id] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
