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
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import { isLocalhostOriginAllowedInEnv } from "@/lib/widget-cors";
import { putWidgetSettingsBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import {
  buildWidgetFrameAncestorsDirective,
  isWidgetEnabledForPlan,
  normalizeAndValidateWidgetOrigin,
  type PlanCode,
} from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/{restaurantId}/widget-settings (L05 — Pro & Premium, DEC-009)
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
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
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (
            !actorHasPermission(actor, "table:read") &&
            !actorHasPermission(actor, "schedule:write")
          ) {
            return { kind: "forbidden" as const };
          }

          const r = await client.query<{
            slug: string;
            name: string;
            current_plan_code: PlanCode;
            public_description: string | null;
            widget_allowed_origins: string[] | null;
          }>(
            `SELECT slug, name, current_plan_code, public_description, widget_allowed_origins
             FROM restaurants
             WHERE id = $1
             LIMIT 1`,
            [restaurantId],
          );
          const row = r.rows[0];
          if (!row) return { kind: "not_found" as const };

          const widgetEnabled = isWidgetEnabledForPlan(row.current_plan_code);
          const allowedOrigins = Array.isArray(row.widget_allowed_origins)
            ? row.widget_allowed_origins
            : [];
          const frameAncestors = buildWidgetFrameAncestorsDirective(
            row.current_plan_code,
            allowedOrigins,
            { allowLocalhost: isLocalhostOriginAllowedInEnv() },
          );

          return {
            kind: "ok" as const,
            data: {
              slug: row.slug,
              name: row.name,
              planCode: row.current_plan_code,
              widgetEnabled,
              publicDescription: row.public_description,
              widgetAllowedOrigins: allowedOrigins,
              frameAncestors,
              publicBookingPath: `/r/${row.slug}`,
              widgetEmbedPath: widgetEnabled ? `/widget/${row.slug}` : null,
            },
          };
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      if (result.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (result.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", "Permission table:read ou schedule:write requise.", requestId);
      }
      return apiSuccess(result.data, requestId);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[restaurantId]/widget-settings failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * PUT /api/v1/restaurants/{restaurantId}/widget-settings (L05 — Pro & Premium uniquement, DEC-009)
 * - Starter : 403 FORBIDDEN si des origines widget sont soumises
 * - Validation stricte des origines (HTTPS obligatoire hors dev/test, zéro wildcard `*`)
 */
export async function PUT(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = putWidgetSettingsBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const allowLocalhost = isLocalhostOriginAllowedInEnv();
      const normalizedOrigins: string[] = [];
      for (const raw of parsed.data.widgetAllowedOrigins) {
        try {
          const norm = normalizeAndValidateWidgetOrigin(raw, { allowLocalhost });
          if (!normalizedOrigins.includes(norm)) {
            normalizedOrigins.push(norm);
          }
        } catch (err) {
          return apiError(
            400,
            "INVALID_INPUT",
            err instanceof Error ? err.message : "Origine widget invalide.",
            requestId,
          );
        }
      }

      const result = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "schedule:write")) {
            return { kind: "forbidden" as const, message: "Permission schedule:write requise." };
          }

          const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId);
          if (!syncedSub) return { kind: "not_found" as const };

          const widgetEnabled = isWidgetEnabledForPlan(syncedSub.effectivePlanCode);
          if (!widgetEnabled && normalizedOrigins.length > 0) {
            return {
              kind: "forbidden" as const,
              message:
                "Le widget intégrable est réservé aux formules Pro et Premium (Starter non éligible — DEC-009).",
            };
          }

          const nextDescription =
            parsed.data.publicDescription === undefined
              ? undefined
              : parsed.data.publicDescription && parsed.data.publicDescription.trim().length > 0
                ? parsed.data.publicDescription.trim()
                : null;

          const updated = await client.query<{
            slug: string;
            name: string;
            current_plan_code: PlanCode;
            public_description: string | null;
            widget_allowed_origins: string[];
          }>(
            nextDescription === undefined
              ? `UPDATE restaurants
                 SET widget_allowed_origins = $2::text[], updated_at = now()
                 WHERE id = $1
                 RETURNING slug, name, current_plan_code, public_description, widget_allowed_origins`
              : `UPDATE restaurants
                 SET widget_allowed_origins = $2::text[], public_description = $3, updated_at = now()
                 WHERE id = $1
                 RETURNING slug, name, current_plan_code, public_description, widget_allowed_origins`,
            nextDescription === undefined
              ? [restaurantId, normalizedOrigins]
              : [restaurantId, normalizedOrigins, nextDescription],
          );

          const saved = updated.rows[0]!;
          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'widget_settings_updated', 'low', 'success', $3::jsonb)`,
            [
              restaurantId,
              authCtx.user.id,
              JSON.stringify({ originCount: saved.widget_allowed_origins.length }),
            ],
          );

          await recordAuditEventNonBlockingInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            eventFamily: "sensitive_settings",
            action: "widget_settings_updated",
            objectKind: "restaurant",
            objectId: restaurantId,
            diff: {
              originCount: saved.widget_allowed_origins.length,
              descriptionUpdated: nextDescription !== undefined,
              requestId,
            },
          });

          return {
            kind: "ok" as const,
            data: {
              slug: saved.slug,
              name: saved.name,
              planCode: saved.current_plan_code,
              widgetEnabled,
              publicDescription: saved.public_description,
              widgetAllowedOrigins: saved.widget_allowed_origins,
              frameAncestors: buildWidgetFrameAncestorsDirective(
                saved.current_plan_code,
                saved.widget_allowed_origins,
                { allowLocalhost },
              ),
              publicBookingPath: `/r/${saved.slug}`,
              widgetEmbedPath: widgetEnabled ? `/widget/${saved.slug}` : null,
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (result.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (result.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", result.message, requestId);
      }
      return apiSuccess(result.data, requestId);
    });
  } catch (error) {
    logServerError("PUT /api/v1/restaurants/[restaurantId]/widget-settings failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
