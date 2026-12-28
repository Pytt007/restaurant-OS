import { apiError, getRequestId, logServerError } from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import { isMissingLogoColumnError } from "@/lib/restaurant-logo";
import { withPublicSlugLookup } from "@ros/db";

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;

/**
 * GET /api/v1/public/restaurants/{slug}/logo
 * Sert publiquement le logo d'un restaurant actif (page /r/{slug}, /widget/{slug},
 * /reservations/{ref}, reçus et e-mails clients).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug } = await context.params;
    const normalizedSlug = slug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      return apiError(404, "NOT_FOUND", "Logo introuvable.", requestId);
    }

    return await withAppPool(async (pool) => {
      const logo = await withPublicSlugLookup(pool, normalizedSlug, async (client) => {
        try {
          const res = await client.query<{
            status: string;
            logo_bytes: Buffer | Uint8Array | null;
            logo_mime_type: string | null;
            logo_updated_at: Date | null;
          }>(
            `SELECT status, logo_bytes, logo_mime_type, logo_updated_at
             FROM restaurants
             WHERE slug = $1
             LIMIT 1`,
            [normalizedSlug],
          );
          const row = res.rows[0];
          if (!row || row.status !== "active" || !row.logo_bytes || !row.logo_mime_type) {
            return null;
          }
          return {
            bytes: new Uint8Array(row.logo_bytes),
            mimeType: row.logo_mime_type,
            updatedAt: row.logo_updated_at,
          };
        } catch (err) {
          if (isMissingLogoColumnError(err)) return null;
          throw err;
        }
      });

      if (!logo) {
        return apiError(404, "NOT_FOUND", "Logo introuvable.", requestId);
      }

      const etag = logo.updatedAt ? `"logo-${logo.updatedAt.getTime()}"` : undefined;
      if (etag && request.headers.get("if-none-match") === etag) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: etag,
            "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
            "X-Request-ID": requestId,
          },
        });
      }

      return new Response(logo.bytes, {
        status: 200,
        headers: {
          "Content-Type": logo.mimeType,
          "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "cross-origin",
          "X-Request-ID": requestId,
          ...(etag ? { ETag: etag } : {}),
        },
      });
    });
  } catch (error) {
    logServerError("GET /api/v1/public/restaurants/[slug]/logo failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
