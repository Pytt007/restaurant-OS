import "server-only";
import { apiError } from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import { loadPublicDepositPolicyInTx } from "@/lib/deposit-policy-db";
import {
  buildRestaurantLogoPublicUrl,
  isMissingLogoColumnError,
} from "@/lib/restaurant-logo";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import type { PublicDepositPolicyDto } from "@ros/contracts";
import { withPublicSlugLookup, withTenantTransaction } from "@ros/db";
import { isOriginAllowedForWidget, type PlanCode } from "@ros/domain";

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;

export interface PublicWidgetContext {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  planCode: PlanCode;
  confirmationMode: "auto" | "manual";
  pendingTtlMinutes: number;
  selfCancelCutoffHours: number;
  publicDescription: string | null;
  widgetAllowedOrigins: string[];
  logoUrl: string | null;
  depositPolicy: PublicDepositPolicyDto | null;
}

export function isLocalhostOriginAllowedInEnv(): boolean {
  const env = process.env.APP_ENV ?? process.env.NODE_ENV ?? "development";
  return env !== "production";
}

/**
 * Résout les origines « same-origin » de confiance EXCLUSIVEMENT depuis la configuration
 * serveur (`APP_URL` et `BETTER_AUTH_URL`).
 *
 * SÉCURITÉ CRITIQUE :
 * Ne lit JAMAIS `Host`, `X-Forwarded-Host` ni `X-Forwarded-Proto` provenant de la requête,
 * afin d'empêcher tout contournement CORS/CSP par falsification d'en-têtes.
 */
export function resolveTrustedSameOrigins(): string[] {
  const origins: string[] = [];
  for (const candidate of [process.env.APP_URL, process.env.BETTER_AUTH_URL]) {
    if (!candidate) continue;
    try {
      const origin = new URL(candidate).origin.toLowerCase();
      if (!origins.includes(origin)) origins.push(origin);
    } catch {
      // Ignore une URL d'environnement malformée
    }
  }
  return origins;
}

export function resolveRequestSameOrigin(): string | null {
  return resolveTrustedSameOrigins()[0] ?? null;
}

/**
 * Charge le contexte minimal public d'un restaurant par slug en lecture seule (RLS `app.public_restaurant_slug`).
 * Ne lit ni l'équipe, ni le CRM, ni les tables, ni les secrets.
 */
export async function loadPublicRestaurantBySlug(slug: string): Promise<PublicWidgetContext | null> {
  const normalizedSlug = slug.trim().toLowerCase();
  if (!SLUG_REGEX.test(normalizedSlug)) return null;

  return withAppPool(async (pool) => {
    const base = await withPublicSlugLookup(pool, normalizedSlug, async (client) => {
      type PublicRestRow = {
        id: string;
        slug: string;
        name: string;
        status: "draft" | "active" | "suspended" | "closed";
        timezone: string;
        current_plan_code: PlanCode;
        confirmation_mode: "auto" | "manual";
        pending_ttl_minutes: number;
        self_cancel_cutoff_hours: number;
        public_description: string | null;
        widget_allowed_origins: string[] | null;
        logo_updated_at?: Date | null;
      };
      let res;
      try {
        res = await client.query<PublicRestRow>(
          `SELECT id, slug, name, status, timezone, current_plan_code, confirmation_mode,
                  pending_ttl_minutes, self_cancel_cutoff_hours, public_description,
                  widget_allowed_origins, logo_updated_at
           FROM restaurants
           WHERE slug = $1
           LIMIT 1`,
          [normalizedSlug],
        );
      } catch (err) {
        if (!isMissingLogoColumnError(err)) throw err;
        res = await client.query<PublicRestRow>(
          `SELECT id, slug, name, status, timezone, current_plan_code, confirmation_mode,
                  pending_ttl_minutes, self_cancel_cutoff_hours, public_description,
                  widget_allowed_origins
           FROM restaurants
           WHERE slug = $1
           LIMIT 1`,
          [normalizedSlug],
        );
      }
      const row = res.rows[0];
      // P0-1 : aucune exposition publique ni widget tant que l'établissement n'est pas explicitement actif
      if (!row || row.status !== "active") return null;
      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        timezone: row.timezone,
        planCode: row.current_plan_code,
        confirmationMode: row.confirmation_mode,
        pendingTtlMinutes: Number(row.pending_ttl_minutes),
        selfCancelCutoffHours: Number(row.self_cancel_cutoff_hours),
        publicDescription: row.public_description,
        widgetAllowedOrigins: Array.isArray(row.widget_allowed_origins)
          ? row.widget_allowed_origins
          : [],
        logoUrl: buildRestaurantLogoPublicUrl(row.slug, row.logo_updated_at),
      };
    });

    if (!base) return null;

    // Synchronisation inline de l'abonnement (DEC-052 : descente Pro->Starter coupe immédiatement widget CORS/CSP)
    const tenantSnapshot = await withTenantTransaction(pool, base.id, async (tc) => {
      const synced = await syncAndLoadRestaurantSubscriptionInTx(tc, base.id);
      const depositPolicy = await loadPublicDepositPolicyInTx(tc, base.id);
      return { synced, depositPolicy };
    });
    if (tenantSnapshot.synced && tenantSnapshot.synced.restaurant.status !== "active") {
      return null;
    }
    return {
      ...base,
      planCode: tenantSnapshot.synced?.effectivePlanCode ?? base.planCode,
      depositPolicy: tenantSnapshot.depositPolicy,
    };
  });
}

/**
 * Applique strictement les en-têtes CORS widget sur une réponse publique (JAMAIS `*`, JAMAIS `Credentials: true`).
 */
export function applyPublicWidgetCors(
  response: Response,
  request: Request,
  ctx: Pick<PublicWidgetContext, "planCode" | "widgetAllowedOrigins">,
  allowedMethods: string,
): Response {
  const reqOrigin = request.headers.get("origin");
  if (!reqOrigin) return response;

  const trustedSameOrigins = resolveTrustedSameOrigins();
  const allowed = isOriginAllowedForWidget({
    requestOrigin: reqOrigin,
    planCode: ctx.planCode,
    allowedOrigins: ctx.widgetAllowedOrigins,
    trustedSameOrigins,
  });

  if (allowed) {
    response.headers.set("Access-Control-Allow-Origin", reqOrigin);
    response.headers.set("Vary", "Origin");
    response.headers.set("Access-Control-Allow-Methods", allowedMethods);
    response.headers.set(
      "Access-Control-Allow-Headers",
      "Content-Type, Idempotency-Key, X-Request-ID",
    );
    response.headers.set("Access-Control-Max-Age", "600");
  }
  return response;
}

/**
 * Gère le preflight CORS `OPTIONS` sur les endpoints publics du widget (strict allowlist Pro/Premium).
 */
export async function handlePublicWidgetPreflight(
  request: Request,
  slug: string,
  allowedMethods: string,
  requestId: string,
): Promise<Response> {
  const reqOrigin = request.headers.get("origin");
  const ctx = await loadPublicRestaurantBySlug(slug);
  if (!ctx) {
    return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
  }
  const trustedSameOrigins = resolveTrustedSameOrigins();
  const allowed = isOriginAllowedForWidget({
    requestOrigin: reqOrigin,
    planCode: ctx.planCode,
    allowedOrigins: ctx.widgetAllowedOrigins,
    trustedSameOrigins,
  });
  if (!reqOrigin || !allowed) {
    return apiError(
      403,
      "FORBIDDEN",
      "Origine non autorisée pour le widget de cet établissement.",
      requestId,
    );
  }
  const res = new Response(null, { status: 204 });
  res.headers.set("X-Request-ID", requestId);
  return applyPublicWidgetCors(res, request, ctx, allowedMethods);
}
