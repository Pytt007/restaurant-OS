import "server-only";
import { sanitizeRequestId } from "@/lib/security-headers";
import type { ApiErrorCode } from "@ros/contracts";
import { createLogger } from "@ros/observability";
import { NextResponse } from "next/server";
import type { ZodError } from "zod";

const logger = createLogger();

export const MAX_JSON_BODY_BYTES = 256 * 1024; // 256 KiB

export function getRequestId(request: Request): string {
  return sanitizeRequestId(request.headers.get("x-request-id"));
}

function baseHeaders(requestId: string): Record<string, string> {
  return {
    "X-Request-ID": sanitizeRequestId(requestId),
    "X-Content-Type-Options": "nosniff",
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
  options?: { maxBytes?: number },
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse }> {
  const maxBytes = options?.maxBytes ?? MAX_JSON_BODY_BYTES;
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return {
        ok: false,
        response: apiError(
          413,
          "INVALID_INPUT",
          "La charge utile dépasse la taille maximale autorisée.",
          requestId,
        ),
      };
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: apiError(400, "INVALID_INPUT", "Corps JSON invalide.", requestId),
    };
  }

  if (new TextEncoder().encode(rawText).byteLength > maxBytes) {
    return {
      ok: false,
      response: apiError(
        413,
        "INVALID_INPUT",
        "La charge utile dépasse la taille maximale autorisée.",
        requestId,
      ),
    };
  }

  try {
    const body = JSON.parse(rawText) as unknown;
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
