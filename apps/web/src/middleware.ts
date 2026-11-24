import { NextResponse, type NextRequest } from "next/server";
import { buildSecurityHeaders } from "./lib/security-headers";

export function middleware(request: NextRequest) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
  const response = NextResponse.next();

  const headers = buildSecurityHeaders(request.nextUrl.pathname, requestId);
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
