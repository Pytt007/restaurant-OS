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
import { createRestaurantBodySchema } from "@ros/contracts";
import { SYSTEM_ROLE_IDS, withUserContextTransaction } from "@ros/db";
import {
  isValidIanaTimezone,
  isValidRestaurantSlug,
  normalizeRestaurantSlug,
} from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

interface RestaurantRow {
  id: string;
  organization_id: string;
  slug: string;
  name: string;
  timezone: string;
  status: string;
  activated_at: Date | null;
  primary_owner_user_id: string;
  created_at: Date;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ organizationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { organizationId } = await context.params;
    if (!uuidSchema.safeParse(organizationId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant d'organisation invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = createRestaurantBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const normalizedSlug = normalizeRestaurantSlug(parsed.data.slug ?? parsed.data.name);
      if (!isValidRestaurantSlug(normalizedSlug)) {
        return apiError(
          400,
          "INVALID_INPUT",
          "Le slug du restaurant doit contenir entre 3 et 64 caractères alphanumériques (tirets autorisés).",
          requestId,
          [{ field: "slug", reason: "Slug invalide après normalisation." }],
        );
      }

      if (!isValidIanaTimezone(parsed.data.timezone)) {
        return apiError(
          400,
          "INVALID_INPUT",
          "Fuseau horaire IANA invalide.",
          requestId,
          [{ field: "timezone", reason: "Fuseau IANA non reconnu (ex. Africa/Abidjan)." }],
        );
      }

      try {
        const created = await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
          // Vérifie l'accès à l'organisation sous RLS
          const orgCheck = await client.query<{ id: string }>(
            `SELECT id FROM organizations WHERE id = $1 AND status = 'active'`,
            [organizationId],
          );
          if (orgCheck.rowCount === 0) {
            return null;
          }

          const restRes = await client.query<RestaurantRow>(
            `INSERT INTO restaurants (organization_id, slug, name, timezone, status, activated_at, primary_owner_user_id)
             VALUES ($1, $2, $3, $4, 'draft', NULL, $5)
             RETURNING id, organization_id, slug, name, timezone, status, activated_at, primary_owner_user_id, created_at`,
            [organizationId, normalizedSlug, parsed.data.name, parsed.data.timezone, authCtx.user.id],
          );
          const restaurant = restRes.rows[0]!;

          await client.query(
            `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status)
             VALUES ($1, $2, 'owner', $3, 'active')`,
            [authCtx.user.id, restaurant.id, SYSTEM_ROLE_IDS.owner],
          );

          await client.query(
            `INSERT INTO user_active_contexts (session_id, user_id, active_restaurant_id, updated_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (session_id)
             DO UPDATE SET active_restaurant_id = EXCLUDED.active_restaurant_id, updated_at = now()`,
            [authCtx.session.id, authCtx.user.id, restaurant.id],
          );

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'restaurant_created', 'low', 'success', $3::jsonb)`,
            [restaurant.id, authCtx.user.id, JSON.stringify({ organizationId, slug: normalizedSlug, requestId })],
          );

          return restaurant;
        });

        if (!created) {
          return apiError(404, "NOT_FOUND", "Organisation introuvable ou inaccessible.", requestId);
        }

        return apiSuccess(
          {
            id: created.id,
            organizationId: created.organization_id,
            slug: created.slug,
            name: created.name,
            timezone: created.timezone,
            status: created.status,
            activatedAt: created.activated_at ? created.activated_at.toISOString() : null,
            roleCode: "owner" as const,
            isPrimaryOwner: true,
          },
          requestId,
          201,
        );
      } catch (err) {
        const pgErr = err as { code?: string; constraint?: string };
        if (pgErr.code === "23505" && pgErr.constraint === "restaurants_slug_unique") {
          return apiError(
            409,
            "CONFLICT",
            "Ce slug d'établissement est déjà utilisé. Choisissez un autre identifiant.",
            requestId,
            [{ field: "slug", reason: "Déjà réservé." }],
          );
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/organizations/[id]/restaurants failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
