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
import {
  putEngagementSettingsBodySchema,
  type GoogleReviewDelayHoursDto,
} from "@ros/contracts";
import { withTenantTransaction, type PoolClient } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

async function hasGoogleReviewColumnsInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_attribute
       WHERE attrelid = to_regclass('public.restaurants')
         AND attname = 'google_review_url'
         AND NOT attisdropped
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

function normalizeDelayHours(raw: unknown): GoogleReviewDelayHoursDto {
  const n = Number(raw);
  if (n === 0 || n === 1 || n === 2 || n === 4 || n === 24) return n;
  return 2;
}

/**
 * GET /api/v1/restaurants/{restaurantId}/engagement-settings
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

          const migrationReady = await hasGoogleReviewColumnsInTx(client);
          if (!migrationReady) {
            return {
              kind: "ok" as const,
              data: {
                restaurantId,
                googleReviewEnabled: false,
                googleReviewUrl: null,
                googleReviewDelayHours: 2 as GoogleReviewDelayHoursDto,
                migrationReady: false,
              },
            };
          }

          const res = await client.query<{
            google_review_enabled: boolean;
            google_review_url: string | null;
            google_review_delay_hours: number;
          }>(
            `SELECT google_review_enabled, google_review_url, google_review_delay_hours
             FROM restaurants
             WHERE id = $1
             LIMIT 1`,
            [restaurantId],
          );
          const row = res.rows[0];
          if (!row) return { kind: "not_found" as const };

          return {
            kind: "ok" as const,
            data: {
              restaurantId,
              googleReviewEnabled: Boolean(row.google_review_enabled),
              googleReviewUrl: row.google_review_url ?? null,
              googleReviewDelayHours: normalizeDelayHours(row.google_review_delay_hours),
              migrationReady: true,
            },
          };
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      if (result.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
      }
      return apiSuccess(result.data, requestId);
    });
  } catch (error) {
    logServerError(
      "GET /api/v1/restaurants/[restaurantId]/engagement-settings failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * PUT /api/v1/restaurants/{restaurantId}/engagement-settings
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

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = putEngagementSettingsBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    const cleanUrl = parsed.data.googleReviewUrl?.trim() || null;
    if (parsed.data.googleReviewEnabled && !cleanUrl) {
      return apiError(
        400,
        "INVALID_INPUT",
        "Renseignez le lien HTTPS de votre fiche Google (https://g.page/r/...) pour activer la relance automatique.",
        requestId,
      );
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
            !actor.isPrimaryOwner &&
            !actorHasPermission(actor, "schedule:write") &&
            !actorHasPermission(actor, "table:write")
          ) {
            return { kind: "forbidden" as const };
          }

          const migrationReady = await hasGoogleReviewColumnsInTx(client);
          if (!migrationReady) {
            return { kind: "migration_missing" as const };
          }

          await client.query(
            `UPDATE restaurants
             SET google_review_enabled = $2,
                 google_review_url = $3,
                 google_review_delay_hours = $4,
                 updated_at = now()
             WHERE id = $1`,
            [
              restaurantId,
              parsed.data.googleReviewEnabled,
              cleanUrl,
              parsed.data.googleReviewDelayHours,
            ],
          );

          await recordAuditEventNonBlockingInTx(client, {
            restaurantId,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            actorUserId: authCtx.user.id,
            eventFamily: "sensitive_settings",
            action: "restaurant.google_review_settings.updated",
            objectKind: "restaurant",
            objectId: restaurantId,
            diff: {
              googleReviewEnabled: parsed.data.googleReviewEnabled,
              hasGoogleReviewUrl: Boolean(cleanUrl),
              googleReviewDelayHours: parsed.data.googleReviewDelayHours,
            },
          });

          return {
            kind: "ok" as const,
            data: {
              restaurantId,
              googleReviewEnabled: parsed.data.googleReviewEnabled,
              googleReviewUrl: cleanUrl,
              googleReviewDelayHours: parsed.data.googleReviewDelayHours,
              migrationReady: true,
            },
          };
        },
        { userId: authCtx.user.id },
      );

      if (result.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
      }
      if (result.kind === "forbidden") {
        return apiError(
          403,
          "FORBIDDEN",
          "Droits insuffisants pour modifier les réglages d'avis Google.",
          requestId,
        );
      }
      if (result.kind === "migration_missing") {
        return apiError(
          422,
          "BUSINESS_RULE",
          "La migration SQL 0019 doit d'abord être appliquée sur PostgreSQL pour enregistrer ce réglage.",
          requestId,
        );
      }

      return apiSuccess(result.data, requestId);
    });
  } catch (error) {
    logServerError(
      "PUT /api/v1/restaurants/[restaurantId]/engagement-settings failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
