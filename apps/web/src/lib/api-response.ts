import "server-only";
import type { ApiErrorCode } from "@ros/contracts";
import { createLogger } from "@ros/observability";
import { NextResponse } from "next/server";
import type { ZodError } from "zod";

const logger = createLogger();

export function getRequestId(request: Request): string {
  return request.headers.get("x-request-id")?.trim() || crypto.randomUUID();
}

function baseHeaders(requestId: string): Record<string, string> {
  return {
    "X-Request-ID": requestId,
    "Cache-Control": "no-store, no-cache, must-revalidate",
    "Referrer-Policy": "no-referrer",
  };
}

export function apiSuccess<T>(data: T, requestId: string, status = 200) {
  return NextResponse.json(
    {
      data,
      meta: { requestId },
    },
    {
      status,
      headers: baseHeaders(requestId),
    },
  );
}

export function apiError(
  status: number,
  code: ApiErrorCode,
  message: string,
  requestId: string,
  details?: Array<{ field: string; reason: string }>,
) {
  return NextResponse.json(
    {
      error: {
        code,
        message,
        requestId,
        ...(details && details.length > 0 ? { details } : {}),
      },
    },
    {
      status,
      headers: baseHeaders(requestId),
    },
  );
}

export function apiValidationError(error: ZodError, requestId: string) {
  const details = error.issues.map((issue) => ({
    field: issue.path.join(".") || "body",
    reason: issue.message,
  }));
  return apiError(400, "INVALID_INPUT", "Les données soumises sont invalides.", requestId, details);
}

export async function parseJsonBody(
  request: Request,
  requestId: string,
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse }> {
  try {
    const body = await request.json();
    return { ok: true, body };
  } catch {
    return {
      ok: false,
      response: apiError(400, "INVALID_INPUT", "Corps JSON invalide.", requestId),
    };
  }
}

export function logServerError(
  message: string,
  requestId: string,
  error: unknown,
  context?: Record<string, unknown>,
) {
  logger.error(message, {
    requestId,
    context: {
      ...context,
      errorName: error instanceof Error ? error.name : "UnknownError",
    },
  });
}
