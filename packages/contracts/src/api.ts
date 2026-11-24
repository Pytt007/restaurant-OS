import { z } from "zod";

/**
 * Codes d'erreur REST /api/v1 — 04_Contrats_API.md §A et §K (V4.2)
 */
export const API_ERROR_CODES = [
  // Socle V4.1
  "INVALID_INPUT",
  "AUTH_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "LINK_EXPIRED",
  "BUSINESS_RULE",
  "RATE_LIMITED",
  "PROVIDER_UNAVAILABLE",
  // Portabilité V4.2 (DEC-081..090)
  "INVALID_FILE_FORMAT",
  "FILE_TOO_LARGE",
  "INVALID_MAPPING",
  "INVALID_ROW",
  "IMPORT_PREVIEW_STALE",
  "DUPLICATE_SOURCE_RECORD",
  "OCCUPANCY_CONFLICT",
  "STARTER_QUOTA_EXCEEDED",
  "DATA_PORTABILITY_FORBIDDEN",
  "ARTIFACT_EXPIRED",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const apiErrorDetailSchema = z.object({
  field: z.string(),
  reason: z.string(),
});

export const apiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.enum(API_ERROR_CODES),
    message: z.string(),
    requestId: z.string().min(1),
    details: z.array(apiErrorDetailSchema).optional(),
  }),
});

export type ApiErrorEnvelope = z.infer<typeof apiErrorEnvelopeSchema>;

export const apiMetaSchema = z.object({
  requestId: z.string().min(1),
  pagination: z
    .object({
      nextCursor: z.string().nullable(),
      limit: z.number().int().positive(),
    })
    .optional(),
});

export function createSuccessEnvelopeSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    data: dataSchema,
    meta: apiMetaSchema.optional(),
  });
}

export const healthResponseDataSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("restaurant-os-api"),
  apiVersion: z.literal("v1"),
  timestampUtc: z.string().datetime(),
  pricingPublicEnabled: z.boolean(),
  realPaymentsEnabled: z.boolean(),
});

export type HealthResponseData = z.infer<typeof healthResponseDataSchema>;
