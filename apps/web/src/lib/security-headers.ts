export const PWA_NEVER_CACHE_PREFIXES = [
  "/api/",
  "/r/",
  "/reservations/",
  "/invitations/",
  "/reinitialiser-mot-de-passe",
  "/verifier-email",
  "/widget/",
  "/app/",
  "/admin/",
] as const;

export function isPathCacheableByPwa(pathname: string): boolean {
  return !PWA_NEVER_CACHE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function buildWidgetCspHeader(frameAncestorsDirective: string): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    frameAncestorsDirective,
  ].join("; ");
}

export function buildProductionAppCspHeader(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

export const REQUEST_ID_SAFE_REGEX = /^[a-zA-Z0-9._:-]{1,128}$/;

export function sanitizeRequestId(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (trimmed && REQUEST_ID_SAFE_REGEX.test(trimmed)) {
    return trimmed;
  }
  return crypto.randomUUID();
}

export function buildSecurityHeaders(
  pathname: string,
  requestId: string,
  options?: { widgetFrameAncestors?: string; widgetBlocked?: boolean },
): Record<string, string> {
  const safeRequestId = sanitizeRequestId(requestId);
  const isWidgetRoute = pathname.startsWith("/widget/");
  const isInvitationRoute = pathname.startsWith("/invitations/");
  const isPasswordResetRoute = pathname.startsWith("/reinitialiser-mot-de-passe");
  const isEmailVerifyRoute = pathname.startsWith("/verifier-email");
  const isPrivateTokenRoute =
    pathname.startsWith("/r/") ||
    pathname.startsWith("/reservations/") ||
    isInvitationRoute ||
    isPasswordResetRoute ||
    isEmailVerifyRoute ||
    pathname.startsWith("/widget/") ||
    pathname.startsWith("/api/");

  const headers: Record<string, string> = {
    "X-Request-ID": safeRequestId,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": isPrivateTokenRoute ? "no-referrer" : "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };

  const appEnv = process.env.APP_ENV?.trim().toLowerCase();
  if (appEnv === "production" || appEnv === "staging") {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }

  if (isWidgetRoute) {
    const frameDirective =
      options?.widgetBlocked === true
        ? "frame-ancestors 'none'"
        : (options?.widgetFrameAncestors ?? "frame-ancestors 'self'");
    headers["Content-Security-Policy"] = buildWidgetCspHeader(frameDirective);
    if (options?.widgetBlocked === true) {
      headers["X-Frame-Options"] = "DENY";
    }
    headers["Cache-Control"] = "no-store";
  } else {
    headers["X-Frame-Options"] = "DENY";
    headers["Content-Security-Policy"] =
      appEnv === "production" || appEnv === "staging"
        ? buildProductionAppCspHeader()
        : "frame-ancestors 'none'";
    headers["Cross-Origin-Opener-Policy"] = "same-origin";
    if (pathname.startsWith("/api/") || pathname.startsWith("/app/")) {
      headers["Cross-Origin-Resource-Policy"] = "same-origin";
    }
    if (isInvitationRoute || isPasswordResetRoute || isEmailVerifyRoute) {
      headers["Cache-Control"] = "no-store";
    }
  }

  return headers;
}

/**
 * Résolution IP client compatible Cloudflare Workers (CF-Connecting-IP prioritaire)
 * exigée par design/03_Compatibilite_et_tests.md pour Better Auth rate-limiting.
 */
export function resolveClientIp(headers: Headers): string {
  const cfIp = headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const xff = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xff) return xff;
  return "127.0.0.1";
}
