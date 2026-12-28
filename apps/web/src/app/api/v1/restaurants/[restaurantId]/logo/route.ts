import {
  apiError,
  apiSuccess,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  buildRestaurantLogoPublicUrl,
  buildRestaurantLogoStaffUrl,
  isMissingLogoColumnError,
  validateLogoBytes,
  validateLogoDataUrl,
} from "@/lib/restaurant-logo";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/{restaurantId}/logo
 * Sert le logo du restaurant aux membres authentifiés (y compris en statut `draft`).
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

          try {
            const res = await client.query<{
              logo_bytes: Buffer | Uint8Array | null;
              logo_mime_type: string | null;
              logo_updated_at: Date | null;
            }>(
              `SELECT logo_bytes, logo_mime_type, logo_updated_at
               FROM restaurants
               WHERE id = $1
               LIMIT 1`,
              [restaurantId],
            );
            const row = res.rows[0];
            if (!row?.logo_bytes || !row.logo_mime_type) {
              return { kind: "no_logo" as const };
            }
            return {
              kind: "ok" as const,
              bytes: new Uint8Array(row.logo_bytes),
              mimeType: row.logo_mime_type,
              updatedAt: row.logo_updated_at,
            };
          } catch (err) {
            if (isMissingLogoColumnError(err)) return { kind: "no_logo" as const };
            throw err;
          }
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      if (result.kind !== "ok") {
        return apiError(404, "NOT_FOUND", "Logo introuvable.", requestId);
      }

      return new Response(result.bytes, {
        status: 200,
        headers: {
          "Content-Type": result.mimeType,
          "Cache-Control": "private, max-age=300",
          "X-Content-Type-Options": "nosniff",
          "X-Request-ID": requestId,
        },
      });
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[restaurantId]/logo failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * PUT /api/v1/restaurants/{restaurantId}/logo
 * Téléverse ou remplace le logo du restaurant (toutes formules : Starter, Pro, Premium).
 * Accepte `multipart/form-data` (champ `file`) ou JSON `{ dataUrl }`.
 * Contrôle strict des octets magiques (PNG, JPEG, WebP <= 512 Ko, zéro SVG).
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

    const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
    let validation;

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData().catch(() => null);
      const file = formData?.get("file");
      if (!file || typeof file === "string") {
        return apiError(400, "INVALID_INPUT", "Aucun fichier logo fourni.", requestId);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      validation = validateLogoBytes(bytes);
    } else {
      const body = (await request.json().catch(() => null)) as { dataUrl?: unknown } | null;
      if (!body || typeof body.dataUrl !== "string") {
        return apiError(
          400,
          "INVALID_INPUT",
          "Envoyez un fichier image (multipart/form-data) ou un champ JSON dataUrl.",
          requestId,
        );
      }
      validation = validateLogoDataUrl(body.dataUrl);
    }

    if (!validation.ok) {
      const status = validation.code === "PAYLOAD_TOO_LARGE" ? 413 : 400;
      return apiError(status, "INVALID_INPUT", validation.message, requestId);
    }

    const validated = validation.data;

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

          const updated = await client.query<{
            slug: string;
            status: string;
            logo_updated_at: Date;
          }>(
            `UPDATE restaurants
             SET logo_bytes = $1,
                 logo_mime_type = $2,
                 logo_updated_at = now(),
                 updated_at = now()
             WHERE id = $3
             RETURNING slug, status, logo_updated_at`,
            [Buffer.from(validated.bytes), validated.mimeType, restaurantId],
          );

          const row = updated.rows[0];
          if (!row) return { kind: "not_found" as const };

          await recordAuditEventNonBlockingInTx(client, {
            restaurantId,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            actorUserId: authCtx.user.id,
            eventFamily: "sensitive_settings",
            action: "restaurant.logo.updated",
            objectKind: "restaurant",
            objectId: restaurantId,
            diff: {
              mimeType: validated.mimeType,
              sizeBytes: validated.sizeBytes,
            },
          });

          return {
            kind: "ok" as const,
            data: {
              logoUrl:
                row.status === "active"
                  ? buildRestaurantLogoPublicUrl(row.slug, row.logo_updated_at)
                  : buildRestaurantLogoStaffUrl(restaurantId, row.logo_updated_at),
              staffLogoUrl: buildRestaurantLogoStaffUrl(restaurantId, row.logo_updated_at),
              publicLogoUrl:
                row.status === "active"
                  ? buildRestaurantLogoPublicUrl(row.slug, row.logo_updated_at)
                  : null,
              mimeType: validated.mimeType,
              sizeBytes: validated.sizeBytes,
              updatedAt: row.logo_updated_at.toISOString(),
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
          "Droits insuffisants pour modifier le logo de l'établissement.",
          requestId,
        );
      }
      return apiSuccess(result.data, requestId, 200);
    });
  } catch (error) {
    logServerError("PUT /api/v1/restaurants/[restaurantId]/logo failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * DELETE /api/v1/restaurants/{restaurantId}/logo
 * Supprime le logo personnalisé de l'établissement (retour au monogramme par défaut).
 */
export async function DELETE(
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
            !actor.isPrimaryOwner &&
            !actorHasPermission(actor, "schedule:write") &&
            !actorHasPermission(actor, "table:write")
          ) {
            return { kind: "forbidden" as const };
          }

          await client.query(
            `UPDATE restaurants
             SET logo_bytes = NULL,
                 logo_mime_type = NULL,
                 logo_updated_at = NULL,
                 updated_at = now()
             WHERE id = $1`,
            [restaurantId],
          );

          await recordAuditEventNonBlockingInTx(client, {
            restaurantId,
            actorKind: actor.isPrimaryOwner ? "owner" : "staff",
            actorUserId: authCtx.user.id,
            eventFamily: "sensitive_settings",
            action: "restaurant.logo.deleted",
            objectKind: "restaurant",
            objectId: restaurantId,
            diff: {},
          });

          return { kind: "ok" as const };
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
          "Droits insuffisants pour supprimer le logo de l'établissement.",
          requestId,
        );
      }
      return apiSuccess({ logoUrl: null }, requestId, 200);
    });
  } catch (error) {
    logServerError("DELETE /api/v1/restaurants/[restaurantId]/logo failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
