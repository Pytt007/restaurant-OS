import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { loadRestaurantAvailabilitySnapshot } from "@/lib/availability-db";
import {
  actorHasPermission,
  generateOpaqueToken,
  hashToken,
  resolveTenantActor,
  type TenantActor,
} from "@/lib/rbac";
import { cleanupExpiredPendingReservationsInTx } from "@/lib/reservation-engine";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import type {
  ApiErrorCode,
  CommitImportJobBody,
  CreateExportJobBody,
  CreateImportJobBody,
  ExportDownloadLinkDto,
  ExportJobDto,
  ExportJobsListDto,
  ImportColumnMappingEntryDto,
  ImportCommitSummaryDto,
  ImportEntityKindDto,
  ImportJobDto,
  ImportJobsListDto,
  ImportPreviewSummaryDto,
  ImportResultsPageDto,
  ImportRowResultDto,
  PreviewImportJobBody,
  PutImportMappingBody,
} from "@ros/contracts";
import type { Pool, PoolClient } from "@ros/db";
import type { ObjectStoragePort } from "@ros/providers";
import {
  AVAILABILITY_POLICY_V42,
  PORTABILITY_LIMITS_V42,
  PortabilityFormatError,
  addDaysToLocalDate,
  buildPortabilityExportZip,
  canAddActiveZone,
  computeImportRowFingerprint,
  computeMonthlyCycleKey,
  evaluateMarketingConsentImport,
  evaluateStarterQuota,
  evaluateTableAllocations,
  isValidIanaTimeZone,
  mapFutureReservationState,
  mapHistoricalReservationState,
  normalizeCustomerEmail,
  normalizeEntityName,
  normalizeImportFloorElementKind,
  normalizeImportPhone,
  normalizeImportTableShape,
  normalizeScheduleTimeStrict,
  parseAllowedDurationMinutes,
  parseBooleanFlag,
  parseImportDateTime,
  parseImportSourceBuffer,
  parseNeutralizedNumber,
  parseStrictBooleanFlag,
  resolveEffectiveServiceWindows,
  sanitizeImportNote,
  utcToLocalDateString,
  validateImportMapping,
  type ActiveOccupancyInterval,
  type ImportEntityKind,
  type ImportRowOutcome,
  type ImportRowPreviewStatus,
  type MigrationJobStatus,
  type PlanCode,
  type PortabilityExportDataset,
  type ReservationState,
} from "@ros/domain";
import { verifyPassword } from "better-auth/crypto";

export class PortabilityEngineError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Array<{ field: string; reason: string }> | undefined;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: Array<{ field: string; reason: string }> | undefined,
  ) {
    super(message);
    this.name = "PortabilityEngineError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

function generatePublicReference(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let out = "ROS-";
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return out;
}

function formatPgDate(raw: Date | string): string {
  return new Date(raw).toISOString();
}

function formatPgTime(raw: string): string {
  return raw.slice(0, 5);
}

/**
 * Contrôle strict DEC-081 / MIG-001 / MIG-002 / MIG-019 / MIG-022 / MIG-027 :
 * - Aucun accès cross-tenant (404 NOT_FOUND si l'utilisateur n'est pas membre actif du restaurant).
 * - Seul le PROPRIÉTAIRE PRINCIPAL détient `data:import`, `data:import:commit`, `data:export`, `data:export:download`
 *   sur Starter, Pro et Premium (y compris en état `restricted` pour l'export).
 * - Un manager, réceptionniste ou rôle personnalisé (même détenteur de `report:export`) reçoit `403 DATA_PORTABILITY_FORBIDDEN`.
 */
export async function requirePortabilityOwner(
  client: PoolClient,
  restaurantId: string,
  userId: string,
  permission: "data:import" | "data:import:commit" | "data:export" | "data:export:download",
): Promise<TenantActor> {
  const actor = await resolveTenantActor(client, restaurantId, userId);
  if (!actor) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.");
  }
  if (!actor.isPrimaryOwner || !actorHasPermission(actor, permission)) {
    throw new PortabilityEngineError(
      403,
      "DATA_PORTABILITY_FORBIDDEN",
      "Les opérations d'import et d'export de portabilité sont strictement réservées au propriétaire principal de l'établissement (DEC-081).",
    );
  }
  return actor;
}

/**
 * Vérification optionnelle du mot de passe propriétaire (réauthentification renforcée UI/API).
 */
export async function verifyOptionalOwnerPassword(
  pool: Pool,
  userId: string,
  currentPassword?: string,
): Promise<void> {
  if (!currentPassword) return;
  const accountRes = await pool.query<{ password: string | null }>(
    `SELECT password FROM auth_account WHERE user_id = $1 AND provider_id = 'credential' LIMIT 1`,
    [userId],
  );
  const storedHash = accountRes.rows[0]?.password;
  if (!storedHash) {
    throw new PortabilityEngineError(
      403,
      "DATA_PORTABILITY_FORBIDDEN",
      "Réauthentification propriétaire impossible.",
    );
  }
  const ok = await verifyPassword({ hash: storedHash, password: currentPassword });
  if (!ok) {
    throw new PortabilityEngineError(
      403,
      "DATA_PORTABILITY_FORBIDDEN",
      "Mot de passe propriétaire incorrect pour confirmer l'opération de portabilité.",
    );
  }
}

async function appendMigrationAuditInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    jobId: string | null;
    actorId: string | null;
    action: string;
    detailsRedacted: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO migration_audit_events (restaurant_id, job_id, actor_id, action, details_redacted)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      params.restaurantId,
      params.jobId,
      params.actorId,
      params.action,
      JSON.stringify(params.detailsRedacted),
    ],
  );
}

interface MigrationJobRow {
  id: string;
  restaurant_id: string;
  type: "import" | "export";
  entity_kind: ImportEntityKind | null;
  status: MigrationJobStatus;
  requested_by_user_id: string;
  source_label: string;
  source_filename: string | null;
  source_mime: string | null;
  source_format: "csv" | "xlsx" | null;
  source_timezone: string;
  file_sha256: string | null;
  file_size_bytes: number | null;
  object_key: string | null;
  source_payload: Buffer | null;
  detected_headers: string[];
  total_rows: number;
  preview_version: string | null;
  preview_summary: Record<string, unknown>;
  commit_summary: Record<string, unknown>;
  metadata_redacted: Record<string, unknown>;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

async function loadJobMappingsInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
): Promise<ImportColumnMappingEntryDto[]> {
  const res = await client.query<{ source_column: string; target_field: string }>(
    `SELECT source_column, target_field
     FROM import_mappings
     WHERE restaurant_id = $1 AND job_id = $2
     ORDER BY target_field ASC`,
    [restaurantId, jobId],
  );
  return res.rows.map((r) => ({
    sourceColumn: r.source_column,
    targetField: r.target_field,
  }));
}

function mapImportJobRowToDto(
  row: MigrationJobRow,
  mappings: ImportColumnMappingEntryDto[],
): ImportJobDto {
  const previewSummary =
    row.preview_summary && Object.keys(row.preview_summary).length > 0
      ? (row.preview_summary as unknown as ImportPreviewSummaryDto)
      : null;
  const commitSummary =
    row.commit_summary && Object.keys(row.commit_summary).length > 0
      ? (row.commit_summary as unknown as ImportCommitSummaryDto)
      : null;

  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    type: "import",
    entityKind: row.entity_kind,
    status: row.status,
    sourceLabel: row.source_label,
    sourceFilename: row.source_filename,
    sourceFormat: row.source_format,
    sourceTimezone: row.source_timezone,
    fileSha256: row.file_sha256,
    fileSizeBytes: row.file_size_bytes,
    detectedHeaders: Array.isArray(row.detected_headers) ? row.detected_headers : [],
    totalRows: Number(row.total_rows ?? 0),
    previewVersion: row.preview_version,
    includeOrdinaryNotes: Boolean(row.metadata_redacted?.includeOrdinaryNotes),
    mappings,
    previewSummary,
    commitSummary,
    expiresAt: formatPgDate(row.expires_at),
    createdAt: formatPgDate(row.created_at),
    updatedAt: formatPgDate(row.updated_at),
    completedAt: row.completed_at ? formatPgDate(row.completed_at) : null,
  };
}

async function loadImportJobRowInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
  options?: { forUpdate?: boolean; includePayload?: boolean },
): Promise<MigrationJobRow | null> {
  const payloadCol = options?.includePayload ? "source_payload" : "NULL::bytea AS source_payload";
  const lockClause = options?.forUpdate ? " FOR UPDATE" : "";
  const res = await client.query<MigrationJobRow>(
    `SELECT id, restaurant_id, type, entity_kind, status, requested_by_user_id,
            source_label, source_filename, source_mime, source_format, source_timezone,
            file_sha256, file_size_bytes, object_key, ${payloadCol},
            detected_headers, total_rows, preview_version, preview_summary,
            commit_summary, metadata_redacted, expires_at, created_at, updated_at, completed_at
     FROM migration_jobs
     WHERE restaurant_id = $1 AND id = $2 AND type = 'import'${lockClause}`,
    [restaurantId, jobId],
  );
  return res.rows[0] ?? null;
}

/**
 * Calcule une empreinte cryptographique de l'état live du restaurant pour détecter toute
 * dérive entre `preview` et `commit` (quota Starter modifié MIG-012, tables/réservations
 * ou clients modifiés hors assistant MIG-024).
 */
async function computeLiveTenantStateDigestInTx(
  client: PoolClient,
  restaurantId: string,
  cycleKey: string,
  effectivePlanCode: PlanCode,
  canCreateNewReservations: boolean,
): Promise<{
  digest: string;
  usedQuotaUnits: number;
  remainingQuotaUnits: number | null;
  maxQuotaUnits: number | null;
}> {
  const ledgerRes = await client.query<{ total_units: number }>(
    `SELECT COALESCE(SUM(units), 0)::int AS total_units
     FROM quota_ledger
     WHERE restaurant_id = $1 AND cycle_key = $2`,
    [restaurantId, cycleKey],
  );
  const usedQuotaUnits = ledgerRes.rows[0]?.total_units ?? 0;
  const quotaEval = evaluateStarterQuota(effectivePlanCode, usedQuotaUnits);

  const countsRes = await client.query<{
    customers_count: number;
    customers_max_upd: string | null;
    reservations_count: number;
    reservations_max_upd: string | null;
    allocations_count: number;
    tables_count: number;
    zones_count: number;
    links_count: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM customers WHERE restaurant_id = $1) AS customers_count,
       (SELECT max(updated_at)::text FROM customers WHERE restaurant_id = $1) AS customers_max_upd,
       (SELECT count(*)::int FROM reservations WHERE restaurant_id = $1) AS reservations_count,
       (SELECT max(updated_at)::text FROM reservations WHERE restaurant_id = $1) AS reservations_max_upd,
       (SELECT count(*)::int FROM reservation_table_allocations WHERE restaurant_id = $1 AND active = true) AS allocations_count,
       (SELECT count(*)::int FROM dining_tables WHERE restaurant_id = $1 AND is_active = true) AS tables_count,
       (SELECT count(*)::int FROM zones WHERE restaurant_id = $1 AND is_active = true) AS zones_count,
       (SELECT count(*)::int FROM external_record_links WHERE restaurant_id = $1) AS links_count`,
    [restaurantId],
  );
  const s = countsRes.rows[0]!;
  const digest = sha256Hex(
    [
      restaurantId,
      cycleKey,
      effectivePlanCode,
      String(canCreateNewReservations),
      String(usedQuotaUnits),
      String(s.customers_count),
      s.customers_max_upd ?? "",
      String(s.reservations_count),
      s.reservations_max_upd ?? "",
      String(s.allocations_count),
      String(s.tables_count),
      String(s.zones_count),
      String(s.links_count),
    ].join("|"),
  );

  return {
    digest,
    usedQuotaUnits,
    remainingQuotaUnits: quotaEval.remainingUnits,
    maxQuotaUnits: quotaEval.maxPerCycle,
  };
}

// ==============================================================================
// IMPORT WORKFLOW (6 ÉTAPES — DEC-082..087, DEC-089, DEC-090)
// ==============================================================================

export async function listImportJobsInTx(
  client: PoolClient,
  restaurantId: string,
): Promise<ImportJobsListDto> {
  const restRes = await client.query<{
    id: string;
    name: string;
    timezone: string;
    current_plan_code: PlanCode;
  }>(
    `SELECT id, name, timezone, current_plan_code FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const jobsRes = await client.query<MigrationJobRow>(
    `SELECT id, restaurant_id, type, entity_kind, status, requested_by_user_id,
            source_label, source_filename, source_mime, source_format, source_timezone,
            file_sha256, file_size_bytes, object_key, NULL::bytea AS source_payload,
            detected_headers, total_rows, preview_version, preview_summary,
            commit_summary, metadata_redacted, expires_at, created_at, updated_at, completed_at
     FROM migration_jobs
     WHERE restaurant_id = $1 AND type = 'import'
     ORDER BY created_at DESC
     LIMIT 30`,
    [restaurantId],
  );

  const jobs: ImportJobDto[] = [];
  for (const row of jobsRes.rows) {
    const mappings = await loadJobMappingsInTx(client, restaurantId, row.id);
    jobs.push(mapImportJobRowToDto(row, mappings));
  }

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      timezone: rest.timezone,
      planCode: rest.current_plan_code,
    },
    jobs,
  };
}

export async function createImportJobInTx(
  client: PoolClient,
  restaurantId: string,
  actorUserId: string,
  body: CreateImportJobBody,
  nowUtc = new Date(),
): Promise<ImportJobDto> {
  const restRes = await client.query<{ timezone: string }>(
    `SELECT timezone FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const sourceTimezone = body.sourceTimezone ?? rest.timezone;
  if (!isValidIanaTimeZone(sourceTimezone)) {
    throw new PortabilityEngineError(
      400,
      "INVALID_INPUT",
      `Fuseau horaire source IANA invalide : ${sourceTimezone}.`,
    );
  }

  const expiresAt = new Date(
    nowUtc.getTime() + PORTABILITY_LIMITS_V42.importJobTtlHours * 60 * 60 * 1000,
  );

  const ins = await client.query<MigrationJobRow>(
    `INSERT INTO migration_jobs (
       restaurant_id, type, entity_kind, status, requested_by_user_id,
       source_label, source_timezone, expires_at
     )
     VALUES ($1, 'import', $2, 'draft', $3, $4, $5, $6::timestamptz)
     RETURNING id, restaurant_id, type, entity_kind, status, requested_by_user_id,
               source_label, source_filename, source_mime, source_format, source_timezone,
               file_sha256, file_size_bytes, object_key, NULL::bytea AS source_payload,
               detected_headers, total_rows, preview_version, preview_summary,
               commit_summary, metadata_redacted, expires_at, created_at, updated_at, completed_at`,
    [
      restaurantId,
      body.entityKind ?? null,
      actorUserId,
      body.sourceLabel.trim(),
      sourceTimezone,
      expiresAt.toISOString(),
    ],
  );

  const job = ins.rows[0]!;
  await appendMigrationAuditInTx(client, {
    restaurantId,
    jobId: job.id,
    actorId: actorUserId,
    action: "import_job_created",
    detailsRedacted: {
      sourceLabel: job.source_label,
      entityKind: job.entity_kind,
      sourceTimezone: job.source_timezone,
    },
  });

  return mapImportJobRowToDto(job, []);
}

export async function getImportJobInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
): Promise<ImportJobDto> {
  const row = await loadImportJobRowInTx(client, restaurantId, jobId);
  if (!row) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Job d'import introuvable.");
  }
  const mappings = await loadJobMappingsInTx(client, restaurantId, jobId);
  return mapImportJobRowToDto(row, mappings);
}

export async function uploadImportSourceInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
  actorUserId: string,
  input: { filename: string; mimeType?: string | null; bytes: Uint8Array },
  nowUtc = new Date(),
): Promise<ImportJobDto> {
  const job = await loadImportJobRowInTx(client, restaurantId, jobId, { forUpdate: true });
  if (!job) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Job d'import introuvable.");
  }
  if (job.status === "completed") {
    throw new PortabilityEngineError(
      409,
      "CONFLICT",
      "Ce job d'import est déjà finalisé et ne peut plus être modifié.",
    );
  }
  if (new Date(job.expires_at).getTime() <= nowUtc.getTime()) {
    throw new PortabilityEngineError(410, "ARTIFACT_EXPIRED", "Ce job d'import a expiré.");
  }

  let parsed;
  try {
    parsed = parseImportSourceBuffer(input.filename, input.bytes, input.mimeType);
  } catch (err) {
    if (err instanceof PortabilityFormatError) {
      await appendMigrationAuditInTx(client, {
        restaurantId,
        jobId,
        actorId: actorUserId,
        action: "import_source_rejected",
        detailsRedacted: {
          code: err.code,
          byteSize: input.bytes.byteLength,
        },
      });
      throw new PortabilityEngineError(err.status, err.code, err.message);
    }
    throw err;
  }

  const fileSha256 = sha256Hex(input.bytes);
  const objectKey = `imports/${restaurantId}/${jobId}/${fileSha256.slice(0, 16)}.${parsed.format}`;

  // Réinitialise l'aperçu éventuel précédent
  await client.query(`DELETE FROM import_rows WHERE restaurant_id = $1 AND job_id = $2`, [
    restaurantId,
    jobId,
  ]);

  const upd = await client.query<MigrationJobRow>(
    `UPDATE migration_jobs
     SET status = 'uploaded',
         source_filename = $3,
         source_mime = $4,
         source_format = $5,
         file_sha256 = $6,
         file_size_bytes = $7,
         object_key = $8,
         source_payload = $9,
         detected_headers = $10::jsonb,
         total_rows = $11,
         preview_version = NULL,
         preview_summary = '{}'::jsonb,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, type, entity_kind, status, requested_by_user_id,
               source_label, source_filename, source_mime, source_format, source_timezone,
               file_sha256, file_size_bytes, object_key, NULL::bytea AS source_payload,
               detected_headers, total_rows, preview_version, preview_summary,
               commit_summary, metadata_redacted, expires_at, created_at, updated_at, completed_at`,
    [
      restaurantId,
      jobId,
      input.filename.trim().slice(0, 255),
      (input.mimeType ?? (parsed.format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv")).slice(0, 120),
      parsed.format,
      fileSha256,
      input.bytes.byteLength,
      objectKey,
      Buffer.from(input.bytes),
      JSON.stringify(parsed.headers),
      parsed.totalRows,
    ],
  );

  await appendMigrationAuditInTx(client, {
    restaurantId,
    jobId,
    actorId: actorUserId,
    action: "import_source_uploaded",
    detailsRedacted: {
      format: parsed.format,
      fileSha256,
      byteSize: input.bytes.byteLength,
      headerCount: parsed.headers.length,
      totalRows: parsed.totalRows,
    },
  });

  const mappings = await loadJobMappingsInTx(client, restaurantId, jobId);
  return mapImportJobRowToDto(upd.rows[0]!, mappings);
}

export async function saveImportMappingInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
  actorUserId: string,
  body: PutImportMappingBody,
): Promise<ImportJobDto> {
  const job = await loadImportJobRowInTx(client, restaurantId, jobId, { forUpdate: true });
  if (!job) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Job d'import introuvable.");
  }
  if (job.status === "completed") {
    throw new PortabilityEngineError(409, "CONFLICT", "Ce job d'import est déjà finalisé.");
  }
  if (!job.file_sha256) {
    throw new PortabilityEngineError(
      422,
      "INVALID_MAPPING",
      "Téléversez d'abord un fichier CSV ou XLSX avant de définir le mapping.",
    );
  }
  if (!isValidIanaTimeZone(body.sourceTimezone)) {
    throw new PortabilityEngineError(
      422,
      "INVALID_MAPPING",
      `Fuseau horaire source IANA invalide : ${body.sourceTimezone}.`,
    );
  }

  const headers = Array.isArray(job.detected_headers) ? job.detected_headers : [];
  const validation = validateImportMapping(body.entityKind, headers, body.mappings);
  if (!validation.valid) {
    throw new PortabilityEngineError(
      422,
      "INVALID_MAPPING",
      "Correspondance de colonnes invalide ou champ obligatoire/interdit détecté (DEC-083).",
      validation.errors,
    );
  }

  await client.query(`DELETE FROM import_mappings WHERE restaurant_id = $1 AND job_id = $2`, [
    restaurantId,
    jobId,
  ]);
  await client.query(`DELETE FROM import_rows WHERE restaurant_id = $1 AND job_id = $2`, [
    restaurantId,
    jobId,
  ]);

  for (const m of validation.normalizedMappings) {
    await client.query(
      `INSERT INTO import_mappings (restaurant_id, job_id, entity_type, source_column, target_field, mapping_version)
       VALUES ($1, $2, $3, $4, $5, 1)`,
      [restaurantId, jobId, body.entityKind, m.sourceColumn, m.targetField],
    );
  }

  const nextMeta = {
    ...(job.metadata_redacted ?? {}),
    includeOrdinaryNotes: body.includeOrdinaryNotes,
  };

  const upd = await client.query<MigrationJobRow>(
    `UPDATE migration_jobs
     SET entity_kind = $3,
         source_timezone = $4,
         status = 'mapped',
         preview_version = NULL,
         preview_summary = '{}'::jsonb,
         metadata_redacted = $5::jsonb,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, type, entity_kind, status, requested_by_user_id,
               source_label, source_filename, source_mime, source_format, source_timezone,
               file_sha256, file_size_bytes, object_key, NULL::bytea AS source_payload,
               detected_headers, total_rows, preview_version, preview_summary,
               commit_summary, metadata_redacted, expires_at, created_at, updated_at, completed_at`,
    [restaurantId, jobId, body.entityKind, body.sourceTimezone, JSON.stringify(nextMeta)],
  );

  await appendMigrationAuditInTx(client, {
    restaurantId,
    jobId,
    actorId: actorUserId,
    action: "import_mapping_saved",
    detailsRedacted: {
      entityKind: body.entityKind,
      sourceTimezone: body.sourceTimezone,
      includeOrdinaryNotes: body.includeOrdinaryNotes,
      mappedFields: validation.normalizedMappings.map((m) => m.targetField),
    },
  });

  return mapImportJobRowToDto(upd.rows[0]!, validation.normalizedMappings);
}

interface EvaluatedImportRow {
  rowNumber: number;
  entityType: ImportEntityKind;
  sourceExternalId: string | null;
  normalizedFingerprint: string | null;
  previewStatus: ImportRowPreviewStatus;
  errorCode: string | null;
  normalizedPayload: Record<string, unknown>;
  redactedDetails: Record<string, unknown>;
  consumesQuota: boolean;
}

export async function previewImportJobInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
  actorUserId: string,
  body?: PreviewImportJobBody,
  nowUtc = new Date(),
): Promise<ImportJobDto> {
  const job = await loadImportJobRowInTx(client, restaurantId, jobId, {
    forUpdate: true,
    includePayload: true,
  });
  if (!job) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Job d'import introuvable.");
  }
  if (job.status === "completed") {
    throw new PortabilityEngineError(409, "CONFLICT", "Ce job d'import est déjà finalisé.");
  }
  if (!job.source_payload || !job.file_sha256 || !job.entity_kind) {
    throw new PortabilityEngineError(
      422,
      "INVALID_MAPPING",
      "Le fichier source et le mapping doivent être enregistrés avant la prévisualisation.",
    );
  }

  const mappings = await loadJobMappingsInTx(client, restaurantId, jobId);
  if (mappings.length === 0) {
    throw new PortabilityEngineError(422, "INVALID_MAPPING", "Aucun mapping de colonnes enregistré.");
  }

  const restRes = await client.query<{
    id: string;
    timezone: string;
    current_plan_code: PlanCode;
    confirmation_mode: "auto" | "manual";
    quota_cycle_anchor_day: number;
  }>(
    `SELECT id, timezone, current_plan_code, confirmation_mode, quota_cycle_anchor_day
     FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const restaurant = restRes.rows[0]!;

  // Synchronisation abonnement lecture/horloge sans mutation métier de réservations
  const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId, {
    nowUtc,
    lockRestaurant: false,
  });
  const effectivePlanCode: PlanCode = syncedSub?.effectivePlanCode ?? restaurant.current_plan_code;
  const canCreateNewReservations = syncedSub ? syncedSub.access.canCreateNewReservations : true;
  const cycleKey = syncedSub
    ? syncedSub.access.quotaCycleKey
    : computeMonthlyCycleKey(nowUtc, Number(restaurant.quota_cycle_anchor_day));

  const liveState = await computeLiveTenantStateDigestInTx(
    client,
    restaurantId,
    cycleKey,
    effectivePlanCode,
    canCreateNewReservations,
  );

  const parsed = parseImportSourceBuffer(
    job.source_filename ?? "import.csv",
    new Uint8Array(job.source_payload),
    job.source_mime,
  );

  const fieldToCol = new Map(mappings.map((m) => [m.targetField, m.sourceColumn]));
  const readField = (row: Record<string, string>, field: string): string => {
    const col = fieldToCol.get(field);
    return col ? (row[col] ?? "").trim() : "";
  };

  const includeOrdinaryNotes = Boolean(job.metadata_redacted?.includeOrdinaryNotes);
  const excludedSet = new Set(body?.excludeRowNumbers ?? []);
  const entityKind = job.entity_kind;

  // Précharge les références existantes du tenant (RLS strict)
  const existingLinksRes = await client.query<{
    entity_type: string;
    source_external_id: string;
    target_id: string;
  }>(
    `SELECT entity_type, source_external_id, target_id
     FROM external_record_links
     WHERE restaurant_id = $1 AND source_system = $2`,
    [restaurantId, job.source_label],
  );
  const existingLinks = new Map<string, string>();
  for (const r of existingLinksRes.rows) {
    existingLinks.set(`${r.entity_type}:${r.source_external_id}`, r.target_id);
  }

  const existingCustomersRes = await client.query<{
    id: string;
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
  }>(
    `SELECT id, name, phone_e164, email_normalized FROM customers WHERE restaurant_id = $1`,
    [restaurantId],
  );
  const existingPhones = new Map<string, string>();
  const existingEmails = new Map<string, string>();
  const existingNames = new Set<string>();
  for (const c of existingCustomersRes.rows) {
    if (c.phone_e164) existingPhones.set(c.phone_e164, c.id);
    if (c.email_normalized) existingEmails.set(c.email_normalized, c.id);
    existingNames.add(normalizeEntityName(c.name));
  }

  const existingZonesRes = await client.query<{
    id: string;
    name_normalized: string;
    is_active: boolean;
  }>(`SELECT id, name_normalized, is_active FROM zones WHERE restaurant_id = $1`, [restaurantId]);
  const existingZonesByNorm = new Map(existingZonesRes.rows.map((z) => [z.name_normalized, z]));
  let projectedActiveZones = existingZonesRes.rows.filter((z) => z.is_active).length;

  const existingTablesRes = await client.query<{
    id: string;
    label_normalized: string;
    zone_id: string;
  }>(`SELECT id, label_normalized, zone_id FROM dining_tables WHERE restaurant_id = $1`, [
    restaurantId,
  ]);
  const existingTablesByNorm = new Map(
    existingTablesRes.rows.map((t) => [t.label_normalized, t]),
  );

  const existingFloorElementsRes = await client.query<{
    zone_name_normalized: string;
    kind: string;
    label: string;
    pos_x: string | number;
    pos_y: string | number;
    width: string | number;
    height: string | number;
  }>(
    `SELECT z.name_normalized AS zone_name_normalized, e.kind, e.label,
            e.pos_x, e.pos_y, e.width, e.height
     FROM zone_floor_elements e
     JOIN zones z ON z.restaurant_id = e.restaurant_id AND z.id = e.zone_id
     WHERE e.restaurant_id = $1`,
    [restaurantId],
  );
  const existingFloorElementKeys = new Set(
    existingFloorElementsRes.rows.map(
      (e) =>
        `${e.zone_name_normalized}|${e.kind}|${normalizeEntityName(e.label)}|${Number(e.pos_x).toFixed(2)}|${Number(e.pos_y).toFixed(2)}|${Number(e.width).toFixed(2)}|${Number(e.height).toFixed(2)}`,
    ),
  );

  // Cache des snapshots de disponibilité par date locale (pour réservations futures)
  const snapshotCache = new Map<
    string,
    NonNullable<Awaited<ReturnType<typeof loadRestaurantAvailabilitySnapshot>>>
  >();
  const batchSyntheticBlocks: ActiveOccupancyInterval[] = [];

  const seenBatchExternalIds = new Set<string>();
  const seenBatchFingerprints = new Set<string>();
  const seenBatchZones = new Set<string>();
  const warnings = new Set<string>();

  const evaluated: EvaluatedImportRow[] = [];

  for (const row of parsed.rows) {
    if (excludedSet.has(row.rowNumber)) {
      evaluated.push({
        rowNumber: row.rowNumber,
        entityType: entityKind,
        sourceExternalId: readField(row.values, "external_id") || null,
        normalizedFingerprint: null,
        previewStatus: "excluded",
        errorCode: null,
        normalizedPayload: {},
        redactedDetails: { reason: "Exclue explicitement par le propriétaire." },
        consumesQuota: false,
      });
      continue;
    }

    const externalId = readField(row.values, "external_id") || null;

    if (entityKind === "customers") {
      const name = readField(row.values, "name");
      if (!name || name.length > 120) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "name", reason: "Nom client manquant ou trop long (1..120)." },
          consumesQuota: false,
        });
        continue;
      }

      const phoneCheck = normalizeImportPhone(readField(row.values, "phone"));
      if (!phoneCheck.ok) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: phoneCheck.errorCode ?? "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "phone", reason: phoneCheck.reason },
          consumesQuota: false,
        });
        continue;
      }

      const rawEmail = readField(row.values, "email");
      const emailNorm = normalizeCustomerEmail(rawEmail);
      if (emailNorm && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "email", reason: "Adresse e-mail invalide." },
          consumesQuota: false,
        });
        continue;
      }

      const noteEval = sanitizeImportNote(readField(row.values, "notes"), includeOrdinaryNotes);
      if (noteEval.excludedSensitive) {
        warnings.add("SENSITIVE_NOTES_EXCLUDED");
      }

      const consentEval = evaluateMarketingConsentImport(
        readField(row.values, "marketing_opt_in"),
        readField(row.values, "consent_proof"),
      );
      if (consentEval.warning) {
        warnings.add(consentEval.warning);
      }

      const fp = computeImportRowFingerprint({
        restaurantId,
        entityKind,
        externalId,
        phoneE164: phoneCheck.phoneE164,
        emailNormalized: emailNorm,
        labelKey: !externalId && !phoneCheck.phoneE164 && !emailNorm ? name : null,
      });

      let status: ImportRowPreviewStatus = "ready";
      let errorCode: string | null = null;
      const details: Record<string, unknown> = {
        hasPhone: Boolean(phoneCheck.phoneE164),
        hasEmail: Boolean(emailNorm),
        marketingOptInVerified: consentEval.marketingOptInVerified,
        sensitiveNoteExcluded: noteEval.excludedSensitive,
      };

      if (externalId && (existingLinks.has(`customer:${externalId}`) || seenBatchExternalIds.has(externalId))) {
        status = "duplicate_existing";
        errorCode = "DUPLICATE_SOURCE_RECORD";
        details.reason = "Identifiant externe déjà importé (idempotent).";
      } else if (
        (phoneCheck.phoneE164 && existingPhones.has(phoneCheck.phoneE164)) ||
        (emailNorm && existingEmails.has(emailNorm))
      ) {
        status = "duplicate_existing";
        errorCode = "DUPLICATE_SOURCE_RECORD";
        details.reason = "Client existant identifié par téléphone ou e-mail exact.";
      } else if (existingNames.has(normalizeEntityName(name))) {
        // MIG-006 : jamais de fusion automatique sur nom seul !
        status = "duplicate_potential";
        details.warning = "SIMILAR_NAME_NO_AUTO_MERGE";
        details.reason =
          "Nom similaire détecté sans téléphone/e-mail identique : aucune fusion automatique (MIG-006).";
        warnings.add("SIMILAR_NAME_NO_AUTO_MERGE");
      }

      if (externalId) seenBatchExternalIds.add(externalId);

      evaluated.push({
        rowNumber: row.rowNumber,
        entityType: entityKind,
        sourceExternalId: externalId,
        normalizedFingerprint: fp,
        previewStatus: status,
        errorCode,
        normalizedPayload: {
          externalId,
          name,
          phoneE164: phoneCheck.phoneE164,
          emailNormalized: emailNorm,
          notesRedacted: noteEval.storedNote,
          consentMetadata: consentEval.consentMetadata,
        },
        redactedDetails: details,
        consumesQuota: false,
      });
      continue;
    }

    if (entityKind === "reservations_history" || entityKind === "reservations_future") {
      const customerName = readField(row.values, "customer_name");
      const startsAtRaw = readField(row.values, "starts_at");
      const partySizeRaw = readField(row.values, "party_size");
      const partySize = Number(partySizeRaw);

      if (!customerName || customerName.length > 120) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "customer_name", reason: "Nom du client requis." },
          consumesQuota: false,
        });
        continue;
      }

      if (!Number.isInteger(partySize) || partySize < 1 || partySize > 200) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "party_size", reason: "Nombre de couverts invalide (1..200)." },
          consumesQuota: false,
        });
        continue;
      }

      const phoneCheck = normalizeImportPhone(readField(row.values, "customer_phone"));
      if (!phoneCheck.ok) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: phoneCheck.errorCode ?? "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "customer_phone", reason: phoneCheck.reason },
          consumesQuota: false,
        });
        continue;
      }

      const emailNorm = normalizeCustomerEmail(readField(row.values, "customer_email"));
      if (emailNorm && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "customer_email", reason: "Adresse e-mail client invalide." },
          consumesQuota: false,
        });
        continue;
      }

      const dateEval = parseImportDateTime(startsAtRaw, job.source_timezone, restaurant.timezone);
      if (!dateEval.ok || !dateEval.utcDate) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: dateEval.errorCode ?? "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "starts_at", reason: dateEval.reason },
          consumesQuota: false,
        });
        continue;
      }

      const startsAtUtc = dateEval.utcDate;
      const durationMinutes = parseAllowedDurationMinutes(readField(row.values, "duration_minutes"));
      const noteEval = sanitizeImportNote(readField(row.values, "notes"), includeOrdinaryNotes);
      if (noteEval.excludedSensitive) warnings.add("SENSITIVE_NOTES_EXCLUDED");

      const fp = computeImportRowFingerprint({
        restaurantId,
        entityKind,
        externalId,
        phoneE164: phoneCheck.phoneE164,
        emailNormalized: emailNorm,
        startsAtIso: startsAtUtc.toISOString(),
        partySize,
      });

      if (externalId && (existingLinks.has(`reservation:${externalId}`) || seenBatchExternalIds.has(externalId))) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "duplicate_existing",
          errorCode: "DUPLICATE_SOURCE_RECORD",
          normalizedPayload: { externalId },
          redactedDetails: { reason: "Référence externe déjà importée (idempotent)." },
          consumesQuota: false,
        });
        continue;
      }

      if (externalId) seenBatchExternalIds.add(externalId);

      if (entityKind === "reservations_history") {
        const mappedState = mapHistoricalReservationState(readField(row.values, "state"));
        if (!mappedState) {
          evaluated.push({
            rowNumber: row.rowNumber,
            entityType: entityKind,
            sourceExternalId: externalId,
            normalizedFingerprint: fp,
            previewStatus: "invalid",
            errorCode: "INVALID_ROW",
            normalizedPayload: {},
            redactedDetails: {
              field: "state",
              reason: "Statut historique non reconnu (attendu : completed, canceled, no_show, expired ou rejected).",
            },
            consumesQuota: false,
          });
          continue;
        }
        if (startsAtUtc.getTime() >= nowUtc.getTime()) {
          evaluated.push({
            rowNumber: row.rowNumber,
            entityType: entityKind,
            sourceExternalId: externalId,
            normalizedFingerprint: fp,
            previewStatus: "invalid",
            errorCode: "INVALID_ROW",
            normalizedPayload: {},
            redactedDetails: {
              field: "starts_at",
              reason: "Une réservation historique doit être antérieure à la date d'import.",
            },
            consumesQuota: false,
          });
          continue;
        }

        const endsAtUtc = new Date(startsAtUtc.getTime() + durationMinutes * 60 * 1000);
        const isDuplicateFp = seenBatchFingerprints.has(fp);
        seenBatchFingerprints.add(fp);

        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: isDuplicateFp ? "duplicate_potential" : "ready",
          errorCode: null,
          normalizedPayload: {
            externalId,
            customerExternalId: readField(row.values, "customer_external_id") || null,
            customerName,
            customerPhone: phoneCheck.phoneE164,
            customerEmail: emailNorm,
            partySize,
            startsAt: startsAtUtc.toISOString(),
            endsAt: endsAtUtc.toISOString(),
            durationMinutes,
            serviceName: readField(row.values, "service_name") || "Historique importé",
            state: mappedState,
            notesRedacted: noteEval.storedNote,
          },
          redactedDetails: {
            kind: "historical",
            quotaImpact: 0,
            tableAllocation: false,
            state: mappedState,
            sensitiveNoteExcluded: noteEval.excludedSensitive,
          },
          consumesQuota: false,
        });
        continue;
      }

      // === Réservations FUTURES (DEC-084, DEC-085, MIG-009..014, MIG-029) ===
      const stateEval = mapFutureReservationState(readField(row.values, "state"));
      if (stateEval.state === "to_review") {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "to_review",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { field: "state", reason: stateEval.reason },
          consumesQuota: false,
        });
        continue;
      }

      if (!canCreateNewReservations) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "conflict",
          errorCode: "BUSINESS_RULE",
          normalizedPayload: {},
          redactedDetails: {
            reason:
              "Abonnement en mode restreint : création de nouvelles réservations futures bloquée (MIG-029).",
          },
          consumesQuota: false,
        });
        continue;
      }

      const minNoticeMs = nowUtc.getTime() + AVAILABILITY_POLICY_V42.minNoticeMinutes * 60 * 1000;
      const maxHorizonMs =
        nowUtc.getTime() + AVAILABILITY_POLICY_V42.bookingHorizonDays * 24 * 60 * 60 * 1000;
      if (startsAtUtc.getTime() < minNoticeMs || startsAtUtc.getTime() > maxHorizonMs) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "conflict",
          errorCode: "BUSINESS_RULE",
          normalizedPayload: {},
          redactedDetails: {
            field: "starts_at",
            reason:
              "Horaire futur hors fenêtre autorisée (préavis minimal 30 min, horizon 90 jours — MIG-013).",
          },
          consumesQuota: false,
        });
        continue;
      }

      const localDate = utcToLocalDateString(startsAtUtc, restaurant.timezone);
      let snapshot = snapshotCache.get(localDate);
      if (!snapshot) {
        const loaded = await loadRestaurantAvailabilitySnapshot(client, restaurantId, localDate);
        if (!loaded) {
          throw new PortabilityEngineError(404, "NOT_FOUND", "Établissement introuvable.");
        }
        snapshotCache.set(localDate, loaded);
        snapshot = loaded;
      }

      const prevLocalDate = addDaysToLocalDate(localDate, -1);
      const candidateWindows = [
        ...resolveEffectiveServiceWindows(
          prevLocalDate,
          restaurant.timezone,
          snapshot.schedules,
          snapshot.exceptions,
        ),
        ...resolveEffectiveServiceWindows(
          localDate,
          restaurant.timezone,
          snapshot.schedules,
          snapshot.exceptions,
        ),
      ];

      const startMs = startsAtUtc.getTime();
      const matchedWin = candidateWindows.find((win) => {
        const wStart = win.windowStartUtc.getTime();
        const wEnd = win.windowEndUtc.getTime();
        const durMs = win.durationMinutes * 60 * 1000;
        const stepMs = win.slotStepMinutes * 60 * 1000;
        return (
          startMs >= wStart &&
          startMs < wEnd &&
          (startMs - wStart) % stepMs === 0 &&
          startMs + durMs <= wEnd
        );
      });

      if (!matchedWin) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "conflict",
          errorCode: "BUSINESS_RULE",
          normalizedPayload: {},
          redactedDetails: {
            field: "starts_at",
            reason: "Créneau futur hors horaires de service ou dépasse la fermeture (MIG-013).",
          },
          consumesQuota: false,
        });
        continue;
      }

      const endsAtUtc = new Date(startMs + matchedWin.durationMinutes * 60 * 1000);
      const preferredTableLabel = readField(row.values, "table_label");
      const preferredZoneName = readField(row.values, "zone_name");

      let preferredZoneId: string | undefined;
      if (preferredZoneName) {
        const z = existingZonesByNorm.get(normalizeEntityName(preferredZoneName));
        if (!z || !z.is_active) {
          evaluated.push({
            rowNumber: row.rowNumber,
            entityType: entityKind,
            sourceExternalId: externalId,
            normalizedFingerprint: fp,
            previewStatus: "conflict",
            errorCode: "OCCUPANCY_CONFLICT",
            normalizedPayload: {},
            redactedDetails: {
              field: "zone_name",
              reason: "Zone cible introuvable ou inactive dans Restaurant OS.",
            },
            consumesQuota: false,
          });
          continue;
        }
        preferredZoneId = z.id;
      }

      const combinedBlocks = [...snapshot.activeBlocks, ...batchSyntheticBlocks];
      let chosenTableIds: string[] | null = null;

      if (preferredTableLabel) {
        const target = snapshot.tables.find(
          (t) =>
            normalizeEntityName(t.label) === normalizeEntityName(preferredTableLabel) &&
            t.isActive &&
            t.zoneIsActive,
        );
        if (!target || partySize < target.minCapacity || partySize > target.maxCapacity) {
          evaluated.push({
            rowNumber: row.rowNumber,
            entityType: entityKind,
            sourceExternalId: externalId,
            normalizedFingerprint: fp,
            previewStatus: "conflict",
            errorCode: "OCCUPANCY_CONFLICT",
            normalizedPayload: {},
            redactedDetails: {
              field: "table_label",
              reason: "Table demandée introuvable, inactive ou capacité insuffisante (MIG-013).",
            },
            consumesQuota: false,
          });
          continue;
        }
        const evalSingle = evaluateTableAllocations({
          partySize,
          slotStartUtc: startsAtUtc,
          slotEndUtc: endsAtUtc,
          tables: [target],
          combinations: [],
          activeBlocks: combinedBlocks,
        });
        chosenTableIds = evalSingle.best?.tableIds ?? null;
      } else {
        const evalAll = evaluateTableAllocations({
          partySize,
          slotStartUtc: startsAtUtc,
          slotEndUtc: endsAtUtc,
          tables: snapshot.tables,
          combinations: snapshot.combinations,
          activeBlocks: combinedBlocks,
          preferredZoneId,
        });
        chosenTableIds = evalAll.best?.tableIds ?? null;
      }

      if (!chosenTableIds || chosenTableIds.length === 0) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "conflict",
          errorCode: "OCCUPANCY_CONFLICT",
          normalizedPayload: {},
          redactedDetails: {
            reason:
              "Conflit de capacité ou table déjà occupée sur ce créneau (y compris au sein du lot — MIG-011).",
          },
          consumesQuota: false,
        });
        continue;
      }

      // Réserve synthétiquement la table dans le lot pour détecter les collisions intra-lot (MIG-011)
      for (const tid of chosenTableIds) {
        batchSyntheticBlocks.push({
          tableId: tid,
          startsAtUtc,
          endsAtUtc,
        });
      }

      evaluated.push({
        rowNumber: row.rowNumber,
        entityType: entityKind,
        sourceExternalId: externalId,
        normalizedFingerprint: fp,
        previewStatus: "ready",
        errorCode: null,
        normalizedPayload: {
          externalId,
          customerExternalId: readField(row.values, "customer_external_id") || null,
          customerName,
          customerPhone: phoneCheck.phoneE164,
          customerEmail: emailNorm,
          partySize,
          startsAt: startsAtUtc.toISOString(),
          endsAt: endsAtUtc.toISOString(),
          durationMinutes: matchedWin.durationMinutes,
          serviceId: matchedWin.serviceId,
          serviceName: matchedWin.serviceName,
          state: "confirmed",
          preferredZoneId: preferredZoneId ?? null,
          preferredTableLabel: preferredTableLabel || null,
          plannedTableIds: chosenTableIds,
          notesRedacted: noteEval.storedNote,
        },
        redactedDetails: {
          kind: "future",
          quotaImpact: 1,
          tableAllocation: true,
          plannedTableCount: chosenTableIds.length,
          serviceName: matchedWin.serviceName,
          sensitiveNoteExcluded: noteEval.excludedSensitive,
        },
        consumesQuota: true,
      });
      continue;
    }

    if (entityKind === "zones_tables") {
      const zoneName = readField(row.values, "zone_name");
      const tableLabel = readField(row.values, "table_label");
      const minCap = Number(readField(row.values, "min_capacity"));
      const maxCap = Number(readField(row.values, "max_capacity"));
      const isActive = parseBooleanFlag(readField(row.values, "is_active"), true);

      const rawPlanWidth = readField(row.values, "plan_width");
      const rawPlanHeight = readField(row.values, "plan_height");
      const rawShape = readField(row.values, "shape");
      const rawPosX = readField(row.values, "pos_x");
      const rawPosY = readField(row.values, "pos_y");
      const rawWidth = readField(row.values, "width");
      const rawHeight = readField(row.values, "height");
      const rawRotation = readField(row.values, "rotation");
      const rawIsLocked = readField(row.values, "is_locked");

      const planWidth = parseNeutralizedNumber(rawPlanWidth);
      const planHeight = parseNeutralizedNumber(rawPlanHeight);
      const parsedShape = rawShape ? normalizeImportTableShape(rawShape) : "rectangle";
      const posX = parseNeutralizedNumber(rawPosX);
      const posY = parseNeutralizedNumber(rawPosY);
      const width = parseNeutralizedNumber(rawWidth);
      const height = parseNeutralizedNumber(rawHeight);
      const rotation = parseNeutralizedNumber(rawRotation);
      const lockedParsed = parseStrictBooleanFlag(rawIsLocked, false);

      let geometryError: string | null = null;
      if (
        zoneName.length < 2 ||
        zoneName.length > 80 ||
        tableLabel.length < 1 ||
        tableLabel.length > 40 ||
        !Number.isInteger(minCap) ||
        !Number.isInteger(maxCap) ||
        minCap < 1 ||
        maxCap < minCap ||
        maxCap > 100
      ) {
        geometryError = "Zone, libellé de table ou capacités min/max invalides.";
      } else if (
        planWidth !== null &&
        (!Number.isInteger(planWidth) || planWidth < 400 || planWidth > 5000)
      ) {
        geometryError = "Largeur de plan (plan_width) invalide : entier entre 400 et 5000 attendu.";
      } else if (
        planHeight !== null &&
        (!Number.isInteger(planHeight) || planHeight < 300 || planHeight > 5000)
      ) {
        geometryError =
          "Hauteur de plan (plan_height) invalide : entier entre 300 et 5000 attendu.";
      } else if (!parsedShape) {
        geometryError =
          "Forme de table (shape) invalide : utilisez square, rectangle ou round.";
      } else if (posX !== null && (!Number.isFinite(posX) || posX < 0 || posX > 5000)) {
        geometryError = "Coordonnée pos_x invalide : nombre entre 0 et 5000 attendu.";
      } else if (posY !== null && (!Number.isFinite(posY) || posY < 0 || posY > 5000)) {
        geometryError = "Coordonnée pos_y invalide : nombre entre 0 et 5000 attendu.";
      } else if (width !== null && (!Number.isFinite(width) || width <= 0 || width > 3000)) {
        geometryError = "Largeur de table (width) invalide : nombre > 0 et <= 3000 attendu.";
      } else if (height !== null && (!Number.isFinite(height) || height <= 0 || height > 3000)) {
        geometryError = "Hauteur de table (height) invalide : nombre > 0 et <= 3000 attendu.";
      } else if (
        rotation !== null &&
        (!Number.isFinite(rotation) || rotation < -360 || rotation > 360)
      ) {
        geometryError = "Rotation de table invalide : angle entre -360 et 360 attendu.";
      } else if (!lockedParsed.ok) {
        geometryError = "Indicateur is_locked invalide (oui/non ou true/false attendu).";
      }

      if (geometryError) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: {
            reason: geometryError,
          },
          consumesQuota: false,
        });
        continue;
      }

      const round2Opt = (v: number | null): number | null =>
        v === null ? null : Math.round(v * 100) / 100;

      const zoneNorm = normalizeEntityName(zoneName);
      const tableNorm = normalizeEntityName(tableLabel);
      const fp = computeImportRowFingerprint({
        restaurantId,
        entityKind,
        externalId,
        labelKey: `${zoneNorm}:${tableNorm}`,
      });

      if (
        (externalId && existingLinks.has(`table:${externalId}`)) ||
        existingTablesByNorm.has(tableNorm)
      ) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "duplicate_existing",
          errorCode: "DUPLICATE_SOURCE_RECORD",
          normalizedPayload: { externalId, zoneName, tableLabel },
          redactedDetails: { reason: "Table déjà présente dans cet établissement." },
          consumesQuota: false,
        });
        continue;
      }

      const isNewZone = !existingZonesByNorm.has(zoneNorm) && !seenBatchZones.has(zoneNorm);
      if (isNewZone && isActive) {
        if (!canAddActiveZone(effectivePlanCode, projectedActiveZones)) {
          evaluated.push({
            rowNumber: row.rowNumber,
            entityType: entityKind,
            sourceExternalId: externalId,
            normalizedFingerprint: fp,
            previewStatus: "conflict",
            errorCode: "BUSINESS_RULE",
            normalizedPayload: {},
            redactedDetails: {
              field: "zone_name",
              reason: "La formule Starter est limitée à 1 zone active (DEC-009).",
            },
            consumesQuota: false,
          });
          continue;
        }
        projectedActiveZones += 1;
        seenBatchZones.add(zoneNorm);
      }

      evaluated.push({
        rowNumber: row.rowNumber,
        entityType: entityKind,
        sourceExternalId: externalId,
        normalizedFingerprint: fp,
        previewStatus: "ready",
        errorCode: null,
        normalizedPayload: {
          externalId,
          zoneName,
          tableLabel,
          minCapacity: minCap,
          maxCapacity: maxCap,
          isActive,
          planWidth,
          planHeight,
          shape: parsedShape,
          posX: round2Opt(posX),
          posY: round2Opt(posY),
          width: round2Opt(width),
          height: round2Opt(height),
          rotation: round2Opt(rotation),
          isLocked: lockedParsed.ok ? lockedParsed.value : false,
        },
        redactedDetails: {
          zoneName,
          tableLabel,
          minCapacity: minCap,
          maxCapacity: maxCap,
          shape: parsedShape,
        },
        consumesQuota: false,
      });
      continue;
    }

    if (entityKind === "zone_floor_elements") {
      const zoneName = readField(row.values, "zone_name");
      const kind = normalizeImportFloorElementKind(readField(row.values, "kind"));
      const label = readField(row.values, "label");
      const posX = parseNeutralizedNumber(readField(row.values, "pos_x"));
      const posY = parseNeutralizedNumber(readField(row.values, "pos_y"));
      const width = parseNeutralizedNumber(readField(row.values, "width"));
      const height = parseNeutralizedNumber(readField(row.values, "height"));
      const rotation = parseNeutralizedNumber(readField(row.values, "rotation"));
      const lockedParsed = parseStrictBooleanFlag(readField(row.values, "is_locked"), false);
      const zIndexRaw = parseNeutralizedNumber(readField(row.values, "z_index"));

      let elError: string | null = null;
      if (zoneName.length < 2 || zoneName.length > 80) {
        elError = "Nom de zone invalide (2 à 80 caractères requis).";
      } else if (!kind) {
        elError =
          "Type d'élément (kind) invalide : wall, partition, door, window, counter, bench, plant ou lighting attendu.";
      } else if (label.length < 1 || label.length > 80) {
        elError = "Libellé d'élément invalide (1 à 80 caractères requis).";
      } else if (posX === null || !Number.isFinite(posX) || posX < 0 || posX > 5000) {
        elError = "Coordonnée pos_x invalide : nombre entre 0 et 5000 attendu.";
      } else if (posY === null || !Number.isFinite(posY) || posY < 0 || posY > 5000) {
        elError = "Coordonnée pos_y invalide : nombre entre 0 et 5000 attendu.";
      } else if (width === null || !Number.isFinite(width) || width < 8 || width > 3000) {
        elError = "Largeur (width) invalide : nombre entre 8 et 3000 attendu.";
      } else if (height === null || !Number.isFinite(height) || height < 8 || height > 3000) {
        elError = "Hauteur (height) invalide : nombre entre 8 et 3000 attendu.";
      } else if (
        rotation !== null &&
        (!Number.isFinite(rotation) || rotation < -360 || rotation > 360)
      ) {
        elError = "Rotation invalide : angle entre -360 et 360 attendu.";
      } else if (!lockedParsed.ok) {
        elError = "Indicateur is_locked invalide (oui/non ou true/false attendu).";
      } else if (
        zIndexRaw !== null &&
        (!Number.isInteger(zIndexRaw) || zIndexRaw < -1000 || zIndexRaw > 10000)
      ) {
        elError = "Ordre z_index invalide : entier entre -1000 et 10000 attendu.";
      }

      if (elError) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: { reason: elError },
          consumesQuota: false,
        });
        continue;
      }

      const round2 = (v: number): number => Math.round(v * 100) / 100;
      const cleanPosX = round2(posX!);
      const cleanPosY = round2(posY!);
      const cleanWidth = round2(width!);
      const cleanHeight = round2(height!);
      const cleanRotation = round2(rotation ?? 0);
      const cleanIsLocked = lockedParsed.ok ? lockedParsed.value : false;
      const cleanZIndex = zIndexRaw ?? 0;

      const zoneNorm = normalizeEntityName(zoneName);
      const elementKey = `${zoneNorm}|${kind!}|${normalizeEntityName(label)}|${cleanPosX.toFixed(2)}|${cleanPosY.toFixed(2)}|${cleanWidth.toFixed(2)}|${cleanHeight.toFixed(2)}`;
      const fp = computeImportRowFingerprint({
        restaurantId,
        entityKind,
        externalId,
        labelKey: elementKey,
      });

      if (
        (externalId &&
          (existingLinks.has(`floor_element:${externalId}`) ||
            seenBatchExternalIds.has(externalId))) ||
        existingFloorElementKeys.has(elementKey) ||
        seenBatchFingerprints.has(fp)
      ) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "duplicate_existing",
          errorCode: "DUPLICATE_SOURCE_RECORD",
          normalizedPayload: { externalId, zoneName, kind, label },
          redactedDetails: { reason: "Élément décoratif 2D déjà présent dans cette zone." },
          consumesQuota: false,
        });
        continue;
      }

      const isNewZone = !existingZonesByNorm.has(zoneNorm) && !seenBatchZones.has(zoneNorm);
      if (isNewZone) {
        if (!canAddActiveZone(effectivePlanCode, projectedActiveZones)) {
          evaluated.push({
            rowNumber: row.rowNumber,
            entityType: entityKind,
            sourceExternalId: externalId,
            normalizedFingerprint: fp,
            previewStatus: "conflict",
            errorCode: "BUSINESS_RULE",
            normalizedPayload: {},
            redactedDetails: {
              field: "zone_name",
              reason: "La formule Starter est limitée à 1 zone active (DEC-009).",
            },
            consumesQuota: false,
          });
          continue;
        }
        projectedActiveZones += 1;
        seenBatchZones.add(zoneNorm);
      }

      if (externalId) seenBatchExternalIds.add(externalId);
      seenBatchFingerprints.add(fp);

      evaluated.push({
        rowNumber: row.rowNumber,
        entityType: entityKind,
        sourceExternalId: externalId,
        normalizedFingerprint: fp,
        previewStatus: "ready",
        errorCode: null,
        normalizedPayload: {
          externalId,
          zoneName,
          kind: kind!,
          label,
          posX: cleanPosX,
          posY: cleanPosY,
          width: cleanWidth,
          height: cleanHeight,
          rotation: cleanRotation,
          isLocked: cleanIsLocked,
          zIndex: cleanZIndex,
        },
        redactedDetails: { zoneName, kind, label, posX: cleanPosX, posY: cleanPosY },
        consumesQuota: false,
      });
      continue;
    }

    if (entityKind === "schedules") {
      const weekday = Number(readField(row.values, "weekday"));
      const serviceName = readField(row.values, "service_name");
      const localStart = normalizeScheduleTimeStrict(readField(row.values, "local_start"));
      const localEnd = normalizeScheduleTimeStrict(readField(row.values, "local_end"));
      const durationMinutes = parseAllowedDurationMinutes(readField(row.values, "duration_minutes"));
      const isActive = parseBooleanFlag(readField(row.values, "is_active"), true);

      if (
        !Number.isInteger(weekday) ||
        weekday < 0 ||
        weekday > 6 ||
        serviceName.length < 2 ||
        !localStart ||
        !localEnd ||
        localStart === localEnd
      ) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: null,
          previewStatus: "invalid",
          errorCode: "INVALID_ROW",
          normalizedPayload: {},
          redactedDetails: {
            reason: "Jour (0..6), nom de service ou horaires HH:MM invalides.",
          },
          consumesQuota: false,
        });
        continue;
      }

      const fp = computeImportRowFingerprint({
        restaurantId,
        entityKind,
        externalId,
        labelKey: `${weekday}:${serviceName}:${localStart}:${localEnd}`,
      });

      if (externalId && existingLinks.has(`schedule:${externalId}`)) {
        evaluated.push({
          rowNumber: row.rowNumber,
          entityType: entityKind,
          sourceExternalId: externalId,
          normalizedFingerprint: fp,
          previewStatus: "duplicate_existing",
          errorCode: "DUPLICATE_SOURCE_RECORD",
          normalizedPayload: { externalId },
          redactedDetails: { reason: "Horaire déjà importé (idempotent)." },
          consumesQuota: false,
        });
        continue;
      }

      evaluated.push({
        rowNumber: row.rowNumber,
        entityType: entityKind,
        sourceExternalId: externalId,
        normalizedFingerprint: fp,
        previewStatus: "ready",
        errorCode: null,
        normalizedPayload: {
          externalId,
          weekday,
          serviceName,
          localStart,
          localEnd,
          durationMinutes,
          isActive,
        },
        redactedDetails: { weekday, serviceName, localStart, localEnd, durationMinutes },
        consumesQuota: false,
      });
    }
  }

  // Persiste les lignes de preview (aucune écriture métier)
  await client.query(`DELETE FROM import_rows WHERE restaurant_id = $1 AND job_id = $2`, [
    restaurantId,
    jobId,
  ]);

  for (const r of evaluated) {
    await client.query(
      `INSERT INTO import_rows (
         restaurant_id, job_id, row_number, entity_type, source_external_id,
         normalized_fingerprint, preview_status, outcome, error_code,
         normalized_payload, redacted_details
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9::jsonb, $10::jsonb)`,
      [
        restaurantId,
        jobId,
        r.rowNumber,
        r.entityType,
        r.sourceExternalId,
        r.normalizedFingerprint,
        r.previewStatus,
        r.errorCode,
        JSON.stringify(r.normalizedPayload),
        JSON.stringify(r.redactedDetails),
      ],
    );
  }

  const readyCount = evaluated.filter((r) => r.previewStatus === "ready").length;
  const duplicateExistingCount = evaluated.filter(
    (r) => r.previewStatus === "duplicate_existing",
  ).length;
  const duplicatePotentialCount = evaluated.filter(
    (r) => r.previewStatus === "duplicate_potential",
  ).length;
  const conflictCount = evaluated.filter((r) => r.previewStatus === "conflict").length;
  const invalidCount = evaluated.filter((r) => r.previewStatus === "invalid").length;
  const toReviewCount = evaluated.filter((r) => r.previewStatus === "to_review").length;
  const excludedCount = evaluated.filter((r) => r.previewStatus === "excluded").length;
  const estimatedQuotaUnits = evaluated.filter((r) => r.consumesQuota).length;
  const starterQuotaExceeded =
    liveState.remainingQuotaUnits !== null && estimatedQuotaUnits > liveState.remainingQuotaUnits;

  if (starterQuotaExceeded) {
    warnings.add("STARTER_QUOTA_EXCEEDED");
  }

  const previewSummary: ImportPreviewSummaryDto = {
    totalRows: evaluated.length,
    readyCount,
    duplicateExistingCount,
    duplicatePotentialCount,
    conflictCount,
    invalidCount,
    toReviewCount,
    excludedCount,
    historicalCount: entityKind === "reservations_history" ? readyCount : 0,
    futureCount: entityKind === "reservations_future" ? readyCount : 0,
    estimatedQuotaUnits,
    starterQuotaRemaining: liveState.remainingQuotaUnits,
    starterQuotaMax: liveState.maxQuotaUnits,
    starterQuotaExceeded,
    canCreateNewReservations,
    warnings: Array.from(warnings),
  };

  const previewVersion = sha256Hex(
    [
      job.file_sha256,
      entityKind,
      job.source_timezone,
      JSON.stringify(mappings),
      JSON.stringify(Array.from(excludedSet).sort((a, b) => a - b)),
      cycleKey,
      liveState.digest,
    ].join("|"),
  );

  const nextMeta = {
    ...(job.metadata_redacted ?? {}),
    liveStateDigest: liveState.digest,
    previewCycleKey: cycleKey,
    excludedRowNumbers: Array.from(excludedSet).sort((a, b) => a - b),
  };

  const upd = await client.query<MigrationJobRow>(
    `UPDATE migration_jobs
     SET status = 'previewed',
         preview_version = $3,
         preview_summary = $4::jsonb,
         metadata_redacted = $5::jsonb,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, type, entity_kind, status, requested_by_user_id,
               source_label, source_filename, source_mime, source_format, source_timezone,
               file_sha256, file_size_bytes, object_key, NULL::bytea AS source_payload,
               detected_headers, total_rows, preview_version, preview_summary,
               commit_summary, metadata_redacted, expires_at, created_at, updated_at, completed_at`,
    [restaurantId, jobId, previewVersion, JSON.stringify(previewSummary), JSON.stringify(nextMeta)],
  );

  await appendMigrationAuditInTx(client, {
    restaurantId,
    jobId,
    actorId: actorUserId,
    action: "import_previewed",
    detailsRedacted: {
      previewVersion,
      totalRows: previewSummary.totalRows,
      readyCount,
      conflictCount,
      invalidCount,
      estimatedQuotaUnits,
      starterQuotaExceeded,
    },
  });

  return mapImportJobRowToDto(upd.rows[0]!, mappings);
}

async function resolveCustomerForImportCommitInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    jobId: string;
    sourceSystem: string;
    customerExternalId: string | null;
    name: string;
    phoneE164: string | null;
    emailNormalized: string | null;
    notesRedacted: string | null;
    consentMetadata?: Record<string, unknown>;
  },
): Promise<string> {
  if (params.customerExternalId) {
    const linked = await client.query<{ target_id: string }>(
      `SELECT target_id FROM external_record_links
       WHERE restaurant_id = $1 AND source_system = $2
         AND entity_type = 'customer' AND source_external_id = $3
       LIMIT 1`,
      [params.restaurantId, params.sourceSystem, params.customerExternalId],
    );
    if (linked.rows[0]) return linked.rows[0].target_id;
  }

  // Déduplication prudente UNIQUEMENT sur téléphone E.164 ou e-mail exact — JAMAIS sur le nom seul (MIG-006)
  if (params.phoneE164) {
    const byPhone = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND phone_e164 = $2 LIMIT 1`,
      [params.restaurantId, params.phoneE164],
    );
    if (byPhone.rows[0]) return byPhone.rows[0].id;
  }
  if (params.emailNormalized) {
    const byEmail = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND email_normalized = $2 LIMIT 1`,
      [params.restaurantId, params.emailNormalized],
    );
    if (byEmail.rows[0]) return byEmail.rows[0].id;
  }

  const ins = await client.query<{ id: string }>(
    `INSERT INTO customers (
       restaurant_id, name, phone_e164, email_normalized,
       notes_redacted, consent_metadata, source_import_job_id
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     RETURNING id`,
    [
      params.restaurantId,
      params.name,
      params.phoneE164,
      params.emailNormalized,
      params.notesRedacted,
      JSON.stringify(params.consentMetadata ?? { marketingOptInVerified: false }),
      params.jobId,
    ],
  );
  const customerId = ins.rows[0]!.id;

  if (params.customerExternalId) {
    await client.query(
      `INSERT INTO external_record_links (
         restaurant_id, source_system, entity_type, source_external_id, target_id, import_job_id
       )
       VALUES ($1, $2, 'customer', $3, $4, $5)
       ON CONFLICT (restaurant_id, source_system, entity_type, source_external_id) DO NOTHING`,
      [params.restaurantId, params.sourceSystem, params.customerExternalId, customerId, params.jobId],
    );
  }
  return customerId;
}

export interface CommitImportResult {
  idempotentReplay: boolean;
  job: ImportJobDto;
}

/**
 * Commit transactionnel atomique (DEC-084, DEC-085, DEC-086, DEC-087, MIG-007..018, MIG-024..026, MIG-029) :
 * - Verrouille `restaurants FOR UPDATE` (sérialisation concurrence double commit MIG-026)
 * - Contrôle `Idempotency-Key` (rejeu sûr sans doublon ni quota supplémentaire MIG-007, 409 si payload différent)
 * - Vérifie `previewVersion` ET état live PostgreSQL (409 IMPORT_PREVIEW_STALE si quota ou données ont changé MIG-012/024)
 * - ZÉRO validation partielle silencieuse (DEC-086) : tout conflit/invalide ou dépassement Starter -> rollback complet
 * - Historique = 0 unité Starter et 0 allocation de table (DEC-085, MIG-008, MIG-025)
 * - Future active = 1 unité Starter + allocation protégée GiST EXCLUDE (DEC-084, MIG-010, MIG-011)
 * - ZÉRO notification automatique (DEC-087, MIG-018)
 */
export async function commitImportJobInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    jobId: string;
    actorUserId: string;
    idempotencyKey: string;
    requestHash: string;
    body: CommitImportJobBody;
    nowUtc?: Date;
  },
): Promise<CommitImportResult> {
  const nowUtc = params.nowUtc ?? new Date();

  // 1. Verrou canonique sur le restaurant (sérialise commits concurrents et réservations — MIG-026)
  const restRes = await client.query<{
    id: string;
    timezone: string;
    current_plan_code: PlanCode;
    confirmation_mode: "auto" | "manual";
    quota_cycle_anchor_day: number;
  }>(
    `SELECT id, timezone, current_plan_code, confirmation_mode, quota_cycle_anchor_day
     FROM restaurants WHERE id = $1 FOR UPDATE`,
    [params.restaurantId],
  );
  const restaurant = restRes.rows[0];
  if (!restaurant) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // 2. Contrôle idempotence avant toute écriture (MIG-007)
  const actorScope = `owner:${params.actorUserId}:${params.jobId}`;
  const existingIdem = await client.query<{
    request_hash: string;
    response_body: { job: ImportJobDto };
  }>(
    `SELECT request_hash, response_body
     FROM idempotency_keys
     WHERE restaurant_id = $1
       AND actor_scope = $2
       AND operation = 'data:import:commit'
       AND idempotency_key = $3
     LIMIT 1`,
    [params.restaurantId, actorScope, params.idempotencyKey],
  );

  if (existingIdem.rows[0]) {
    if (existingIdem.rows[0].request_hash !== params.requestHash) {
      throw new PortabilityEngineError(
        409,
        "CONFLICT",
        "Clé d'idempotence déjà utilisée avec une sélection différente.",
      );
    }
    return {
      idempotentReplay: true,
      job: existingIdem.rows[0].response_body.job,
    };
  }

  // 3. Verrouille le job et vérifie son état
  const job = await loadImportJobRowInTx(client, params.restaurantId, params.jobId, {
    forUpdate: true,
  });
  if (!job) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Job d'import introuvable.");
  }
  if (job.status === "completed") {
    throw new PortabilityEngineError(
      409,
      "CONFLICT",
      "Ce job d'import a déjà été validé : aucune double exécution n'est autorisée (MIG-026).",
    );
  }
  if (job.status !== "previewed" || !job.preview_version || !job.entity_kind) {
    throw new PortabilityEngineError(
      422,
      "BUSINESS_RULE",
      "Exécutez d'abord une prévisualisation valide avant de confirmer l'import.",
    );
  }
  if (job.preview_version !== params.body.previewVersion) {
    throw new PortabilityEngineError(
      409,
      "IMPORT_PREVIEW_STALE",
      "La version de prévisualisation est périmée : relancez une prévisualisation avant de confirmer (MIG-024).",
    );
  }

  // 4. Nettoyage pending inline + synchronisation abonnement + revalidation live state (MIG-012, MIG-024)
  await cleanupExpiredPendingReservationsInTx(client, params.restaurantId, nowUtc);
  const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    nowUtc,
    lockRestaurant: false,
  });
  const effectivePlanCode: PlanCode = syncedSub?.effectivePlanCode ?? restaurant.current_plan_code;
  const canCreateNewReservations = syncedSub ? syncedSub.access.canCreateNewReservations : true;
  const cycleKey = syncedSub
    ? syncedSub.access.quotaCycleKey
    : computeMonthlyCycleKey(nowUtc, Number(restaurant.quota_cycle_anchor_day));
  const isGraceProvisional = syncedSub?.access.quotaMode === "grace_provisional_next_cycle";
  const subscriptionCycleId = syncedSub?.subscription?.currentCycle?.id ?? null;

  const liveState = await computeLiveTenantStateDigestInTx(
    client,
    params.restaurantId,
    cycleKey,
    effectivePlanCode,
    canCreateNewReservations,
  );
  const previewDigest =
    typeof job.metadata_redacted?.liveStateDigest === "string"
      ? job.metadata_redacted.liveStateDigest
      : null;

  if (!previewDigest || previewDigest !== liveState.digest) {
    throw new PortabilityEngineError(
      409,
      "IMPORT_PREVIEW_STALE",
      "Les données, capacités ou le quota du restaurant ont évolué depuis la prévisualisation : veuillez relancer la prévisualisation avant confirmation (MIG-012, MIG-024).",
    );
  }

  // 5. Charge toutes les lignes du job et isole les lignes explicitement sélectionnées
  const allRowsRes = await client.query<{
    id: string;
    row_number: number;
    entity_type: ImportEntityKind;
    source_external_id: string | null;
    preview_status: ImportRowPreviewStatus;
    error_code: string | null;
    normalized_payload: Record<string, unknown>;
  }>(
    `SELECT id, row_number, entity_type, source_external_id, preview_status, error_code, normalized_payload
     FROM import_rows
     WHERE restaurant_id = $1 AND job_id = $2
     ORDER BY row_number ASC`,
    [params.restaurantId, params.jobId],
  );

  const selectedSet = new Set(params.body.selectedRowNumbers);
  const selectedRows = allRowsRes.rows.filter((r) => selectedSet.has(r.row_number));
  if (selectedRows.length !== selectedSet.size) {
    throw new PortabilityEngineError(
      400,
      "INVALID_INPUT",
      "Un ou plusieurs numéros de lignes sélectionnés n'existent pas dans la prévisualisation.",
    );
  }

  // ZÉRO validation partielle silencieuse (DEC-086)
  for (const r of selectedRows) {
    if (r.preview_status === "conflict") {
      throw new PortabilityEngineError(
        409,
        r.error_code === "OCCUPANCY_CONFLICT" ? "OCCUPANCY_CONFLICT" : "CONFLICT",
        `La ligne #${r.row_number} est en conflit non résolu : excluez-la et relancez la prévisualisation (DEC-086).`,
      );
    }
    if (r.preview_status === "invalid" || r.preview_status === "to_review") {
      throw new PortabilityEngineError(
        422,
        "INVALID_ROW",
        `La ligne #${r.row_number} est invalide ou à examiner : excluez-la avant confirmation (DEC-086).`,
      );
    }
    if (r.preview_status === "excluded") {
      throw new PortabilityEngineError(
        422,
        "INVALID_ROW",
        `La ligne #${r.row_number} était exclue lors de la prévisualisation.`,
      );
    }
  }

  // 6. Contrôle atomique du quota Starter pour les réservations futures (DEC-085, MIG-009, MIG-010)
  const actionableRows = selectedRows.filter((r) => r.preview_status !== "duplicate_existing");
  if (job.entity_kind === "reservations_future") {
    if (!canCreateNewReservations && actionableRows.length > 0) {
      throw new PortabilityEngineError(
        422,
        "BUSINESS_RULE",
        "Abonnement restreint : impossible d'importer des réservations futures actives (MIG-029).",
      );
    }
    if (
      liveState.remainingQuotaUnits !== null &&
      actionableRows.length > liveState.remainingQuotaUnits
    ) {
      throw new PortabilityEngineError(
        409,
        "STARTER_QUOTA_EXCEEDED",
        `Quota Starter insuffisant : ${actionableRows.length} réservation(s) future(s) sélectionnée(s) pour ${liveState.remainingQuotaUnits} unité(s) restante(s) sur ${liveState.maxQuotaUnits}. Sélectionnez au plus ${liveState.remainingQuotaUnits} ligne(s) (DEC-085, MIG-009).`,
      );
    }
  }

  let importedCount = 0;
  let skippedDuplicateCount = 0;
  let skippedExcludedCount = 0;
  let quotaUnitsConsumed = 0;

  // Marque les lignes non sélectionnées comme skipped_excluded
  for (const r of allRowsRes.rows) {
    if (!selectedSet.has(r.row_number)) {
      await client.query(
        `UPDATE import_rows SET outcome = 'skipped_excluded', updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, r.id],
      );
      skippedExcludedCount += 1;
    }
  }

  // Cache disponibilité pour futures
  const snapshotCache = new Map<
    string,
    NonNullable<Awaited<ReturnType<typeof loadRestaurantAvailabilitySnapshot>>>
  >();

  for (const r of selectedRows) {
    if (r.preview_status === "duplicate_existing") {
      await client.query(
        `UPDATE import_rows SET outcome = 'skipped_duplicate', updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, r.id],
      );
      skippedDuplicateCount += 1;
      continue;
    }

    const p = r.normalized_payload;

    if (r.entity_type === "customers") {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO customers (
           restaurant_id, name, phone_e164, email_normalized,
           notes_redacted, consent_metadata, source_import_job_id
         )
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         RETURNING id`,
        [
          params.restaurantId,
          String(p.name),
          (p.phoneE164 as string | null) ?? null,
          (p.emailNormalized as string | null) ?? null,
          (p.notesRedacted as string | null) ?? null,
          JSON.stringify(p.consentMetadata ?? { marketingOptInVerified: false }),
          params.jobId,
        ],
      );
      const targetId = ins.rows[0]!.id;

      if (r.source_external_id) {
        await client.query(
          `INSERT INTO external_record_links (
             restaurant_id, source_system, entity_type, source_external_id, target_id, import_job_id
           )
           VALUES ($1, $2, 'customer', $3, $4, $5)`,
          [params.restaurantId, job.source_label, r.source_external_id, targetId, params.jobId],
        );
      }

      await client.query(
        `UPDATE import_rows SET outcome = 'imported', target_record_id = $3, updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, r.id, targetId],
      );
      importedCount += 1;
      continue;
    }

    if (r.entity_type === "reservations_history") {
      const customerId = await resolveCustomerForImportCommitInTx(client, {
        restaurantId: params.restaurantId,
        jobId: params.jobId,
        sourceSystem: job.source_label,
        customerExternalId: (p.customerExternalId as string | null) ?? null,
        name: String(p.customerName),
        phoneE164: (p.customerPhone as string | null) ?? null,
        emailNormalized: (p.customerEmail as string | null) ?? null,
        notesRedacted: null,
      });

      const insRes = await client.query<{ id: string }>(
        `INSERT INTO reservations (
           restaurant_id, public_reference, customer_id, party_size,
           service_id, service_name, service_start, service_end, duration_minutes,
           state, confirmation_mode, expires_at, source, notes_redacted, source_import_job_id
         )
         VALUES ($1, $2, $3, $4, NULL, $5, $6::timestamptz, $7::timestamptz, $8,
                 $9, 'auto', NULL, 'imported', $10, $11)
         RETURNING id`,
        [
          params.restaurantId,
          generatePublicReference(),
          customerId,
          Number(p.partySize),
          String(p.serviceName ?? "Historique importé"),
          String(p.startsAt),
          String(p.endsAt),
          Number(p.durationMinutes ?? 90),
          String(p.state) as ReservationState,
          (p.notesRedacted as string | null) ?? null,
          params.jobId,
        ],
      );
      const reservationId = insRes.rows[0]!.id;

      await client.query(
        `INSERT INTO reservation_events (
           restaurant_id, reservation_id, actor_user_id, actor_kind,
           from_state, to_state, event_type, metadata_redacted
         )
         VALUES ($1, $2, $3, 'staff', NULL, $4, 'imported_historical', $5::jsonb)`,
        [
          params.restaurantId,
          reservationId,
          params.actorUserId,
          String(p.state),
          JSON.stringify({ importJobId: params.jobId, rowNumber: r.row_number, quotaUnits: 0 }),
        ],
      );

      if (r.source_external_id) {
        await client.query(
          `INSERT INTO external_record_links (
             restaurant_id, source_system, entity_type, source_external_id, target_id, import_job_id
           )
           VALUES ($1, $2, 'reservation', $3, $4, $5)`,
          [
            params.restaurantId,
            job.source_label,
            r.source_external_id,
            reservationId,
            params.jobId,
          ],
        );
      }

      // Historique = ZÉRO allocation de table + ZÉRO quota_ledger + ZÉRO notification (DEC-085, MIG-008, MIG-025)
      await client.query(
        `UPDATE import_rows SET outcome = 'imported', target_record_id = $3, updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, r.id, reservationId],
      );
      importedCount += 1;
      continue;
    }

    if (r.entity_type === "reservations_future") {
      const startsAtUtc = new Date(String(p.startsAt));
      const endsAtUtc = new Date(String(p.endsAt));
      const partySize = Number(p.partySize);
      const localDate = utcToLocalDateString(startsAtUtc, restaurant.timezone);

      // Recharge toujours l'état live des allocations pour cette date (inclut les lignes précédentes du même lot !)
      const snapshot = await loadRestaurantAvailabilitySnapshot(
        client,
        params.restaurantId,
        localDate,
      );
      if (!snapshot) {
        throw new PortabilityEngineError(404, "NOT_FOUND", "Établissement introuvable.");
      }
      snapshotCache.set(localDate, snapshot);

      const preferredTableLabel = p.preferredTableLabel ? String(p.preferredTableLabel) : null;
      const preferredZoneId = p.preferredZoneId ? String(p.preferredZoneId) : null;

      let chosenTableIds: string[] | null = null;
      if (preferredTableLabel) {
        const target = snapshot.tables.find(
          (t) =>
            normalizeEntityName(t.label) === normalizeEntityName(preferredTableLabel) &&
            t.isActive &&
            t.zoneIsActive,
        );
        if (target) {
          const evalSingle = evaluateTableAllocations({
            partySize,
            slotStartUtc: startsAtUtc,
            slotEndUtc: endsAtUtc,
            tables: [target],
            combinations: [],
            activeBlocks: snapshot.activeBlocks,
          });
          chosenTableIds = evalSingle.best?.tableIds ?? null;
        }
      } else {
        const evalAll = evaluateTableAllocations({
          partySize,
          slotStartUtc: startsAtUtc,
          slotEndUtc: endsAtUtc,
          tables: snapshot.tables,
          combinations: snapshot.combinations,
          activeBlocks: snapshot.activeBlocks,
          preferredZoneId,
        });
        chosenTableIds = evalAll.best?.tableIds ?? null;
      }

      if (!chosenTableIds || chosenTableIds.length === 0) {
        throw new PortabilityEngineError(
          409,
          "OCCUPANCY_CONFLICT",
          `Conflit d'occupation détecté lors du commit pour la ligne #${r.row_number} : rollback atomique complet (DEC-084, DEC-086, MIG-011).`,
        );
      }

      const customerId = await resolveCustomerForImportCommitInTx(client, {
        restaurantId: params.restaurantId,
        jobId: params.jobId,
        sourceSystem: job.source_label,
        customerExternalId: (p.customerExternalId as string | null) ?? null,
        name: String(p.customerName),
        phoneE164: (p.customerPhone as string | null) ?? null,
        emailNormalized: (p.customerEmail as string | null) ?? null,
        notesRedacted: null,
      });

      const insRes = await client.query<{ id: string }>(
        `INSERT INTO reservations (
           restaurant_id, public_reference, customer_id, party_size,
           service_id, service_name, service_start, service_end, duration_minutes,
           state, confirmation_mode, expires_at, source, notes_redacted, source_import_job_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9,
                 'confirmed', 'auto', NULL, 'imported', $10, $11)
         RETURNING id`,
        [
          params.restaurantId,
          generatePublicReference(),
          customerId,
          partySize,
          (p.serviceId as string | null) ?? null,
          String(p.serviceName ?? "Service"),
          startsAtUtc.toISOString(),
          endsAtUtc.toISOString(),
          Number(p.durationMinutes ?? 90),
          (p.notesRedacted as string | null) ?? null,
          params.jobId,
        ],
      );
      const reservationId = insRes.rows[0]!.id;

      // Insertion allocations protégées par contrainte GiST EXCLUDE anti-chevauchement
      for (const tableId of chosenTableIds) {
        try {
          await client.query(
            `INSERT INTO reservation_table_allocations (
               restaurant_id, reservation_id, table_id, occupancy_period, active
             )
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), true)`,
            [
              params.restaurantId,
              reservationId,
              tableId,
              startsAtUtc.toISOString(),
              endsAtUtc.toISOString(),
            ],
          );
        } catch (err) {
          const pgErr = err as { code?: string };
          if (pgErr.code === "23P01") {
            throw new PortabilityEngineError(
              409,
              "OCCUPANCY_CONFLICT",
              `Conflit GiST d'occupation de table à la ligne #${r.row_number} : transaction annulée atomiquement.`,
            );
          }
          throw err;
        }
      }

      // Imputation quota Starter : exactement 1 unité par réservation future active (DEC-085, MIG-010)
      if (effectivePlanCode === "starter") {
        await client.query(
          `INSERT INTO quota_ledger (
             restaurant_id, reservation_id, cycle_key, subscription_cycle_id,
             entry_kind, units, idempotency_key
           )
           VALUES ($1, $2, $3, $4, $5, 1, $6)`,
          [
            params.restaurantId,
            reservationId,
            cycleKey,
            subscriptionCycleId,
            isGraceProvisional ? "grace_provisional" : "consume",
            `import:${params.jobId}:row:${r.row_number}`,
          ],
        );
        quotaUnitsConsumed += 1;
      }

      await client.query(
        `INSERT INTO reservation_events (
           restaurant_id, reservation_id, actor_user_id, actor_kind,
           from_state, to_state, event_type, metadata_redacted
         )
         VALUES ($1, $2, $3, 'staff', NULL, 'confirmed', 'imported_future', $4::jsonb)`,
        [
          params.restaurantId,
          reservationId,
          params.actorUserId,
          JSON.stringify({
            importJobId: params.jobId,
            rowNumber: r.row_number,
            quotaUnits: effectivePlanCode === "starter" ? 1 : 0,
            notificationsSent: 0,
          }),
        ],
      );

      if (r.source_external_id) {
        await client.query(
          `INSERT INTO external_record_links (
             restaurant_id, source_system, entity_type, source_external_id, target_id, import_job_id
           )
           VALUES ($1, $2, 'reservation', $3, $4, $5)`,
          [
            params.restaurantId,
            job.source_label,
            r.source_external_id,
            reservationId,
            params.jobId,
          ],
        );
      }

      await client.query(
        `UPDATE import_rows SET outcome = 'imported', target_record_id = $3, updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, r.id, reservationId],
      );
      importedCount += 1;
      continue;
    }

    if (r.entity_type === "zones_tables") {
      const zoneName = String(p.zoneName);
      const zoneNorm = normalizeEntityName(zoneName);
      const isActive = Boolean(p.isActive);
      const planWidth = typeof p.planWidth === "number" ? p.planWidth : null;
      const planHeight = typeof p.planHeight === "number" ? p.planHeight : null;

      let zoneId: string;
      const existingZone = await client.query<{ id: string }>(
        `SELECT id FROM zones WHERE restaurant_id = $1 AND name_normalized = $2 LIMIT 1`,
        [params.restaurantId, zoneNorm],
      );
      if (existingZone.rows[0]) {
        zoneId = existingZone.rows[0].id;
        if (planWidth !== null || planHeight !== null) {
          await client.query(
            `UPDATE zones
             SET plan_width = COALESCE($3, plan_width),
                 plan_height = COALESCE($4, plan_height),
                 updated_at = now()
             WHERE restaurant_id = $1 AND id = $2`,
            [params.restaurantId, zoneId, planWidth, planHeight],
          );
        }
      } else {
        if (isActive) {
          const activeZonesRes = await client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM zones WHERE restaurant_id = $1 AND is_active = true`,
            [params.restaurantId],
          );
          if (!canAddActiveZone(effectivePlanCode, activeZonesRes.rows[0]?.cnt ?? 0)) {
            throw new PortabilityEngineError(
              422,
              "BUSINESS_RULE",
              "Limite Starter de 1 zone active atteinte lors du commit (DEC-009).",
            );
          }
        }
        const insZ = await client.query<{ id: string }>(
          `INSERT INTO zones (restaurant_id, name, name_normalized, is_active, sort_order, plan_width, plan_height)
           VALUES ($1, $2, $3, $4, 0, $5, $6) RETURNING id`,
          [params.restaurantId, zoneName, zoneNorm, isActive, planWidth ?? 1000, planHeight ?? 620],
        );
        zoneId = insZ.rows[0]!.id;
      }

      const tableLabel = String(p.tableLabel);
      const tableShape = typeof p.shape === "string" ? p.shape : "rectangle";
      const posX = typeof p.posX === "number" ? p.posX : null;
      const posY = typeof p.posY === "number" ? p.posY : null;
      const width = typeof p.width === "number" ? p.width : null;
      const height = typeof p.height === "number" ? p.height : null;
      const rotation = typeof p.rotation === "number" ? p.rotation : null;
      const isLocked = Boolean(p.isLocked);

      const insT = await client.query<{ id: string }>(
        `INSERT INTO dining_tables (
           restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity, is_active,
           shape, pos_x, pos_y, width, height, rotation, is_locked
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [
          params.restaurantId,
          zoneId,
          tableLabel,
          normalizeEntityName(tableLabel),
          Number(p.minCapacity),
          Number(p.maxCapacity),
          isActive,
          tableShape,
          posX,
          posY,
          width,
          height,
          rotation,
          isLocked,
        ],
      );
      const tableId = insT.rows[0]!.id;

      if (r.source_external_id) {
        await client.query(
          `INSERT INTO external_record_links (
             restaurant_id, source_system, entity_type, source_external_id, target_id, import_job_id
           )
           VALUES ($1, $2, 'table', $3, $4, $5)`,
          [params.restaurantId, job.source_label, r.source_external_id, tableId, params.jobId],
        );
      }

      await client.query(
        `UPDATE import_rows SET outcome = 'imported', target_record_id = $3, updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, r.id, tableId],
      );
      importedCount += 1;
      continue;
    }

    if (r.entity_type === "zone_floor_elements") {
      const zoneName = String(p.zoneName);
      const zoneNorm = normalizeEntityName(zoneName);

      let zoneId: string;
      const existingZone = await client.query<{ id: string }>(
        `SELECT id FROM zones WHERE restaurant_id = $1 AND name_normalized = $2 LIMIT 1`,
        [params.restaurantId, zoneNorm],
      );
      if (existingZone.rows[0]) {
        zoneId = existingZone.rows[0].id;
      } else {
        const activeZonesRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM zones WHERE restaurant_id = $1 AND is_active = true`,
          [params.restaurantId],
        );
        if (!canAddActiveZone(effectivePlanCode, activeZonesRes.rows[0]?.cnt ?? 0)) {
          throw new PortabilityEngineError(
            422,
            "BUSINESS_RULE",
            "Limite Starter de 1 zone active atteinte lors du commit (DEC-009).",
          );
        }
        const insZ = await client.query<{ id: string }>(
          `INSERT INTO zones (restaurant_id, name, name_normalized, is_active, sort_order)
           VALUES ($1, $2, $3, true, 0) RETURNING id`,
          [params.restaurantId, zoneName, zoneNorm],
        );
        zoneId = insZ.rows[0]!.id;
      }

      const insEl = await client.query<{ id: string }>(
        `INSERT INTO zone_floor_elements (
           restaurant_id, zone_id, kind, label, pos_x, pos_y, width, height, rotation, is_locked, z_index
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [
          params.restaurantId,
          zoneId,
          String(p.kind),
          String(p.label),
          Number(p.posX),
          Number(p.posY),
          Number(p.width),
          Number(p.height),
          Number(p.rotation ?? 0),
          Boolean(p.isLocked),
          Number(p.zIndex ?? 0),
        ],
      );
      const elementId = insEl.rows[0]!.id;

      if (r.source_external_id) {
        await client.query(
          `INSERT INTO external_record_links (
             restaurant_id, source_system, entity_type, source_external_id, target_id, import_job_id
           )
           VALUES ($1, $2, 'floor_element', $3, $4, $5)`,
          [params.restaurantId, job.source_label, r.source_external_id, elementId, params.jobId],
        );
      }

      await client.query(
        `UPDATE import_rows SET outcome = 'imported', target_record_id = $3, updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, r.id, elementId],
      );
      importedCount += 1;
      continue;
    }

    if (r.entity_type === "schedules") {
      const insS = await client.query<{ id: string }>(
        `INSERT INTO service_schedules (
           restaurant_id, weekday, service_name, local_start, local_end,
           duration_minutes, slot_step_minutes, is_active
         )
         VALUES ($1, $2, $3, $4::time, $5::time, $6, 15, $7) RETURNING id`,
        [
          params.restaurantId,
          Number(p.weekday),
          String(p.serviceName),
          String(p.localStart),
          String(p.localEnd),
          Number(p.durationMinutes ?? 90),
          Boolean(p.isActive),
        ],
      );
      const scheduleId = insS.rows[0]!.id;

      if (r.source_external_id) {
        await client.query(
          `INSERT INTO external_record_links (
             restaurant_id, source_system, entity_type, source_external_id, target_id, import_job_id
           )
           VALUES ($1, $2, 'schedule', $3, $4, $5)`,
          [params.restaurantId, job.source_label, r.source_external_id, scheduleId, params.jobId],
        );
      }

      await client.query(
        `UPDATE import_rows SET outcome = 'imported', target_record_id = $3, updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, r.id, scheduleId],
      );
      importedCount += 1;
    }
  }

  const commitSummary: ImportCommitSummaryDto = {
    importedCount,
    skippedDuplicateCount,
    skippedExcludedCount,
    rejectedCount: 0,
    quotaUnitsConsumed,
    notificationsSent: 0, // DEC-087 & MIG-018 : zéro notification automatique
    committedAt: nowUtc.toISOString(),
  };

  // Purge du fichier brut source_payload après commit réussi (minimisation temporaire DEC-089)
  const updJob = await client.query<MigrationJobRow>(
    `UPDATE migration_jobs
     SET status = 'completed',
         source_payload = NULL,
         commit_summary = $3::jsonb,
         completed_at = $4::timestamptz,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, type, entity_kind, status, requested_by_user_id,
               source_label, source_filename, source_mime, source_format, source_timezone,
               file_sha256, file_size_bytes, object_key, NULL::bytea AS source_payload,
               detected_headers, total_rows, preview_version, preview_summary,
               commit_summary, metadata_redacted, expires_at, created_at, updated_at, completed_at`,
    [params.restaurantId, params.jobId, JSON.stringify(commitSummary), nowUtc.toISOString()],
  );

  const mappings = await loadJobMappingsInTx(client, params.restaurantId, params.jobId);
  const finalDto = mapImportJobRowToDto(updJob.rows[0]!, mappings);

  await appendMigrationAuditInTx(client, {
    restaurantId: params.restaurantId,
    jobId: params.jobId,
    actorId: params.actorUserId,
    action: "import_committed",
    detailsRedacted: {
      entityKind: job.entity_kind,
      importedCount,
      skippedDuplicateCount,
      skippedExcludedCount,
      quotaUnitsConsumed,
      notificationsSent: 0,
    },
  });

  await client.query(
    `INSERT INTO idempotency_keys (
       restaurant_id, actor_scope, operation, idempotency_key,
       request_hash, response_status, response_body
     )
     VALUES ($1, $2, 'data:import:commit', $3, $4, 200, $5::jsonb)`,
    [
      params.restaurantId,
      actorScope,
      params.idempotencyKey,
      params.requestHash,
      JSON.stringify({ job: finalDto }),
    ],
  );

  return {
    idempotentReplay: false,
    job: finalDto,
  };
}

export async function listImportResultsInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
  options?: { cursorRowNumber?: number; limit?: number },
): Promise<ImportResultsPageDto> {
  const job = await loadImportJobRowInTx(client, restaurantId, jobId);
  if (!job) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Job d'import introuvable.");
  }
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
  const afterRow = Math.max(0, options?.cursorRowNumber ?? 0);

  const totalRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM import_rows WHERE restaurant_id = $1 AND job_id = $2`,
    [restaurantId, jobId],
  );
  const rowsRes = await client.query<{
    id: string;
    row_number: number;
    entity_type: ImportEntityKindDto;
    source_external_id: string | null;
    normalized_fingerprint: string | null;
    preview_status: ImportRowPreviewStatus;
    outcome: ImportRowOutcome;
    error_code: string | null;
    target_record_id: string | null;
    redacted_details: Record<string, unknown>;
  }>(
    `SELECT id, row_number, entity_type, source_external_id, normalized_fingerprint,
            preview_status, outcome, error_code, target_record_id, redacted_details
     FROM import_rows
     WHERE restaurant_id = $1 AND job_id = $2 AND row_number > $3
     ORDER BY row_number ASC
     LIMIT $4`,
    [restaurantId, jobId, afterRow, limit + 1],
  );

  const hasMore = rowsRes.rows.length > limit;
  const sliced = hasMore ? rowsRes.rows.slice(0, limit) : rowsRes.rows;
  const rows: ImportRowResultDto[] = sliced.map((r) => ({
    id: r.id,
    rowNumber: Number(r.row_number),
    entityType: r.entity_type,
    sourceExternalId: r.source_external_id,
    normalizedFingerprint: r.normalized_fingerprint,
    previewStatus: r.preview_status,
    outcome: r.outcome,
    errorCode: r.error_code,
    targetRecordId: r.target_record_id,
    redactedDetails: r.redacted_details ?? {},
  }));

  const nextCursor = hasMore ? String(rows[rows.length - 1]?.rowNumber ?? "") : null;

  return {
    jobId,
    status: job.status,
    previewVersion: job.preview_version,
    total: totalRes.rows[0]?.cnt ?? 0,
    rows,
    nextCursor,
  };
}

// ==============================================================================
// EXPORT PORTABILITÉ ZIP (DEC-081, DEC-088, DEC-089, MIG-001, MIG-019..023, MIG-027, MIG-030)
// ==============================================================================

interface ExportJobJoinRow {
  id: string;
  restaurant_id: string;
  status: MigrationJobStatus;
  source_label: string;
  created_at: Date;
  completed_at: Date | null;
  format_version: string | null;
  file_sha256: string | null;
  byte_size: number | null;
  purge_at: Date | null;
  purged_at: Date | null;
  download_count: number | null;
  last_downloaded_at: Date | null;
  manifest_json: ExportJobDto["manifest"] | null;
}

function mapExportJoinRowToDto(row: ExportJobJoinRow, nowUtc: Date): ExportJobDto {
  const isExpiredOrPurged =
    row.status === "purged" ||
    row.status === "expired" ||
    row.purged_at !== null ||
    (row.purge_at !== null && new Date(row.purge_at).getTime() <= nowUtc.getTime());

  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    type: "export",
    status: isExpiredOrPurged ? "purged" : row.status,
    sourceLabel: row.source_label,
    formatVersion: row.format_version ?? PORTABILITY_LIMITS_V42.formatVersion,
    fileSha256: row.file_sha256,
    byteSize: row.byte_size !== null ? Number(row.byte_size) : null,
    purgeAt: row.purge_at ? formatPgDate(row.purge_at) : null,
    purgedAt: row.purged_at ? formatPgDate(row.purged_at) : null,
    downloadCount: Number(row.download_count ?? 0),
    lastDownloadedAt: row.last_downloaded_at ? formatPgDate(row.last_downloaded_at) : null,
    isExpiredOrPurged,
    manifest: row.manifest_json && Object.keys(row.manifest_json).length > 0 ? row.manifest_json : null,
    createdAt: formatPgDate(row.created_at),
    completedAt: row.completed_at ? formatPgDate(row.completed_at) : null,
  };
}

export async function purgeExpiredExportsInlineInTx(
  client: PoolClient,
  restaurantId: string,
  nowUtc: Date,
  storage: ObjectStoragePort | null = null,
): Promise<number> {
  const expired = await client.query<{ job_id: string; object_key: string }>(
    `UPDATE export_artifacts
     SET archive_bytes = NULL,
         download_token_hash = NULL,
         token_expires_at = NULL,
         purged_at = $2::timestamptz,
         updated_at = now()
     WHERE restaurant_id = $1
       AND purged_at IS NULL
       AND purge_at <= $2::timestamptz
     RETURNING job_id, object_key`,
    [restaurantId, nowUtc.toISOString()],
  );
  for (const row of expired.rows) {
    await client.query(
      `UPDATE migration_jobs SET status = 'purged', updated_at = now()
       WHERE restaurant_id = $1 AND id = $2`,
      [restaurantId, row.job_id],
    );
    if (storage) {
      await storage.deletePrivateObject(row.object_key).catch(() => undefined);
    }
  }
  return expired.rows.length;
}

export async function listExportJobsInTx(
  client: PoolClient,
  restaurantId: string,
  nowUtc = new Date(),
  storage: ObjectStoragePort | null = null,
): Promise<ExportJobsListDto> {
  await purgeExpiredExportsInlineInTx(client, restaurantId, nowUtc, storage);

  const restRes = await client.query<{
    id: string;
    name: string;
    timezone: string;
    current_plan_code: PlanCode;
  }>(`SELECT id, name, timezone, current_plan_code FROM restaurants WHERE id = $1 LIMIT 1`, [
    restaurantId,
  ]);
  const rest = restRes.rows[0];
  if (!rest) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const subRes = await client.query<{ state: string }>(
    `SELECT state FROM subscriptions WHERE restaurant_id = $1 LIMIT 1`,
    [restaurantId],
  );

  const res = await client.query<ExportJobJoinRow>(
    `SELECT j.id, j.restaurant_id, j.status, j.source_label, j.created_at, j.completed_at,
            a.format_version, a.file_sha256, a.byte_size, a.purge_at, a.purged_at,
            a.download_count, a.last_downloaded_at, a.manifest_json
     FROM migration_jobs j
     LEFT JOIN export_artifacts a ON a.restaurant_id = j.restaurant_id AND a.job_id = j.id
     WHERE j.restaurant_id = $1 AND j.type = 'export'
     ORDER BY j.created_at DESC
     LIMIT 30`,
    [restaurantId],
  );

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      timezone: rest.timezone,
      planCode: rest.current_plan_code,
      subscriptionState: subRes.rows[0]?.state ?? "draft",
    },
    jobs: res.rows.map((r) => mapExportJoinRowToDto(r, nowUtc)),
  };
}

/**
 * Génère l'archive ZIP de portabilité complète du restaurant courant uniquement (DEC-081, DEC-088).
 * Accessible au propriétaire principal sur Starter, Pro et Premium — Y COMPRIS en état `restricted` !
 * Exclut strictement mots de passe, TOTP, tokens privés, clés API, PAN et données d'autres tenants.
 */
export async function createExportJobInTx(
  client: PoolClient,
  restaurantId: string,
  actorUserId: string,
  body?: CreateExportJobBody,
  nowUtc = new Date(),
  storage: ObjectStoragePort | null = null,
): Promise<ExportJobDto> {
  await purgeExpiredExportsInlineInTx(client, restaurantId, nowUtc, storage);

  const restRes = await client.query<{
    id: string;
    organization_id: string;
    name: string;
    slug: string;
    timezone: string;
    status: string;
    current_plan_code: string;
    confirmation_mode: string;
    pending_ttl_minutes: number;
    self_cancel_cutoff_hours: number;
    created_at: Date;
  }>(
    `SELECT id, organization_id, name, slug, timezone, status, current_plan_code,
            confirmation_mode, pending_ttl_minutes, self_cancel_cutoff_hours, created_at
     FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // Requêtes séquentielles sous transaction RLS verrouillée sur restaurant_id (0 fuite inter-tenant, 0 secret)
  const customersRes = await client.query<{
    id: string;
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
    notes_redacted: string | null;
    consent_metadata: Record<string, unknown>;
    source_import_job_id: string | null;
    created_at: Date;
  }>(
    `SELECT id, name, phone_e164, email_normalized, notes_redacted,
            consent_metadata, source_import_job_id, created_at
     FROM customers
     WHERE restaurant_id = $1
     ORDER BY created_at ASC, id ASC`,
    [restaurantId],
  );

  const reservationsRes = await client.query<{
    id: string;
    public_reference: string;
    customer_id: string;
    party_size: number;
    service_id: string | null;
    service_name: string;
    service_start: Date;
    service_end: Date;
    duration_minutes: number;
    state: string;
    confirmation_mode: string;
    source: string;
    notes_redacted: string | null;
    canceled_at: Date | null;
    cancel_reason: string | null;
    source_import_job_id: string | null;
    created_at: Date;
  }>(
    `SELECT id, public_reference, customer_id, party_size, service_id, service_name,
            service_start, service_end, duration_minutes, state, confirmation_mode,
            source, notes_redacted, canceled_at, cancel_reason, source_import_job_id, created_at
     FROM reservations
     WHERE restaurant_id = $1
     ORDER BY service_start ASC, id ASC`,
    [restaurantId],
  );

  const zonesRes = await client.query<{
    id: string;
    name: string;
    is_active: boolean;
    sort_order: number;
    plan_width: number;
    plan_height: number;
    layout_version: number;
    created_at: Date;
  }>(
    `SELECT id, name, is_active, sort_order, plan_width, plan_height, layout_version, created_at
     FROM zones WHERE restaurant_id = $1 ORDER BY sort_order ASC, name ASC`,
    [restaurantId],
  );

  const tablesRes = await client.query<{
    id: string;
    zone_id: string;
    label: string;
    min_capacity: number;
    max_capacity: number;
    is_active: boolean;
    shape: string;
    pos_x: string | number | null;
    pos_y: string | number | null;
    width: string | number | null;
    height: string | number | null;
    rotation: string | number | null;
    is_locked: boolean;
    created_at: Date;
  }>(
    `SELECT id, zone_id, label, min_capacity, max_capacity, is_active,
            shape, pos_x, pos_y, width, height, rotation, is_locked, created_at
     FROM dining_tables WHERE restaurant_id = $1 ORDER BY label ASC`,
    [restaurantId],
  );

  const floorElementsRes = await client.query<{
    id: string;
    zone_id: string;
    kind: string;
    label: string;
    pos_x: string | number;
    pos_y: string | number;
    width: string | number;
    height: string | number;
    rotation: string | number;
    is_locked: boolean;
    z_index: number;
    created_at: Date;
  }>(
    `SELECT id, zone_id, kind, label, pos_x, pos_y, width, height, rotation, is_locked, z_index, created_at
     FROM zone_floor_elements
     WHERE restaurant_id = $1
     ORDER BY zone_id ASC, z_index ASC, id ASC`,
    [restaurantId],
  );

  const allocsRes = await client.query<{
    id: string;
    reservation_id: string;
    table_id: string;
    starts_at: Date;
    ends_at: Date;
    active: boolean;
  }>(
    `SELECT id, reservation_id, table_id, lower(occupancy_period) AS starts_at,
            upper(occupancy_period) AS ends_at, active
     FROM reservation_table_allocations
     WHERE restaurant_id = $1
     ORDER BY starts_at ASC, id ASC`,
    [restaurantId],
  );

  const servicesRes = await client.query<{
    id: string;
    weekday: number;
    service_name: string;
    local_start: string;
    local_end: string;
    duration_minutes: number;
    slot_step_minutes: number;
    is_active: boolean;
  }>(
    `SELECT id, weekday, service_name, local_start::text, local_end::text,
            duration_minutes, slot_step_minutes, is_active
     FROM service_schedules
     WHERE restaurant_id = $1
     ORDER BY weekday ASC, local_start ASC`,
    [restaurantId],
  );

  const billingRes = await client.query<{
    id: string;
    order_id: string;
    document_reference: string;
    document_type: string;
    amount_minor: number;
    currency: string;
    fne_reference: string | null;
    status: string;
    issued_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id, order_id, document_reference, document_type, amount_minor,
            currency, fne_reference, status, issued_at, created_at
     FROM billing_documents
     WHERE restaurant_id = $1
     ORDER BY created_at ASC`,
    [restaurantId],
  );

  const dataset: PortabilityExportDataset = {
    exportedAtUtc: nowUtc.toISOString(),
    restaurant: {
      id: rest.id,
      organizationId: rest.organization_id,
      name: rest.name,
      slug: rest.slug,
      timezone: rest.timezone,
      status: rest.status,
      currentPlanCode: rest.current_plan_code,
      confirmationMode: rest.confirmation_mode,
      pendingTtlMinutes: Number(rest.pending_ttl_minutes),
      selfCancelCutoffHours: Number(rest.self_cancel_cutoff_hours),
      createdAt: formatPgDate(rest.created_at),
    },
    customers: customersRes.rows.map((c) => ({
      id: c.id,
      name: c.name,
      phoneE164: c.phone_e164,
      emailNormalized: c.email_normalized,
      notesRedacted: c.notes_redacted,
      consentMetadata: c.consent_metadata ?? {},
      sourceImportJobId: c.source_import_job_id,
      createdAt: formatPgDate(c.created_at),
    })),
    reservations: reservationsRes.rows.map((r) => ({
      id: r.id,
      publicReference: r.public_reference,
      customerId: r.customer_id,
      partySize: Number(r.party_size),
      serviceId: r.service_id,
      serviceName: r.service_name,
      serviceStart: formatPgDate(r.service_start),
      serviceEnd: formatPgDate(r.service_end),
      durationMinutes: Number(r.duration_minutes),
      state: r.state,
      confirmationMode: r.confirmation_mode,
      source: r.source,
      notesRedacted: r.notes_redacted,
      canceledAt: r.canceled_at ? formatPgDate(r.canceled_at) : null,
      cancelReason: r.cancel_reason,
      sourceImportJobId: r.source_import_job_id,
      createdAt: formatPgDate(r.created_at),
    })),
    zones: zonesRes.rows.map((z) => ({
      id: z.id,
      name: z.name,
      isActive: z.is_active,
      sortOrder: Number(z.sort_order),
      planWidth: Number(z.plan_width ?? 1000),
      planHeight: Number(z.plan_height ?? 620),
      layoutVersion: Number(z.layout_version ?? 1),
      createdAt: formatPgDate(z.created_at),
    })),
    tables: tablesRes.rows.map((t) => ({
      id: t.id,
      zoneId: t.zone_id,
      label: t.label,
      minCapacity: Number(t.min_capacity),
      maxCapacity: Number(t.max_capacity),
      isActive: t.is_active,
      shape: t.shape ?? "rectangle",
      posX: t.pos_x !== null && t.pos_x !== undefined ? Number(t.pos_x) : null,
      posY: t.pos_y !== null && t.pos_y !== undefined ? Number(t.pos_y) : null,
      width: t.width !== null && t.width !== undefined ? Number(t.width) : null,
      height: t.height !== null && t.height !== undefined ? Number(t.height) : null,
      rotation: t.rotation !== null && t.rotation !== undefined ? Number(t.rotation) : null,
      isLocked: Boolean(t.is_locked),
      createdAt: formatPgDate(t.created_at),
    })),
    zoneFloorElements: floorElementsRes.rows.map((el) => ({
      id: el.id,
      zoneId: el.zone_id,
      kind: el.kind,
      label: el.label,
      posX: Number(el.pos_x),
      posY: Number(el.pos_y),
      width: Number(el.width),
      height: Number(el.height),
      rotation: Number(el.rotation ?? 0),
      isLocked: Boolean(el.is_locked),
      zIndex: Number(el.z_index ?? 0),
      createdAt: formatPgDate(el.created_at),
    })),
    allocations: allocsRes.rows.map((a) => ({
      id: a.id,
      reservationId: a.reservation_id,
      tableId: a.table_id,
      startsAt: formatPgDate(a.starts_at),
      endsAt: formatPgDate(a.ends_at),
      active: a.active,
    })),
    services: servicesRes.rows.map((s) => ({
      id: s.id,
      weekday: Number(s.weekday),
      serviceName: s.service_name,
      localStart: formatPgTime(s.local_start),
      localEnd: formatPgTime(s.local_end),
      durationMinutes: Number(s.duration_minutes),
      slotStepMinutes: Number(s.slot_step_minutes),
      isActive: s.is_active,
    })),
    billingDocuments: billingRes.rows.map((b) => ({
      id: b.id,
      orderId: b.order_id,
      documentReference: b.document_reference,
      documentType: b.document_type,
      amountMinor: Number(b.amount_minor),
      currency: b.currency,
      fneReference: b.fne_reference,
      status: b.status,
      issuedAt: b.issued_at ? formatPgDate(b.issued_at) : null,
      createdAt: formatPgDate(b.created_at),
    })),
  };

  const { zipBytes, zipSha256, manifest } = buildPortabilityExportZip(dataset);
  const purgeAt = new Date(
    nowUtc.getTime() + PORTABILITY_LIMITS_V42.exportArtifactPurgeHours * 60 * 60 * 1000,
  );
  const label = body?.label?.trim() || `Archive portabilité ${rest.slug}`;

  const jobIns = await client.query<{ id: string; created_at: Date; completed_at: Date }>(
    `INSERT INTO migration_jobs (
       restaurant_id, type, entity_kind, status, requested_by_user_id,
       source_label, source_timezone, file_sha256, file_size_bytes,
       expires_at, completed_at
     )
     VALUES ($1, 'export', NULL, 'ready', $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz)
     RETURNING id, created_at, completed_at`,
    [
      restaurantId,
      actorUserId,
      label,
      rest.timezone,
      zipSha256,
      zipBytes.byteLength,
      purgeAt.toISOString(),
      nowUtc.toISOString(),
    ],
  );
  const jobId = jobIns.rows[0]!.id;
  const objectKey = `exports/${restaurantId}/${jobId}/portability-${rest.slug}.zip`;

  if (storage) {
    await storage.putPrivateObject(objectKey, zipBytes);
  }

  try {
    await client.query(
      `INSERT INTO export_artifacts (
         restaurant_id, job_id, object_key, format_version, file_sha256,
         byte_size, archive_bytes, manifest_json, purge_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz)`,
      [
        restaurantId,
        jobId,
        objectKey,
        manifest.formatVersion,
        zipSha256,
        zipBytes.byteLength,
        storage ? null : Buffer.from(zipBytes),
        JSON.stringify(manifest),
        purgeAt.toISOString(),
      ],
    );

    await appendMigrationAuditInTx(client, {
      restaurantId,
      jobId,
      actorId: actorUserId,
      action: "export_created",
      detailsRedacted: {
        fileSha256: zipSha256,
        byteSize: zipBytes.byteLength,
        fileCount: manifest.files.length,
        customersCount: dataset.customers.length,
        reservationsCount: dataset.reservations.length,
        purgeAt: purgeAt.toISOString(),
      },
    });

    return await getExportJobInTx(client, restaurantId, jobId, nowUtc, storage);
  } catch (err) {
    if (storage) {
      await storage.deletePrivateObject(objectKey).catch(() => undefined);
    }
    throw err;
  }
}

export async function getExportJobInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
  nowUtc = new Date(),
  storage: ObjectStoragePort | null = null,
): Promise<ExportJobDto> {
  await purgeExpiredExportsInlineInTx(client, restaurantId, nowUtc, storage);

  const res = await client.query<ExportJobJoinRow>(
    `SELECT j.id, j.restaurant_id, j.status, j.source_label, j.created_at, j.completed_at,
            a.format_version, a.file_sha256, a.byte_size, a.purge_at, a.purged_at,
            a.download_count, a.last_downloaded_at, a.manifest_json
     FROM migration_jobs j
     LEFT JOIN export_artifacts a ON a.restaurant_id = j.restaurant_id AND a.job_id = j.id
     WHERE j.restaurant_id = $1 AND j.id = $2 AND j.type = 'export'
     LIMIT 1`,
    [restaurantId, jobId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Export de portabilité introuvable.");
  }
  return mapExportJoinRowToDto(row, nowUtc);
}

export type ExportDownloadLinkOutcome =
  | { ok: true; link: ExportDownloadLinkDto }
  | { ok: false; status: 410; code: "ARTIFACT_EXPIRED"; message: string };

export async function createExportDownloadLinkInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
  actorUserId: string,
  nowUtc = new Date(),
  storage: ObjectStoragePort | null = null,
): Promise<ExportDownloadLinkOutcome> {
  await purgeExpiredExportsInlineInTx(client, restaurantId, nowUtc, storage);

  const res = await client.query<{
    id: string;
    file_sha256: string;
    byte_size: number;
    purge_at: Date;
    purged_at: Date | null;
    has_bytes: boolean;
  }>(
    `SELECT id, file_sha256, byte_size, purge_at, purged_at, (archive_bytes IS NOT NULL) AS has_bytes
     FROM export_artifacts
     WHERE restaurant_id = $1 AND job_id = $2
     FOR UPDATE`,
    [restaurantId, jobId],
  );
  const art = res.rows[0];
  if (!art) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Artefact d'export introuvable.");
  }

  const hasPayload = art.has_bytes || storage !== null;
  if (art.purged_at !== null || !hasPayload || new Date(art.purge_at).getTime() <= nowUtc.getTime()) {
    return {
      ok: false,
      status: 410,
      code: "ARTIFACT_EXPIRED",
      message:
        "L'archive d'export a expiré et a été purgée (délai maximal de 24 heures — DEC-089, MIG-023).",
    };
  }

  const { rawToken, tokenHash } = generateOpaqueToken();
  const tokenExpiresAt = new Date(
    Math.min(
      nowUtc.getTime() + PORTABILITY_LIMITS_V42.downloadLinkTtlMinutes * 60 * 1000,
      new Date(art.purge_at).getTime(),
    ),
  );

  await client.query(
    `UPDATE export_artifacts
     SET download_token_hash = $3,
         token_expires_at = $4::timestamptz,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [restaurantId, art.id, tokenHash, tokenExpiresAt.toISOString()],
  );

  await appendMigrationAuditInTx(client, {
    restaurantId,
    jobId,
    actorId: actorUserId,
    action: "export_download_link_issued",
    detailsRedacted: {
      expiresAt: tokenExpiresAt.toISOString(),
      ttlMinutes: PORTABILITY_LIMITS_V42.downloadLinkTtlMinutes,
    },
  });

  return {
    ok: true,
    link: {
      jobId,
      downloadUrl: `/api/v1/restaurants/${restaurantId}/data/exports/${jobId}/download?token=${rawToken}`,
      expiresAt: tokenExpiresAt.toISOString(),
      ttlMinutes: PORTABILITY_LIMITS_V42.downloadLinkTtlMinutes,
      fileSha256: art.file_sha256,
      byteSize: Number(art.byte_size),
    },
  };
}

export type DownloadExportArtifactOutcome =
  | { ok: true; zipBytes: Uint8Array; filename: string; sha256: string }
  | { ok: false; status: 410; code: "ARTIFACT_EXPIRED"; message: string };

export async function downloadExportArtifactInTx(
  client: PoolClient,
  restaurantId: string,
  jobId: string,
  actorUserId: string,
  rawToken: string | null,
  nowUtc = new Date(),
  storage: ObjectStoragePort | null = null,
): Promise<DownloadExportArtifactOutcome> {
  await purgeExpiredExportsInlineInTx(client, restaurantId, nowUtc, storage);

  if (!rawToken || rawToken.trim().length < 16) {
    throw new PortabilityEngineError(
      403,
      "DATA_PORTABILITY_FORBIDDEN",
      "Jeton éphémère de téléchargement manquant : générez un lien sécurisé (MIG-027).",
    );
  }

  const res = await client.query<{
    id: string;
    object_key: string;
    file_sha256: string;
    archive_bytes: Buffer | null;
    download_token_hash: string | null;
    token_expires_at: Date | null;
    purge_at: Date;
    purged_at: Date | null;
    slug: string;
  }>(
    `SELECT a.id, a.object_key, a.file_sha256, a.archive_bytes, a.download_token_hash,
            a.token_expires_at, a.purge_at, a.purged_at, r.slug
     FROM export_artifacts a
     INNER JOIN restaurants r ON r.id = a.restaurant_id
     WHERE a.restaurant_id = $1 AND a.job_id = $2
     FOR UPDATE OF a`,
    [restaurantId, jobId],
  );
  const art = res.rows[0];
  if (!art) {
    throw new PortabilityEngineError(404, "NOT_FOUND", "Artefact d'export introuvable.");
  }

  if (
    art.purged_at !== null ||
    (!art.archive_bytes && !storage) ||
    new Date(art.purge_at).getTime() <= nowUtc.getTime()
  ) {
    return {
      ok: false,
      status: 410,
      code: "ARTIFACT_EXPIRED",
      message: "L'archive d'export a expiré et a été purgée (MIG-023).",
    };
  }

  if (!art.download_token_hash || !art.token_expires_at) {
    return {
      ok: false,
      status: 410,
      code: "ARTIFACT_EXPIRED",
      message:
        "Aucun lien éphémère actif pour cette archive : générez un nouveau lien sécurisé.",
    };
  }

  if (new Date(art.token_expires_at).getTime() <= nowUtc.getTime()) {
    return {
      ok: false,
      status: 410,
      code: "ARTIFACT_EXPIRED",
      message:
        "Le lien éphémère de téléchargement (15 minutes) a expiré : générez un nouveau lien (MIG-023).",
    };
  }

  const providedHash = hashToken(rawToken.trim());
  const expectedBuf = Buffer.from(art.download_token_hash, "utf8");
  const providedBuf = Buffer.from(providedHash, "utf8");
  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    throw new PortabilityEngineError(
      403,
      "DATA_PORTABILITY_FORBIDDEN",
      "Jeton de téléchargement invalide.",
    );
  }

  const zipBytes = art.archive_bytes
    ? new Uint8Array(art.archive_bytes)
    : storage
      ? await storage.getPrivateObject(art.object_key)
      : null;

  if (!zipBytes) {
    return {
      ok: false,
      status: 410,
      code: "ARTIFACT_EXPIRED",
      message: "L'archive d'export a expiré et a été purgée (MIG-023).",
    };
  }

  await client.query(
    `UPDATE export_artifacts
     SET download_count = download_count + 1,
         last_downloaded_at = $3::timestamptz,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [restaurantId, art.id, nowUtc.toISOString()],
  );

  await appendMigrationAuditInTx(client, {
    restaurantId,
    jobId,
    actorId: actorUserId,
    action: "export_downloaded",
    detailsRedacted: {
      fileSha256: art.file_sha256,
      byteSize: zipBytes.byteLength,
    },
  });

  return {
    ok: true,
    zipBytes,
    filename: `restaurant-os-portability-${art.slug}-${jobId.slice(0, 8)}.zip`,
    sha256: art.file_sha256,
  };
}
