import "server-only";
import { apiError, logServerError } from "@/lib/api-response";
import { PortabilityEngineError } from "@/lib/portability-engine";
import { ObjectStorageConfigError } from "@ros/providers";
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
  if (error instanceof ObjectStorageConfigError) {
    return apiError(503, "PROVIDER_UNAVAILABLE", error.message, requestId);
  }
  logServerError(logLabel, requestId, error);
  return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
}
