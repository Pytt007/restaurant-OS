import { PLAN_ENTITLEMENTS_V42, type PlanCode } from "./index";

/**
 * Restaurant OS — Règles pures Lot 5 (L05) :
 * Entitlements widget (Starter interdit, Pro/Premium autorisés — DEC-009),
 * validation stricte des origines CORS/CSP (zéro wildcard `*`, HTTPS obligatoire hors dev/test local).
 */

export const MAX_WIDGET_ALLOWED_ORIGINS = 20 as const;

export function isWidgetEnabledForPlan(planCode: PlanCode): boolean {
  return PLAN_ENTITLEMENTS_V42[planCode].publicWidget;
}

/**
 * Normalise et valide strictement une origine web autorisée pour iframe/CORS widget.
 * - Rejette tout wildcard (`*`), tout chemin/query/fragment et tout schéma non HTTP(S).
 * - Exige `https:` en production (`allowLocalhost = false`).
 * - Autorise `http://localhost[:port]` et `http://127.0.0.1[:port]` uniquement si `allowLocalhost = true`.
 */
export function normalizeAndValidateWidgetOrigin(
  rawOrigin: string,
  options?: { allowLocalhost?: boolean },
): string {
  const allowLocalhost = options?.allowLocalhost ?? false;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.includes("*") || /\s/.test(trimmed)) {
    throw new Error("Origine widget invalide (format attendu : https://exemple.ci, sans wildcard).");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Origine widget invalide (URL malformée).");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Origine widget invalide (identifiants interdits dans l'URL).");
  }

  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new Error(
      "Origine widget invalide : indiquez uniquement l'origine (ex. https://restaurant.ci) sans chemin ni paramètre.",
    );
  }

  const normalizedOrigin = parsed.origin.toLowerCase();
  if (parsed.protocol === "https:") {
    return normalizedOrigin;
  }

  if (
    parsed.protocol === "http:" &&
    allowLocalhost &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  ) {
    return normalizedOrigin;
  }

  throw new Error("Origine widget invalide : le protocole HTTPS est obligatoire.");
}

/**
 * Vérifie si une origine HTTP `Origin` est autorisée pour les appels publics/widget.
 * Match strict exact uniquement — jamais de wildcard `*` ni de suffixe permissif.
 */
export function isOriginAllowedForWidget(params: {
  requestOrigin: string | null;
  planCode: PlanCode;
  allowedOrigins: readonly string[];
  sameOrigin?: string | null;
  trustedSameOrigins?: readonly string[];
}): boolean {
  if (!params.requestOrigin) return true;
  const normalizedReq = params.requestOrigin.trim().toLowerCase();
  if (!normalizedReq || normalizedReq === "null") return false;

  if (params.sameOrigin && normalizedReq === params.sameOrigin.trim().toLowerCase()) {
    return true;
  }
  if (
    params.trustedSameOrigins &&
    params.trustedSameOrigins.some((o) => o.trim().toLowerCase() === normalizedReq)
  ) {
    return true;
  }

  if (!isWidgetEnabledForPlan(params.planCode)) {
    return false;
  }

  return params.allowedOrigins.some((o) => o.trim().toLowerCase() === normalizedReq);
}

/**
 * Valide en fail-closed une directive CSP `frame-ancestors` reçue côté middleware
 * (empêche toute injection de `;`, wildcard `*`, ou schéma non autorisé).
 */
export function isSafeFrameAncestorsDirective(
  directive: string,
  options?: { allowLocalhost?: boolean },
): boolean {
  const trimmed = directive.trim();
  if (trimmed === "frame-ancestors 'none'" || trimmed === "frame-ancestors 'self'") {
    return true;
  }
  if (!trimmed.startsWith("frame-ancestors 'self' ") || trimmed.includes(";") || trimmed.includes("*")) {
    return false;
  }
  const tokens = trimmed.slice("frame-ancestors 'self' ".length).split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > MAX_WIDGET_ALLOWED_ORIGINS) return false;
  return tokens.every((tok) => {
    try {
      return normalizeAndValidateWidgetOrigin(tok, options) === tok.toLowerCase();
    } catch {
      return false;
    }
  });
}

/**
 * Construit la directive CSP `frame-ancestors` pour `/widget/{slug}` :
 * - Starter : `frame-ancestors 'none'` (widget strictement interdit, DEC-009).
 * - Pro/Premium : `frame-ancestors 'self'` + origines explicitement validées en liste blanche.
 */
export function buildWidgetFrameAncestorsDirective(
  planCode: PlanCode,
  allowedOrigins: readonly string[],
  options?: { allowLocalhost?: boolean },
): string {
  if (!isWidgetEnabledForPlan(planCode)) {
    return "frame-ancestors 'none'";
  }

  const safeOrigins: string[] = [];
  for (const raw of allowedOrigins.slice(0, MAX_WIDGET_ALLOWED_ORIGINS)) {
    try {
      const normalized = normalizeAndValidateWidgetOrigin(raw, options);
      if (!safeOrigins.includes(normalized)) {
        safeOrigins.push(normalized);
      }
    } catch {
      // Ignore silencieusement toute origine corrompue en fail-closed
    }
  }

  return safeOrigins.length > 0
    ? `frame-ancestors 'self' ${safeOrigins.join(" ")}`
    : "frame-ancestors 'self'";
}
