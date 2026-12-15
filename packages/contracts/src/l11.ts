import { z } from "zod";

/**
 * Contrats Zod & DTOs Lot 11 (L11) — Portabilité & Migration V4.2
 * Références : 04_Contrats_API.md §K, 17_Portabilite_et_migration.md, DEC-081 à DEC-090.
 */

export const importEntityKindSchema = z.enum([
  "customers",
  "reservations_history",
  "reservations_future",
  "zones_tables",
  "schedules",
  "zone_floor_elements",
]);
export type ImportEntityKindDto = z.infer<typeof importEntityKindSchema>;

export const migrationJobTypeSchema = z.enum(["import", "export"]);
export type MigrationJobTypeDto = z.infer<typeof migrationJobTypeSchema>;

export const migrationJobStatusSchema = z.enum([
  "draft",
  "uploaded",
  "mapped",
  "previewed",
  "committing",
  "completed",
  "failed",
  "expired",
  "ready",
  "purged",
]);
export type MigrationJobStatusDto = z.infer<typeof migrationJobStatusSchema>;

export const importRowPreviewStatusSchema = z.enum([
  "ready",
  "duplicate_existing",
  "duplicate_potential",
  "conflict",
  "invalid",
  "to_review",
  "excluded",
]);
export type ImportRowPreviewStatusDto = z.infer<typeof importRowPreviewStatusSchema>;

export const importRowOutcomeSchema = z.enum([
  "pending",
  "imported",
  "skipped_duplicate",
  "skipped_excluded",
  "rejected",
  "failed",
]);
export type ImportRowOutcomeDto = z.infer<typeof importRowOutcomeSchema>;

export const createImportJobBodySchema = z.object({
  sourceLabel: z.string().trim().min(1).max(120),
  entityKind: importEntityKindSchema.optional(),
  sourceTimezone: z.string().trim().min(2).max(64).optional(),
});
export type CreateImportJobBody = z.infer<typeof createImportJobBodySchema>;

export const uploadImportSourceJsonBodySchema = z.object({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().max(120).optional(),
  encoding: z.enum(["utf8", "base64"]).default("utf8"),
  content: z.string().min(1),
});
export type UploadImportSourceJsonBody = z.infer<typeof uploadImportSourceJsonBodySchema>;

export const importColumnMappingEntrySchema = z.object({
  sourceColumn: z.string().trim().min(1).max(120),
  targetField: z.string().trim().min(1).max(80),
});
export type ImportColumnMappingEntryDto = z.infer<typeof importColumnMappingEntrySchema>;

export const putImportMappingBodySchema = z.object({
  entityKind: importEntityKindSchema,
  sourceTimezone: z.string().trim().min(2).max(64).default("Africa/Abidjan"),
  includeOrdinaryNotes: z.boolean().default(false),
  mappings: z.array(importColumnMappingEntrySchema).min(1).max(40),
});
export type PutImportMappingBody = z.infer<typeof putImportMappingBodySchema>;

export const previewImportJobBodySchema = z
  .object({
    excludeRowNumbers: z.array(z.number().int().positive()).max(20000).optional(),
  })
  .optional();
export type PreviewImportJobBody = z.infer<typeof previewImportJobBodySchema>;

export const commitImportJobBodySchema = z.object({
  previewVersion: z.string().regex(/^[a-f0-9]{64}$/),
  selectedRowNumbers: z.array(z.number().int().positive()).min(1).max(20000),
  confirmNoNotifications: z.literal(true),
  confirmOwnerResponsibility: z.literal(true),
  currentPassword: z.string().min(1).max(200).optional(),
});
export type CommitImportJobBody = z.infer<typeof commitImportJobBodySchema>;

export const createExportJobBodySchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    currentPassword: z.string().min(1).max(200).optional(),
  })
  .optional();
export type CreateExportJobBody = z.infer<typeof createExportJobBodySchema>;

export const createExportDownloadLinkBodySchema = z
  .object({
    currentPassword: z.string().min(1).max(200).optional(),
  })
  .optional();
export type CreateExportDownloadLinkBody = z.infer<typeof createExportDownloadLinkBodySchema>;

export interface ImportPreviewSummaryDto {
  totalRows: number;
  readyCount: number;
  duplicateExistingCount: number;
  duplicatePotentialCount: number;
  conflictCount: number;
  invalidCount: number;
  toReviewCount: number;
  excludedCount: number;
  historicalCount: number;
  futureCount: number;
  estimatedQuotaUnits: number;
  starterQuotaRemaining: number | null;
  starterQuotaMax: number | null;
  starterQuotaExceeded: boolean;
  canCreateNewReservations: boolean;
  warnings: string[];
}

export interface ImportCommitSummaryDto {
  importedCount: number;
  skippedDuplicateCount: number;
  skippedExcludedCount: number;
  rejectedCount: number;
  quotaUnitsConsumed: number;
  notificationsSent: 0;
  committedAt: string;
}

export interface ImportJobDto {
  id: string;
  restaurantId: string;
  type: "import";
  entityKind: ImportEntityKindDto | null;
  status: MigrationJobStatusDto;
  sourceLabel: string;
  sourceFilename: string | null;
  sourceFormat: "csv" | "xlsx" | null;
  sourceTimezone: string;
  fileSha256: string | null;
  fileSizeBytes: number | null;
  detectedHeaders: string[];
  totalRows: number;
  previewVersion: string | null;
  includeOrdinaryNotes: boolean;
  mappings: ImportColumnMappingEntryDto[];
  previewSummary: ImportPreviewSummaryDto | null;
  commitSummary: ImportCommitSummaryDto | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface ImportRowResultDto {
  id: string;
  rowNumber: number;
  entityType: ImportEntityKindDto;
  sourceExternalId: string | null;
  normalizedFingerprint: string | null;
  previewStatus: ImportRowPreviewStatusDto;
  outcome: ImportRowOutcomeDto;
  errorCode: string | null;
  targetRecordId: string | null;
  redactedDetails: Record<string, unknown>;
}

export interface ImportResultsPageDto {
  jobId: string;
  status: MigrationJobStatusDto;
  previewVersion: string | null;
  total: number;
  rows: ImportRowResultDto[];
  nextCursor: string | null;
}

export interface ExportManifestFileDto {
  filename: string;
  rowCount: number;
  sha256: string;
  byteSize: number;
  columns: string[];
}

export interface ExportJobDto {
  id: string;
  restaurantId: string;
  type: "export";
  status: MigrationJobStatusDto;
  sourceLabel: string;
  formatVersion: string;
  fileSha256: string | null;
  byteSize: number | null;
  purgeAt: string | null;
  purgedAt: string | null;
  downloadCount: number;
  lastDownloadedAt: string | null;
  isExpiredOrPurged: boolean;
  manifest: {
    formatVersion: string;
    exportedAtUtc: string;
    restaurantId: string;
    restaurantSlug: string;
    timezone: string;
    currency: "XOF";
    excludedSecrets: string[];
    files: ExportManifestFileDto[];
  } | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ExportDownloadLinkDto {
  jobId: string;
  downloadUrl: string;
  expiresAt: string;
  ttlMinutes: number;
  fileSha256: string;
  byteSize: number;
}

export interface ImportJobsListDto {
  restaurant: {
    id: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
  };
  jobs: ImportJobDto[];
}

export interface ExportJobsListDto {
  restaurant: {
    id: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
    subscriptionState: string;
  };
  jobs: ExportJobDto[];
}
