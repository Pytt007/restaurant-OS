export const PWA_NEVER_CACHE_PREFIXES = ["/api/", "/r/", "/app/", "/admin/"] as const;

export function isPathCacheableByPwa(pathname: string): boolean {
  return !PWA_NEVER_CACHE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function buildSecurityHeaders(pathname: string, requestId: string): Record<string, string> {
  const isPrivateTokenRoute = pathname.startsWith("/r/") || pathname.startsWith("/api/");

  return {
    "X-Request-ID": requestId,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": isPrivateTokenRoute ? "no-referrer" : "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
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
