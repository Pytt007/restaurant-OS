import "server-only";
import { apiError, logServerError } from "@/lib/api-response";
import { PortabilityEngineError } from "@/lib/portability-engine";
import { z } from "zod";

export const uuidParamSchema = z.string().uuid();

export function mapPortabilityError(
  error: unknown,
  requestId: string,
  logLabel: string,
): Response {
  if (error instanceof PortabilityEngineError) {
    return apiError(error.status, error.code, error.message, requestId, error.details);
  }
  logServerError(logLabel, requestId, error);
  return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
}
