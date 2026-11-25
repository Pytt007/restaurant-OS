import { isSafeFrameAncestorsDirective } from "@ros/domain";
import { NextResponse, type NextRequest } from "next/server";
import { buildSecurityHeaders, sanitizeRequestId } from "./lib/security-headers";

const WIDGET_SLUG_RE = /^\/widget\/([a-z0-9][a-z0-9-]{1,78}[a-z0-9])(?:\/)?$/i;

/**
 * Résout l'origine interne de confiance pour l'appel middleware -> `/widget-policy`
 * uniquement depuis la configuration serveur (`APP_URL` / `BETTER_AUTH_URL`) ou loopback local,
 * afin d'interdire tout SSRF ou contournement CSP par falsification de `Host`/`X-Forwarded-Host`.
 */
function resolveTrustedInternalOrigin(request: NextRequest): string | null {
  for (const candidate of [process.env.APP_URL, process.env.BETTER_AUTH_URL]) {
    if (!candidate) continue;
    try {
      return new URL(candidate).origin;
    } catch {
      // ignore
    }
  }
  try {
    const parsed = new URL(request.url);
    if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
      return parsed.origin;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function middleware(request: NextRequest) {
  const requestId = sanitizeRequestId(request.headers.get("x-request-id"));
  const pathname = request.nextUrl.pathname;
  const response = NextResponse.next();

  let widgetFrameAncestors: string | undefined;
  let widgetBlocked: boolean | undefined;

  const widgetMatch = WIDGET_SLUG_RE.exec(pathname);
  if (widgetMatch?.[1]) {
    const slug = widgetMatch[1].toLowerCase();
    const internalOrigin = resolveTrustedInternalOrigin(request);
    if (internalOrigin) {
      try {
        const policyUrl = new URL(`/api/v1/public/restaurants/${slug}/widget-policy`, internalOrigin);
        const policyRes = await fetch(policyUrl, {
          headers: { "x-request-id": requestId },
          cache: "no-store",
          signal: AbortSignal.timeout(1500),
        });
        if (policyRes.ok) {
          const json = (await policyRes.json()) as {
            data?: { widgetEnabled?: boolean; frameAncestors?: string };
          };
          const allowLocalhost = (process.env.APP_ENV ?? process.env.NODE_ENV) !== "production";
          if (json.data?.widgetEnabled === false) {
            widgetBlocked = true;
            widgetFrameAncestors = "frame-ancestors 'none'";
          } else if (
            typeof json.data?.frameAncestors === "string" &&
            isSafeFrameAncestorsDirective(json.data.frameAncestors, { allowLocalhost })
          ) {
            widgetFrameAncestors = json.data.frameAncestors;
          } else {
            widgetFrameAncestors = "frame-ancestors 'self'";
          }
        } else if (policyRes.status === 403 || policyRes.status === 404) {
          widgetBlocked = true;
          widgetFrameAncestors = "frame-ancestors 'none'";
        }
      } catch {
        // Fail-closed : sans réponse de politique, seul 'self' est autorisé
        widgetFrameAncestors = "frame-ancestors 'self'";
      }
    } else {
      widgetFrameAncestors = "frame-ancestors 'self'";
    }
  }

  const headers = buildSecurityHeaders(pathname, requestId, {
    ...(widgetFrameAncestors !== undefined ? { widgetFrameAncestors } : {}),
    ...(widgetBlocked !== undefined ? { widgetBlocked } : {}),
  });
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
