import {
  AVAILABILITY_POLICY_V42,
  isValidIanaTimeZone,
  localDateTimeToUtc,
  normalizeEntityName,
  normalizeLocalTime,
  type AllowedDurationMinutes,
} from "./availability";
import { normalizeCustomerEmail, type ReservationState } from "./reservations";

/**
 * Constantes figées V4.2 pour la portabilité et migration (17_Portabilite_et_migration.md,
 * DEC-081 à DEC-090, MIG-001..030).
 */
export const PORTABILITY_LIMITS_V42 = {
  maxFileSizeBytes: 10 * 1024 * 1024, // 10 MiB strict (413 FILE_TOO_LARGE)
  maxRows: 20_000, // 20 000 lignes max par fichier (413 FILE_TOO_LARGE)
  downloadLinkTtlMinutes: 15, // Validité lien éphémère de téléchargement ZIP
  exportArtifactPurgeHours: 24, // Purge automatique de l'artefact ZIP
  importJobTtlHours: 24, // Expiration d'un job d'import non finalisé
  maxXlsxCompressionRatio: 100, // Garde anti zip-bomb (MIG-028)
  maxXlsxUncompressedBytes: 32 * 1024 * 1024, // Plafond décompression cumulé XLSX (32 MiB)
  maxXlsxEntryCount: 200, // Nombre max d'entrées dans un package XLSX
  formatVersion: "1.0" as const,
} as const;

export type ImportEntityKind =
  | "customers"
  | "reservations_history"
  | "reservations_future"
  | "zones_tables"
  | "schedules"
  | "zone_floor_elements";

export type MigrationJobType = "import" | "export";

export type MigrationJobStatus =
  | "draft"
  | "uploaded"
  | "mapped"
  | "previewed"
  | "committing"
  | "completed"
  | "failed"
  | "expired"
  | "ready"
  | "purged";

export type ImportRowPreviewStatus =
  | "ready"
  | "duplicate_existing"
  | "duplicate_potential"
  | "conflict"
  | "invalid"
  | "to_review"
  | "excluded";

export type ImportRowOutcome =
  | "pending"
  | "imported"
  | "skipped_duplicate"
  | "skipped_excluded"
  | "rejected"
  | "failed";

export type PortabilityFormatErrorCode = "INVALID_FILE_FORMAT" | "FILE_TOO_LARGE" | "INVALID_MAPPING";

export class PortabilityFormatError extends Error {
  readonly code: PortabilityFormatErrorCode;
  readonly status: number;

  constructor(code: PortabilityFormatErrorCode, status: number, message: string) {
    super(message);
    this.name = "PortabilityFormatError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Liste blanche stricte des champs importables par type d'entité (DEC-083, 17_Portabilite §3).
 */
export interface EntityFieldSpec {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

export const IMPORT_FIELD_WHITELIST: Readonly<Record<ImportEntityKind, EntityFieldSpec>> = {
  customers: {
    required: ["name"],
    optional: ["external_id", "phone", "email", "notes", "marketing_opt_in", "consent_proof"],
  },
  reservations_history: {
    required: ["customer_name", "starts_at", "party_size", "state"],
    optional: [
      "external_id",
      "customer_external_id",
      "customer_phone",
      "customer_email",
      "duration_minutes",
      "service_name",
      "notes",
    ],
  },
  reservations_future: {
    required: ["customer_name", "starts_at", "party_size"],
    optional: [
      "external_id",
      "customer_external_id",
      "customer_phone",
      "customer_email",
      "state",
      "duration_minutes",
      "table_label",
      "zone_name",
      "service_name",
      "notes",
    ],
  },
  zones_tables: {
    required: ["zone_name", "table_label", "min_capacity", "max_capacity"],
    optional: [
      "external_id",
      "is_active",
      "plan_width",
      "plan_height",
      "shape",
      "pos_x",
      "pos_y",
      "width",
      "height",
      "rotation",
      "is_locked",
    ],
  },
  schedules: {
    required: ["weekday", "service_name", "local_start", "local_end"],
    optional: ["external_id", "duration_minutes", "is_active"],
  },
  zone_floor_elements: {
    required: ["zone_name", "kind", "label", "pos_x", "pos_y", "width", "height"],
    optional: ["external_id", "rotation", "is_locked", "z_index"],
  },
} as const;

export const FORBIDDEN_IMPORT_TARGET_FIELDS: ReadonlySet<string> = new Set([
  "password",
  "password_hash",
  "totp",
  "totp_secret",
  "api_key",
  "secret",
  "token",
  "token_hash",
  "private_token",
  "pan",
  "card_number",
  "cvv",
  "restaurant_id",
  "organization_id",
  "role_id",
  "is_primary_owner",
  "billing_status",
  "paid_at",
  "subscription_state",
  "amount_minor",
  "fne_reference",
]);

export interface ColumnMappingEntry {
  sourceColumn: string;
  targetField: string;
}

export interface MappingValidationResult {
  valid: boolean;
  errors: Array<{ field: string; reason: string }>;
  normalizedMappings: ColumnMappingEntry[];
}

export function validateImportMapping(
  entityKind: ImportEntityKind,
  detectedHeaders: readonly string[],
  mappings: readonly ColumnMappingEntry[],
): MappingValidationResult {
  const errors: Array<{ field: string; reason: string }> = [];
  const spec = IMPORT_FIELD_WHITELIST[entityKind];
  const allowed = new Set([...spec.required, ...spec.optional]);
  const headerSet = new Set(detectedHeaders.map((h) => h.trim()));
  const seenTargets = new Set<string>();
  const normalizedMappings: ColumnMappingEntry[] = [];

  for (const item of mappings) {
    const sourceColumn = item.sourceColumn.trim();
    const targetField = item.targetField.trim().toLowerCase();

    if (!sourceColumn) {
      errors.push({ field: targetField || "mapping", reason: "Colonne source vide." });
      continue;
    }
    if (FORBIDDEN_IMPORT_TARGET_FIELDS.has(targetField)) {
      errors.push({
        field: targetField,
        reason: `Le champ sensible ou système « ${targetField} » est strictement interdit à l'import (DEC-083).`,
      });
      continue;
    }
    if (!allowed.has(targetField)) {
      errors.push({
        field: targetField,
        reason: `Le champ cible « ${targetField} » ne figure pas dans la liste blanche pour ${entityKind}.`,
      });
      continue;
    }
    if (headerSet.size > 0 && !headerSet.has(sourceColumn)) {
      errors.push({
        field: sourceColumn,
        reason: `La colonne source « ${sourceColumn} » n'existe pas dans l'en-tête du fichier téléversé.`,
      });
      continue;
    }
    if (seenTargets.has(targetField)) {
      errors.push({
        field: targetField,
        reason: `Le champ cible « ${targetField} » est mappé plusieurs fois.`,
      });
      continue;
    }
    seenTargets.add(targetField);
    normalizedMappings.push({ sourceColumn, targetField });
  }

  for (const req of spec.required) {
    if (!seenTargets.has(req)) {
      errors.push({
        field: req,
        reason: `Le champ obligatoire « ${req} » doit être associé à une colonne du fichier.`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    normalizedMappings,
  };
}

// ==============================================================================
// Neutralisation CSV / Excel injection (DEC-089, MIG-020) & Sérialisation CSV
// ==============================================================================

const DANGEROUS_CSV_PREFIX_REGEX = /^[=+\-@\t\r]/;
const DANGEROUS_TRIMMED_FORMULA_REGEX = /^[\s]*[=@]/;

export function hasDangerousFormulaPrefix(value: string): boolean {
  if (!value) return false;
  return DANGEROUS_CSV_PREFIX_REGEX.test(value) || DANGEROUS_TRIMMED_FORMULA_REGEX.test(value);
}

/**
 * Neutralise toute cellule pouvant être interprétée comme une formule tableur (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * en la préfixant d'une apostrophe `'` (DEC-089, MIG-020).
 */
export function neutralizeCsvCell(rawValue: string | number | boolean | null | undefined): string {
  if (rawValue === null || rawValue === undefined) return "";
  const str = String(rawValue);
  if (str.length === 0) return "";
  if (DANGEROUS_CSV_PREFIX_REGEX.test(str)) {
    return `'${str}`;
  }
  return str;
}

function quoteCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Sérialise un tableau en CSV UTF-8 RFC 4180 avec neutralisation systématique anti-injection tableur.
 */
export function serializeCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
): string {
  const lines: string[] = [];
  lines.push(headers.map((h) => quoteCsvField(neutralizeCsvCell(h))).join(","));
  for (const row of rows) {
    lines.push(row.map((cell) => quoteCsvField(neutralizeCsvCell(cell))).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

// ==============================================================================
// Parseur CSV UTF-8 / BOM robuste (MIG-003, MIG-004, 10 Mo / 20 000 lignes)
// ==============================================================================

export interface ParsedTabularData {
  format: "csv" | "xlsx";
  headers: string[];
  rows: Array<{ rowNumber: number; values: Record<string, string> }>;
  totalRows: number;
  warnings: string[];
}

const FORBIDDEN_FILE_EXTENSIONS = [
  ".xlsm",
  ".xlsb",
  ".xltm",
  ".xlam",
  ".docm",
  ".exe",
  ".dll",
  ".bat",
  ".cmd",
  ".sh",
  ".ps1",
  ".js",
  ".vbs",
  ".zip",
  ".gz",
  ".tar",
  ".rar",
  ".7z",
];

export function detectFileFormatFromNameAndBytes(
  filename: string,
  bytes: Uint8Array,
  mimeType?: string | null,
): "csv" | "xlsx" {
  const lowerName = filename.trim().toLowerCase();
  for (const forbidden of FORBIDDEN_FILE_EXTENSIONS) {
    if (lowerName.endsWith(forbidden)) {
      throw new PortabilityFormatError(
        "INVALID_FILE_FORMAT",
        400,
        `Extension de fichier interdite (${forbidden}) : seuls les fichiers .csv UTF-8 et .xlsx sans macro sont acceptés (DEC-082, MIG-004).`,
      );
    }
  }

  if (bytes.byteLength === 0) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Le fichier soumis est vide.");
  }

  if (bytes.byteLength > PORTABILITY_LIMITS_V42.maxFileSizeBytes) {
    throw new PortabilityFormatError(
      "FILE_TOO_LARGE",
      413,
      `Taille maximale dépassée : ${PORTABILITY_LIMITS_V42.maxFileSizeBytes / (1024 * 1024)} Mo maximum par fichier (DEC-089).`,
    );
  }

  const lowerMime = (mimeType ?? "").toLowerCase();
  if (lowerMime.includes("macroenabled") || lowerMime.includes("ms-excel.sheet.macro")) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Les classeurs avec macros (.xlsm / macroEnabled) sont strictement refusés (MIG-004).",
    );
  }

  const isZipMagic =
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;

  if (isZipMagic) {
    if (lowerName.endsWith(".csv")) {
      throw new PortabilityFormatError(
        "INVALID_FILE_FORMAT",
        400,
        "Le contenu binaire ne correspond pas à un fichier CSV UTF-8.",
      );
    }
    return "xlsx";
  }

  if (lowerName.endsWith(".xlsx")) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Signature binaire XLSX invalide (archive OOXML attendue).",
    );
  }

  // Rejet de signatures binaires connues (ELF, PE/MZ, PDF, PNG, JPEG, GZIP)
  if (
    (bytes[0] === 0x4d && bytes[1] === 0x5a) || // MZ executable
    (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) || // ELF
    (bytes[0] === 0x1f && bytes[1] === 0x8b) || // GZIP
    (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) // PDF
  ) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Format binaire non pris en charge : veuillez fournir un fichier CSV UTF-8 ou XLSX standard.",
    );
  }

  return "csv";
}

function detectCsvDelimiter(firstLine: string): "," | ";" {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i];
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === ",") commas += 1;
      else if (ch === ";") semis += 1;
    }
  }
  return semis > commas ? ";" : ",";
}

export function parseCsvContent(input: Uint8Array | string): ParsedTabularData {
  let text: string;
  if (typeof input === "string") {
    text = input;
  } else {
    if (input.byteLength > PORTABILITY_LIMITS_V42.maxFileSizeBytes) {
      throw new PortabilityFormatError(
        "FILE_TOO_LARGE",
        413,
        "Taille maximale de 10 Mo dépassée (DEC-089).",
      );
    }
    for (let i = 0; i < Math.min(input.byteLength, 8192); i += 1) {
      if (input[i] === 0x00) {
        throw new PortabilityFormatError(
          "INVALID_FILE_FORMAT",
          400,
          "Octet nul détecté dans le fichier CSV : encodage UTF-8 requis.",
        );
      }
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      text = decoder.decode(input);
    } catch {
      throw new PortabilityFormatError(
        "INVALID_FILE_FORMAT",
        400,
        "Encodage UTF-8 invalide dans le fichier CSV.",
      );
    }
  }

  // Supprime BOM UTF-8 (MIG-003)
  if (text.startsWith("\uFEFF")) {
    text = text.slice(1);
  }

  if (text.trim().length === 0) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Le fichier CSV est vide.");
  }

  const firstNewline = text.search(/\r?\n/);
  const headerSample = firstNewline === -1 ? text : text.slice(0, firstNewline);
  const delimiter = detectCsvDelimiter(headerSample);

  const rawRecords: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell);
      currentCell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(currentCell);
      currentCell = "";
      if (currentRow.some((c) => c.trim().length > 0)) {
        rawRecords.push(currentRow);
        if (rawRecords.length - 1 > PORTABILITY_LIMITS_V42.maxRows) {
          throw new PortabilityFormatError(
            "FILE_TOO_LARGE",
            413,
            `Plafond maximal de ${PORTABILITY_LIMITS_V42.maxRows} lignes dépassé : scindez l'import en plusieurs lots (DEC-089).`,
          );
        }
      }
      currentRow = [];
    } else {
      currentCell += ch;
    }
  }

  if (inQuotes) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Guillemet non fermé dans le fichier CSV.",
    );
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    if (currentRow.some((c) => c.trim().length > 0)) {
      rawRecords.push(currentRow);
    }
  }

  if (rawRecords.length === 0) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Aucun en-tête CSV détecté.");
  }

  const headers = rawRecords[0]!.map((h) => h.trim()).filter((h) => h.length > 0);
  if (headers.length === 0) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "En-têtes CSV vides.");
  }
  const uniqueHeaders = new Set(headers);
  if (uniqueHeaders.size !== headers.length) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Des colonnes d'en-tête en double ont été détectées dans le CSV.",
    );
  }

  const dataRecords = rawRecords.slice(1);
  if (dataRecords.length > PORTABILITY_LIMITS_V42.maxRows) {
    throw new PortabilityFormatError(
      "FILE_TOO_LARGE",
      413,
      `Plafond maximal de ${PORTABILITY_LIMITS_V42.maxRows} lignes dépassé (DEC-089).`,
    );
  }

  const rows: Array<{ rowNumber: number; values: Record<string, string> }> = [];
  for (let idx = 0; idx < dataRecords.length; idx += 1) {
    const record = dataRecords[idx]!;
    const values: Record<string, string> = {};
    for (let col = 0; col < headers.length; col += 1) {
      values[headers[col]!] = (record[col] ?? "").trim();
    }
    rows.push({ rowNumber: idx + 1, values });
  }

  return {
    format: "csv",
    headers,
    rows,
    totalRows: rows.length,
    warnings: [],
  };
}

// ==============================================================================
// Pure TypeScript IEEE CRC-32, ZIP Builder & Reader, RFC 1951 Bounded Inflate
// ==============================================================================

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipInputEntry {
  name: string;
  data: Uint8Array | string;
}

function writeUint16LE(view: DataView, offset: number, val: number): void {
  view.setUint16(offset, val & 0xffff, true);
}

function writeUint32LE(view: DataView, offset: number, val: number): void {
  view.setUint32(offset, val >>> 0, true);
}

/**
 * Construit une archive ZIP standard PKZIP (STORE méthode 0 + CRC-32 IEEE + drapeau UTF-8 0x0800)
 * en TypeScript pur (zéro dépendance, 100 % compatible Node.js & Cloudflare Workers workerd).
 */
export function buildZipArchive(entries: readonly ZipInputEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const prepared = entries.map((entry) => {
    const cleanName = entry.name.replace(/^\/+/, "");
    const nameBytes = encoder.encode(cleanName);
    const dataBytes =
      typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const crc = computeCrc32(dataBytes);
    return { nameBytes, dataBytes, crc };
  });

  // Calcul exact de la taille totale
  let localSectionSize = 0;
  let centralSectionSize = 0;
  for (const p of prepared) {
    localSectionSize += 30 + p.nameBytes.length + p.dataBytes.length;
    centralSectionSize += 46 + p.nameBytes.length;
  }
  const totalSize = localSectionSize + centralSectionSize + 22;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];

  let cursor = 0;
  for (const p of prepared) {
    offsets.push(cursor);
    writeUint32LE(view, cursor, 0x04034b50); // Local file header signature
    writeUint16LE(view, cursor + 4, 20); // Version needed 2.0
    writeUint16LE(view, cursor + 6, 0x0800); // General purpose flag: UTF-8 filename
    writeUint16LE(view, cursor + 8, 0); // Compression method 0 (STORE)
    writeUint16LE(view, cursor + 10, 0); // Mod time
    writeUint16LE(view, cursor + 12, 0x5421); // Mod date
    writeUint32LE(view, cursor + 14, p.crc);
    writeUint32LE(view, cursor + 18, p.dataBytes.length);
    writeUint32LE(view, cursor + 22, p.dataBytes.length);
    writeUint16LE(view, cursor + 26, p.nameBytes.length);
    writeUint16LE(view, cursor + 28, 0); // Extra field length
    out.set(p.nameBytes, cursor + 30);
    cursor += 30 + p.nameBytes.length;
    out.set(p.dataBytes, cursor);
    cursor += p.dataBytes.length;
  }

  const centralDirStart = cursor;
  for (let i = 0; i < prepared.length; i += 1) {
    const p = prepared[i]!;
    const localOffset = offsets[i]!;
    writeUint32LE(view, cursor, 0x02014b50); // Central directory signature
    writeUint16LE(view, cursor + 4, 20); // Version made by
    writeUint16LE(view, cursor + 6, 20); // Version needed
    writeUint16LE(view, cursor + 8, 0x0800); // UTF-8
    writeUint16LE(view, cursor + 10, 0); // STORE
    writeUint16LE(view, cursor + 12, 0);
    writeUint16LE(view, cursor + 14, 0x5421);
    writeUint32LE(view, cursor + 16, p.crc);
    writeUint32LE(view, cursor + 20, p.dataBytes.length);
    writeUint32LE(view, cursor + 24, p.dataBytes.length);
    writeUint16LE(view, cursor + 28, p.nameBytes.length);
    writeUint16LE(view, cursor + 30, 0); // Extra len
    writeUint16LE(view, cursor + 32, 0); // Comment len
    writeUint16LE(view, cursor + 34, 0); // Disk start
    writeUint16LE(view, cursor + 36, 0); // Internal attrs
    writeUint32LE(view, cursor + 38, 0); // External attrs
    writeUint32LE(view, cursor + 42, localOffset);
    out.set(p.nameBytes, cursor + 46);
    cursor += 46 + p.nameBytes.length;
  }

  const centralDirSize = cursor - centralDirStart;
  writeUint32LE(view, cursor, 0x06054b50); // EOCD signature
  writeUint16LE(view, cursor + 4, 0); // Disk number
  writeUint16LE(view, cursor + 6, 0); // Start disk
  writeUint16LE(view, cursor + 8, prepared.length);
  writeUint16LE(view, cursor + 10, prepared.length);
  writeUint32LE(view, cursor + 12, centralDirSize);
  writeUint32LE(view, cursor + 16, centralDirStart);
  writeUint16LE(view, cursor + 20, 0); // Comment len

  return out;
}

// ==============================================================================
// Pure TypeScript RFC 1951 Bounded Raw Inflate (Anti zip-bomb strict — MIG-028)
// ==============================================================================

interface HuffmanTree {
  counts: Int32Array;
  symbols: Int32Array;
  maxBits: number;
}

function buildHuffmanTree(lengths: number[]): HuffmanTree {
  const maxBits = Math.max(1, ...lengths);
  const counts = new Int32Array(maxBits + 1);
  for (const len of lengths) {
    if (len > 0) counts[len] = (counts[len] ?? 0) + 1;
  }
  const offsets = new Int32Array(maxBits + 1);
  let total = 0;
  for (let b = 1; b <= maxBits; b += 1) {
    offsets[b] = total;
    total += counts[b] ?? 0;
  }
  const symbols = new Int32Array(total);
  for (let sym = 0; sym < lengths.length; sym += 1) {
    const len = lengths[sym] ?? 0;
    if (len > 0) {
      const idx = offsets[len]!;
      symbols[idx] = sym;
      offsets[len] = idx + 1;
    }
  }
  return { counts, symbols, maxBits };
}

const FIXED_LIT_LENGTHS: number[] = [];
for (let i = 0; i <= 143; i += 1) FIXED_LIT_LENGTHS.push(8);
for (let i = 144; i <= 255; i += 1) FIXED_LIT_LENGTHS.push(9);
for (let i = 256; i <= 279; i += 1) FIXED_LIT_LENGTHS.push(7);
for (let i = 280; i <= 287; i += 1) FIXED_LIT_LENGTHS.push(8);
const FIXED_LIT_TREE = buildHuffmanTree(FIXED_LIT_LENGTHS);
const FIXED_DIST_TREE = buildHuffmanTree(new Array<number>(32).fill(5));

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function inflateRawBounded(input: Uint8Array, maxOutputBytes: number): Uint8Array {
  let bytePos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  function readBits(n: number): number {
    while (bitCount < n) {
      if (bytePos >= input.length) {
        throw new PortabilityFormatError(
          "INVALID_FILE_FORMAT",
          400,
          "Flux compressé DEFLATE tronqué dans l'archive XLSX.",
        );
      }
      bitBuf |= (input[bytePos++] ?? 0) << bitCount;
      bitCount += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  }

  function decodeSymbol(tree: HuffmanTree): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= tree.maxBits; len += 1) {
      code |= readBits(1);
      const count = tree.counts[len] ?? 0;
      if (code - count < first) {
        return tree.symbols[index + (code - first)] ?? 0;
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Code Huffman invalide dans l'archive XLSX.",
    );
  }

  const out: number[] = [];
  let isFinal = 0;

  while (!isFinal) {
    isFinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      // Stored block
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > input.length) {
        throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Bloc DEFLATE stocké tronqué.");
      }
      const len = (input[bytePos] ?? 0) | ((input[bytePos + 1] ?? 0) << 8);
      const nlen = (input[bytePos + 2] ?? 0) | ((input[bytePos + 3] ?? 0) << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen) {
        throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "En-tête DEFLATE corrompu.");
      }
      if (out.length + len > maxOutputBytes) {
        throw new PortabilityFormatError(
          "FILE_TOO_LARGE",
          413,
          "Plafond de décompression sécurisée dépassé (protection anti zip-bomb, MIG-028).",
        );
      }
      if (bytePos + len > input.length) {
        throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Bloc DEFLATE incomplet.");
      }
      for (let i = 0; i < len; i += 1) {
        out.push(input[bytePos++]!);
      }
    } else if (btype === 1 || btype === 2) {
      let litTree = FIXED_LIT_TREE;
      let distTree = FIXED_DIST_TREE;

      if (btype === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLengths = new Array<number>(19).fill(0);
        for (let i = 0; i < hclen; i += 1) {
          clLengths[CL_ORDER[i]!] = readBits(3);
        }
        const clTree = buildHuffmanTree(clLengths);
        const allLengths: number[] = [];
        const targetCount = hlit + hdist;
        while (allLengths.length < targetCount) {
          const sym = decodeSymbol(clTree);
          if (sym < 16) {
            allLengths.push(sym);
          } else if (sym === 16) {
            const repeat = readBits(2) + 3;
            const prev = allLengths[allLengths.length - 1] ?? 0;
            for (let r = 0; r < repeat; r += 1) allLengths.push(prev);
          } else if (sym === 17) {
            const repeat = readBits(3) + 3;
            for (let r = 0; r < repeat; r += 1) allLengths.push(0);
          } else if (sym === 18) {
            const repeat = readBits(7) + 11;
            for (let r = 0; r < repeat; r += 1) allLengths.push(0);
          }
        }
        litTree = buildHuffmanTree(allLengths.slice(0, hlit));
        distTree = buildHuffmanTree(allLengths.slice(hlit, targetCount));
      }

      for (;;) {
        const sym = decodeSymbol(litTree);
        if (sym < 256) {
          if (out.length + 1 > maxOutputBytes) {
            throw new PortabilityFormatError(
              "FILE_TOO_LARGE",
              413,
              "Plafond de décompression sécurisée dépassé (protection anti zip-bomb, MIG-028).",
            );
          }
          out.push(sym);
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx < 0 || lenIdx >= LEN_BASE.length) {
            throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Symbole DEFLATE invalide.");
          }
          const length = LEN_BASE[lenIdx]! + readBits(LEN_EXTRA[lenIdx]!);
          const distSym = decodeSymbol(distTree);
          if (distSym < 0 || distSym >= DIST_BASE.length) {
            throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Distance DEFLATE invalide.");
          }
          const distance = DIST_BASE[distSym]! + readBits(DIST_EXTRA[distSym]!);
          if (distance > out.length) {
            throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Référence arrière DEFLATE invalide.");
          }
          if (out.length + length > maxOutputBytes) {
            throw new PortabilityFormatError(
              "FILE_TOO_LARGE",
              413,
              "Plafond de décompression sécurisée dépassé (protection anti zip-bomb, MIG-028).",
            );
          }
          for (let i = 0; i < length; i += 1) {
            out.push(out[out.length - distance]!);
          }
        }
      }
    } else {
      throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Type de bloc DEFLATE réservé.");
    }
  }

  return new Uint8Array(out);
}

export interface ZipCentralEntry {
  name: string;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/**
 * Inspecte le répertoire central d'une archive ZIP sans décompresser les données (anti zip-bomb).
 */
export function inspectZipCentralDirectory(bytes: Uint8Array): ZipCentralEntry[] {
  if (bytes.byteLength < 22) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Archive ZIP/XLSX trop courte.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Recherche EOCD depuis la fin (max 65557 octets)
  const searchStart = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let pos = bytes.byteLength - 22; pos >= searchStart; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Fin de répertoire central ZIP introuvable.",
    );
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries > PORTABILITY_LIMITS_V42.maxXlsxEntryCount) {
    throw new PortabilityFormatError(
      "FILE_TOO_LARGE",
      413,
      `Archive rejetée : trop d'entrées (${totalEntries} > ${PORTABILITY_LIMITS_V42.maxXlsxEntryCount}, protection MIG-028).`,
    );
  }

  if (centralDirOffset + centralDirSize > bytes.byteLength) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Répertoire central ZIP hors limites.",
    );
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries: ZipCentralEntry[] = [];
  let cursor = centralDirOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new PortabilityFormatError(
        "INVALID_FILE_FORMAT",
        400,
        "Entrée corrompue dans le répertoire central ZIP.",
      );
    }
    const compressionMethod = view.getUint16(cursor + 10, true);
    const crc32 = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.byteLength) {
      throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Nom d'entrée ZIP tronqué.");
    }
    const name = decoder.decode(bytes.subarray(nameStart, nameEnd));
    entries.push({
      name,
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

export function extractZipEntryBytes(
  archiveBytes: Uint8Array,
  entry: ZipCentralEntry,
  maxBytes: number,
): Uint8Array {
  const view = new DataView(
    archiveBytes.buffer,
    archiveBytes.byteOffset,
    archiveBytes.byteLength,
  );
  const off = entry.localHeaderOffset;
  if (off + 30 > archiveBytes.byteLength || view.getUint32(off, true) !== 0x04034b50) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "En-tête local ZIP invalide.");
  }
  const localNameLen = view.getUint16(off + 26, true);
  const localExtraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > archiveBytes.byteLength) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Données d'entrée ZIP hors limites.");
  }
  const compressedSlice = archiveBytes.subarray(dataStart, dataEnd);

  let raw: Uint8Array;
  if (entry.compressionMethod === 0) {
    if (compressedSlice.byteLength > maxBytes) {
      throw new PortabilityFormatError(
        "FILE_TOO_LARGE",
        413,
        "Plafond de taille décompressée dépassé (MIG-028).",
      );
    }
    raw = compressedSlice;
  } else if (entry.compressionMethod === 8) {
    raw = inflateRawBounded(compressedSlice, maxBytes);
  } else {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      `Méthode de compression ZIP non prise en charge (${entry.compressionMethod}).`,
    );
  }

  const actualCrc = computeCrc32(raw);
  if (entry.crc32 !== 0 && actualCrc !== entry.crc32) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      `Intégrité CRC-32 invalide pour l'entrée ${entry.name}.`,
    );
  }
  return raw;
}

/**
 * Extrait toutes les entrées d'une archive ZIP (utilisé pour tests et vérification d'export).
 */
export function extractZipArchive(archiveBytes: Uint8Array): Map<string, Uint8Array> {
  const entries = inspectZipCentralDirectory(archiveBytes);
  const out = new Map<string, Uint8Array>();
  let remainingBudget = PORTABILITY_LIMITS_V42.maxXlsxUncompressedBytes;
  for (const entry of entries) {
    const data = extractZipEntryBytes(archiveBytes, entry, remainingBudget);
    remainingBudget -= data.byteLength;
    out.set(entry.name, data);
  }
  return out;
}

// ==============================================================================
// Parseur XLSX sécurisé sans dépendance lourde (MIG-004, MIG-028)
// ==============================================================================

const DANGEROUS_XLSX_ENTRY_PATTERNS = [
  /vbaproject\.bin$/i,
  /\.bin$/i,
  /^xl\/activex\//i,
  /^xl\/embeddings\//i,
  /^xl\/macrosheets\//i,
  /\.(zip|gz|tar|rar|7z|xlsm|xlsb|exe|dll|js|vbs|ps1|bat|cmd|sh)$/i,
];

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num: string) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, "&");
}

function columnLettersToIndex(ref: string): number {
  const match = /^([A-Z]+)/i.exec(ref);
  if (!match) return 0;
  const letters = match[1]!.toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function assertSafeXml(xml: string, entryName: string): void {
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      `Déclaration XML dangereuse (XXE/DOCTYPE) interdite dans ${entryName}.`,
    );
  }
}

/**
 * Parseur XLSX strict conforme DEC-082 / DEC-089 / MIG-004 / MIG-028 :
 * - Rejette macros (`vbaProject.bin`, `macroEnabled`), archives imbriquées, traversée de chemin
 * - Rejette zip-bombs par ratio de compression et plafond cumulé de décompression (32 Mo)
 * - Rejette XXE (`<!DOCTYPE`, `<!ENTITY`) et formules Excel (`<f>...</f>`)
 * - Plafond strict 10 Mo / 20 000 lignes
 */
export function parseXlsxBuffer(bytes: Uint8Array): ParsedTabularData {
  if (bytes.byteLength > PORTABILITY_LIMITS_V42.maxFileSizeBytes) {
    throw new PortabilityFormatError(
      "FILE_TOO_LARGE",
      413,
      "Taille maximale de 10 Mo dépassée (DEC-089).",
    );
  }

  const entries = inspectZipCentralDirectory(bytes);
  let totalDeclaredUncompressed = 0;

  for (const entry of entries) {
    const normalized = entry.name.replace(/\\/g, "/");
    if (normalized.startsWith("/") || normalized.includes("..")) {
      throw new PortabilityFormatError(
        "INVALID_FILE_FORMAT",
        400,
        "Chemin d'entrée interdit dans l'archive XLSX.",
      );
    }
    for (const pattern of DANGEROUS_XLSX_ENTRY_PATTERNS) {
      if (pattern.test(normalized)) {
        throw new PortabilityFormatError(
          "INVALID_FILE_FORMAT",
          400,
          `Contenu interdit détecté dans le classeur XLSX (${normalized}) : macros, objets embarqués et archives imbriquées sont refusés (MIG-004).`,
        );
      }
    }

    totalDeclaredUncompressed += entry.uncompressedSize;
    if (totalDeclaredUncompressed > PORTABILITY_LIMITS_V42.maxXlsxUncompressedBytes) {
      throw new PortabilityFormatError(
        "FILE_TOO_LARGE",
        413,
        "Archive XLSX rejetée : volume décompressé excessif (protection anti zip-bomb, MIG-028).",
      );
    }

    if (entry.uncompressedSize > 100 * 1024) {
      const ratio = entry.uncompressedSize / Math.max(1, entry.compressedSize);
      if (ratio > PORTABILITY_LIMITS_V42.maxXlsxCompressionRatio) {
        throw new PortabilityFormatError(
          "FILE_TOO_LARGE",
          413,
          `Archive XLSX rejetée : ratio de compression suspect (${Math.round(ratio)}:1, protection anti zip-bomb MIG-028).`,
        );
      }
    }
  }

  const entryMap = new Map(entries.map((e) => [e.name.replace(/\\/g, "/"), e]));
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let remainingBudget = PORTABILITY_LIMITS_V42.maxXlsxUncompressedBytes;

  function readXmlEntry(name: string): string | null {
    const entry = entryMap.get(name);
    if (!entry) return null;
    const raw = extractZipEntryBytes(bytes, entry, remainingBudget);
    remainingBudget -= raw.byteLength;
    const xml = decoder.decode(raw);
    assertSafeXml(xml, name);
    return xml;
  }

  // Vérifie [Content_Types].xml pour bloquer les classeurs macroEnabled maquillés en .xlsx
  const contentTypes = readXmlEntry("[Content_Types].xml");
  if (!contentTypes) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Fichier XLSX invalide : [Content_Types].xml absent.",
    );
  }
  if (/macroEnabled|vbaProject|ms-excel\.sheet\.macro/i.test(contentTypes)) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Classeur contenant des macros refusé (MIG-004).",
    );
  }

  // Chaînes partagées optionnelles
  const sharedStrings: string[] = [];
  const sharedStringsXml = readXmlEntry("xl/sharedStrings.xml");
  if (sharedStringsXml) {
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let siMatch: RegExpExecArray | null;
    while ((siMatch = siRegex.exec(sharedStringsXml)) !== null) {
      const inner = siMatch[1] ?? "";
      const textParts: string[] = [];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRegex.exec(inner)) !== null) {
        textParts.push(decodeXmlEntities(tMatch[1] ?? ""));
      }
      sharedStrings.push(textParts.join(""));
    }
  }

  // Trouve la première feuille de calcul
  const sheetPath =
    entryMap.has("xl/worksheets/sheet1.xml")
      ? "xl/worksheets/sheet1.xml"
      : Array.from(entryMap.keys())
          .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
          .sort()[0];

  if (!sheetPath) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Aucune feuille de calcul détectée dans le fichier XLSX.",
    );
  }

  const sheetXml = readXmlEntry(sheetPath);
  if (!sheetXml) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Feuille XLSX illisible.");
  }

  // Rejette toute formule Excel active `<f>...</f>` (MIG-004 — aucune exécution ni injection)
  if (/<f(?:\s[^>]*)?>[\s\S]*?<\/f>|<f\s[^>]*\/>/i.test(sheetXml)) {
    throw new PortabilityFormatError(
      "INVALID_FILE_FORMAT",
      400,
      "Le classeur XLSX contient des formules Excel interdites : exportez les valeurs brutes uniquement (MIG-004).",
    );
  }

  const rawRows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowContent = rowMatch[1] ?? "";
    const cells: string[] = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch: RegExpExecArray | null;
    let fallbackCol = 0;

    while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
      const attrs = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";
      const refMatch = /\br="([^"]+)"/.exec(attrs);
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1]!) : fallbackCol;
      fallbackCol = colIdx + 1;

      const cellType = typeMatch?.[1] ?? "n";
      let value = "";

      if (cellType === "inlineStr") {
        const tMatches = Array.from(body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g));
        value = tMatches.map((m) => decodeXmlEntities(m[1] ?? "")).join("");
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const rawVal = vMatch ? decodeXmlEntities(vMatch[1] ?? "") : "";
        if (cellType === "s") {
          const idx = Number(rawVal);
          value = Number.isInteger(idx) && idx >= 0 ? (sharedStrings[idx] ?? "") : "";
        } else if (cellType === "b") {
          value = rawVal === "1" ? "true" : "false";
        } else {
          value = rawVal;
        }
      }

      while (cells.length <= colIdx) cells.push("");
      cells[colIdx] = value.trim();
    }

    if (cells.some((c) => c.length > 0)) {
      rawRows.push(cells);
      if (rawRows.length - 1 > PORTABILITY_LIMITS_V42.maxRows) {
        throw new PortabilityFormatError(
          "FILE_TOO_LARGE",
          413,
          `Plafond maximal de ${PORTABILITY_LIMITS_V42.maxRows} lignes dépassé (DEC-089).`,
        );
      }
    }
  }

  if (rawRows.length === 0) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "Feuille XLSX vide.");
  }

  const headers = rawRows[0]!.map((h) => h.trim()).filter((h) => h.length > 0);
  if (headers.length === 0) {
    throw new PortabilityFormatError("INVALID_FILE_FORMAT", 400, "En-têtes XLSX vides.");
  }

  const dataRows = rawRows.slice(1);
  const rows: Array<{ rowNumber: number; values: Record<string, string> }> = [];
  for (let i = 0; i < dataRows.length; i += 1) {
    const record = dataRows[i]!;
    const values: Record<string, string> = {};
    for (let col = 0; col < headers.length; col += 1) {
      values[headers[col]!] = (record[col] ?? "").trim();
    }
    rows.push({ rowNumber: i + 1, values });
  }

  return {
    format: "xlsx",
    headers,
    rows,
    totalRows: rows.length,
    warnings: [],
  };
}

export function parseImportSourceBuffer(
  filename: string,
  bytes: Uint8Array,
  mimeType?: string | null,
): ParsedTabularData {
  const format = detectFileFormatFromNameAndBytes(filename, bytes, mimeType);
  if (format === "xlsx") {
    return parseXlsxBuffer(bytes);
  }
  return parseCsvContent(bytes);
}

// ==============================================================================
// Normalisation téléphones (+225), dates/fuseaux (MIG-014), notes sensibles (MIG-017)
// et consentement marketing (MIG-016)
// ==============================================================================

export interface PhoneNormalizationResult {
  ok: boolean;
  phoneE164: string | null;
  errorCode?: "PHONE_FLOAT_CORRUPTED" | "INVALID_PHONE_FORMAT";
  reason?: string;
}

/**
 * Préserve les téléphones internationaux en texte strict (ex. +2250701020304 — MIG-003).
 * Accepte une apostrophe de neutralisation tableur en tête (`'+225...`) pour réimport de nos propres exports (MIG-021).
 * Rejette toute corruption flottante Excel (`2.2507E+11`, `2250701020304.0`).
 */
export function normalizeImportPhone(rawValue?: string | null): PhoneNormalizationResult {
  if (!rawValue) return { ok: true, phoneE164: null };
  let trimmed = rawValue.trim();
  if (!trimmed) return { ok: true, phoneE164: null };

  // Retire une éventuelle apostrophe de neutralisation CSV/Excel devant un +
  if (trimmed.startsWith("'+")) {
    trimmed = trimmed.slice(1);
  }

  // Détection float / notation scientifique Excel
  if (/[eE][+-]?\d+/.test(trimmed) || /\.\d+$/.test(trimmed)) {
    return {
      ok: false,
      phoneE164: null,
      errorCode: "PHONE_FLOAT_CORRUPTED",
      reason: "Numéro de téléphone altéré en nombre flottant/scientifique Excel : formatez la colonne en texte.",
    };
  }

  const cleaned = trimmed.replace(/[\s().-]+/g, "");
  if (!/^\+[1-9][0-9]{6,15}$/.test(cleaned)) {
    return {
      ok: false,
      phoneE164: null,
      errorCode: "INVALID_PHONE_FORMAT",
      reason: "Format E.164 requis avec indicatif pays (ex. +2250701020304).",
    };
  }

  return { ok: true, phoneE164: cleaned };
}

export interface DateParseResult {
  ok: boolean;
  utcDate?: Date;
  errorCode?:
    | "INVALID_DATE_FORMAT"
    | "EXCEL_SERIAL_DATE"
    | "AMBIGUOUS_DATE_FORMAT"
    | "TIMEZONE_MISMATCH";
  reason?: string;
}

function getTimeZoneOffsetMinutesAt(utcDate: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = dtf.formatToParts(utcDate);
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = Number(part.value);
  }
  const h = map.hour === 24 ? 0 : (map.hour ?? 0);
  const localAsUtc = Date.UTC(
    map.year ?? 1970,
    (map.month ?? 1) - 1,
    map.day ?? 1,
    h,
    map.minute ?? 0,
    map.second ?? 0,
  );
  return Math.round((localAsUtc - utcDate.getTime()) / 60_000);
}

/**
 * Parse une date/heure d'import en détectant :
 * - Dates sérielles numériques Excel (ex. 46250.833) -> EXCEL_SERIAL_DATE
 * - Dates ambiguës JJ/MM vs MM/JJ -> AMBIGUOUS_DATE_FORMAT
 * - Décalage explicite incohérent avec le fuseau source choisi ou le fuseau restaurant -> TIMEZONE_MISMATCH (MIG-014)
 */
export function parseImportDateTime(
  rawValue: string,
  sourceTimezone: string,
  restaurantTimezone: string,
): DateParseResult {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: false, errorCode: "INVALID_DATE_FORMAT", reason: "Date/heure manquante." };
  }
  if (!isValidIanaTimeZone(sourceTimezone)) {
    return {
      ok: false,
      errorCode: "TIMEZONE_MISMATCH",
      reason: `Fuseau horaire source IANA invalide : ${sourceTimezone}.`,
    };
  }

  // Détection date sérielle Excel (ex. 45900 ou 45900.75)
  if (/^\d{5}(?:\.\d+)?$/.test(trimmed)) {
    return {
      ok: false,
      errorCode: "EXCEL_SERIAL_DATE",
      reason:
        "Date sérielle numérique Excel détectée : convertissez la colonne au format ISO 8601 (YYYY-MM-DD HH:MM).",
    };
  }

  // Détection dates slash ambiguës (ex. 03/04/2026)
  if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(trimmed)) {
    return {
      ok: false,
      errorCode: "AMBIGUOUS_DATE_FORMAT",
      reason:
        "Format de date ambigu JJ/MM vs MM/JJ : utilisez le format ISO non ambigu YYYY-MM-DD HH:MM.",
    };
  }

  // 1. ISO 8601 avec décalage explicite (`Z` ou `±HH:MM`)
  const isoWithTz =
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/i.exec(
      trimmed,
    );
  if (isoWithTz) {
    const parsed = new Date(trimmed.replace(" ", "T"));
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, errorCode: "INVALID_DATE_FORMAT", reason: "Timestamp ISO invalide." };
    }
    const tzToken = isoWithTz[4]!.toUpperCase();
    let explicitOffsetMin = 0;
    if (tzToken !== "Z") {
      const sign = tzToken.startsWith("-") ? -1 : 1;
      const [hh, mm] = tzToken.slice(1).split(":").map(Number);
      explicitOffsetMin = sign * ((hh ?? 0) * 60 + (mm ?? 0));
    }
    const expectedSourceOffsetMin = getTimeZoneOffsetMinutesAt(parsed, sourceTimezone);
    if (explicitOffsetMin !== expectedSourceOffsetMin) {
      return {
        ok: false,
        errorCode: "TIMEZONE_MISMATCH",
        reason: `Le décalage horaire (${tzToken}) ne correspond pas au fuseau source déclaré (${sourceTimezone}) — aucune modification implicite (MIG-014).`,
      };
    }
    return { ok: true, utcDate: parsed };
  }

  // 2. Date/heure locale naïve (`YYYY-MM-DD HH:MM[:SS]` ou `YYYY-MM-DDTHH:MM[:SS]`)
  const localIso = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (localIso) {
    const localDate = localIso[1]!;
    const localTime = `${localIso[2]!}:${localIso[3] ?? "00"}`;
    try {
      const utcDate = localDateTimeToUtc(localDate, localTime, sourceTimezone);
      // Si sourceTimezone a un décalage différent du restaurant sans offset explicite dans le fichier -> anomalie MIG-014 !
      const srcOffset = getTimeZoneOffsetMinutesAt(utcDate, sourceTimezone);
      const restOffset = getTimeZoneOffsetMinutesAt(utcDate, restaurantTimezone);
      if (srcOffset !== restOffset) {
        return {
          ok: false,
          errorCode: "TIMEZONE_MISMATCH",
          reason: `Date locale sans décalage dans un fuseau (${sourceTimezone}) différent du restaurant (${restaurantTimezone}) : confirmez un horodatage ISO avec décalage explicite (MIG-014).`,
        };
      }
      return { ok: true, utcDate };
    } catch {
      return {
        ok: false,
        errorCode: "INVALID_DATE_FORMAT",
        reason: "Date ou heure calendaire invalide.",
      };
    }
  }

  return {
    ok: false,
    errorCode: "INVALID_DATE_FORMAT",
    reason: "Format de date non reconnu : utilisez YYYY-MM-DD HH:MM ou ISO 8601.",
  };
}

/**
 * Détecte les notes à caractère sensible (santé/médical, religion, CNI/passeport, carte bancaire,
 * mot de passe/secret — MIG-017) afin de les exclure par défaut.
 */
const SENSITIVE_NOTE_PATTERNS: readonly RegExp[] = [
  /\b(vih|hiv|diab[eè]te|cancer|maladie|m[eé]dical|handicap|grossesse|traitement)\b/i,
  /\b(religion|musulman|chr[eé]tien|juif|catholique|ethnie|politique|syndicat)\b/i,
  /\b(cni|passeport|passport|carte\s*bancaire|visa|mastercard|iban|cvv|rib|pin)\b/i,
  /\b(mot\s*de\s*passe|password|secret|token|totp)\b/i,
  /\b(?:\d[ -]?){13,19}\b/, // PAN potentiel
];

export function isSensitiveNote(note: string | null | undefined): boolean {
  if (!note || !note.trim()) return false;
  return SENSITIVE_NOTE_PATTERNS.some((rx) => rx.test(note));
}

export function sanitizeImportNote(
  rawNote: string | null | undefined,
  includeOrdinaryNotes: boolean,
): { storedNote: string | null; excludedSensitive: boolean; excludedByDefault: boolean } {
  if (!rawNote || !rawNote.trim()) {
    return { storedNote: null, excludedSensitive: false, excludedByDefault: false };
  }
  const trimmed = rawNote.trim();
  if (isSensitiveNote(trimmed)) {
    return { storedNote: null, excludedSensitive: true, excludedByDefault: false };
  }
  if (!includeOrdinaryNotes) {
    return { storedNote: null, excludedSensitive: false, excludedByDefault: true };
  }
  return {
    storedNote: trimmed.slice(0, 500),
    excludedSensitive: false,
    excludedByDefault: false,
  };
}

/**
 * Évalue le consentement marketing à l'import (DEC-087, MIG-016) :
 * Un indicateur marketing sans preuve documentée n'est JAMAIS traité comme opt-in vérifié.
 */
export function evaluateMarketingConsentImport(
  rawOptIn?: string | null,
  rawProof?: string | null,
): {
  marketingOptInVerified: boolean;
  consentMetadata: Record<string, unknown>;
  warning?: string;
} {
  const normalized = (rawOptIn ?? "").trim().toLowerCase();
  const claimedOptIn = ["true", "1", "oui", "yes", "opt_in", "opt-in"].includes(normalized);
  const proof = (rawProof ?? "").trim();

  if (!claimedOptIn) {
    return {
      marketingOptInVerified: false,
      consentMetadata: { marketingOptInVerified: false },
    };
  }

  if (proof.length < 6) {
    return {
      marketingOptInVerified: false,
      consentMetadata: {
        marketingOptInVerified: false,
        unverifiedImportClaim: true,
        reason: "PROOF_MISSING",
      },
      warning: "CONSENT_PROOF_MISSING",
    };
  }

  return {
    marketingOptInVerified: true,
    consentMetadata: {
      marketingOptInVerified: true,
      consentProofRef: proof.slice(0, 160),
      source: "import_with_proof",
    },
  };
}

/**
 * Mappe un statut externe vers les statuts officiels V4.2.
 */
const HISTORICAL_STATE_ALIASES: Readonly<Record<string, ReservationState>> = {
  completed: "completed",
  terminee: "completed",
  "terminée": "completed",
  finished: "completed",
  honoree: "completed",
  "honorée": "completed",
  canceled: "canceled",
  cancelled: "canceled",
  annulee: "canceled",
  "annulée": "canceled",
  no_show: "no_show",
  "no-show": "no_show",
  noshow: "no_show",
  absent: "no_show",
  expired: "expired",
  expiree: "expired",
  "expirée": "expired",
  rejected: "rejected",
  refusee: "rejected",
  "refusée": "rejected",
};

export function mapHistoricalReservationState(rawState: string): ReservationState | null {
  const key = rawState.trim().toLowerCase().replace(/\s+/g, "_");
  return HISTORICAL_STATE_ALIASES[key] ?? null;
}

export function mapFutureReservationState(
  rawState?: string | null,
): { state: "confirmed" | "to_review"; reason?: string } {
  const key = (rawState ?? "").trim().toLowerCase();
  if (!key || key === "confirmed" || key === "confirmee" || key === "confirmée") {
    return { state: "confirmed" };
  }
  if (key === "pending" || key === "en_attente" || key === "en attente") {
    return {
      state: "to_review",
      reason: "Statut externe pending : examen manuel requis avant confirmation (17_Portabilite §7).",
    };
  }
  return {
    state: "to_review",
    reason: `Statut externe inconnu (« ${rawState} ») : aucune conversion silencieuse en confirmée.`,
  };
}

export function parseAllowedDurationMinutes(raw?: string | null): AllowedDurationMinutes {
  if (!raw || !raw.trim()) return AVAILABILITY_POLICY_V42.defaultDurationMinutes;
  const n = Number(raw.trim());
  if (
    AVAILABILITY_POLICY_V42.allowedDurationsMinutes.includes(
      n as AllowedDurationMinutes,
    )
  ) {
    return n as AllowedDurationMinutes;
  }
  return AVAILABILITY_POLICY_V42.defaultDurationMinutes;
}

export function parseBooleanFlag(raw?: string | null, defaultValue = true): boolean {
  if (!raw || !raw.trim()) return defaultValue;
  const v = raw.trim().toLowerCase();
  if (["false", "0", "non", "no", "inactif", "inactive"].includes(v)) return false;
  if (["true", "1", "oui", "yes", "actif", "active"].includes(v)) return true;
  return defaultValue;
}

export const IMPORT_TABLE_SHAPES = ["square", "rectangle", "round"] as const;
export type ImportTableShape = (typeof IMPORT_TABLE_SHAPES)[number];

/**
 * Normalise une forme de table 2D (`square`, `rectangle`, `round`) en acceptant les libellés FR usuels.
 */
export function normalizeImportTableShape(raw?: string | null): ImportTableShape | null {
  if (!raw || !raw.trim()) return null;
  const v = raw.trim().toLowerCase();
  if (v === "square" || v === "carre" || v === "carré") return "square";
  if (v === "rectangle" || v === "rect") return "rectangle";
  if (v === "round" || v === "rond" || v === "ronde" || v === "circle") return "round";
  return null;
}

export const IMPORT_FLOOR_ELEMENT_KINDS = [
  "wall",
  "partition",
  "door",
  "window",
  "counter",
  "bench",
  "plant",
  "lighting",
] as const;
export type ImportFloorElementKind = (typeof IMPORT_FLOOR_ELEMENT_KINDS)[number];

/**
 * Valide le type d'élément architectural/décoratif du plan de salle 2D (migration 0013).
 */
export function normalizeImportFloorElementKind(
  raw?: string | null,
): ImportFloorElementKind | null {
  if (!raw || !raw.trim()) return null;
  const v = raw.trim().toLowerCase();
  return (IMPORT_FLOOR_ELEMENT_KINDS as readonly string[]).includes(v)
    ? (v as ImportFloorElementKind)
    : null;
}

/**
 * Parse un nombre éventuellement neutralisé par une apostrophe CSV en tête (ex. `'-45`).
 * Retourne `null` si vide, ou `Number.NaN` si la valeur n'est pas un nombre fini valide.
 */
export function parseNeutralizedNumber(raw?: string | null): number | null {
  if (raw === null || raw === undefined) return null;
  let trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("'")) {
    trimmed = trimmed.slice(1).trim();
  }
  if (!trimmed) return Number.NaN;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : Number.NaN;
}

/**
 * Parse strictement un booléen CSV/XLSX sans conversion silencieuse d'une valeur invalide.
 */
export function parseStrictBooleanFlag(
  raw?: string | null,
  defaultValue = false,
): { ok: true; value: boolean } | { ok: false } {
  if (!raw || !raw.trim()) return { ok: true, value: defaultValue };
  const v = raw.trim().toLowerCase();
  if (["false", "0", "non", "no", "inactif", "inactive"].includes(v)) {
    return { ok: true, value: false };
  }
  if (["true", "1", "oui", "yes", "actif", "active"].includes(v)) {
    return { ok: true, value: true };
  }
  return { ok: false };
}

export function normalizeScheduleTimeStrict(raw: string): string | null {
  try {
    return normalizeLocalTime(raw);
  } catch {
    return null;
  }
}

// ==============================================================================
// Pure TypeScript SHA-256 (pour empreintes déterministes sans dépendance Node)
// ==============================================================================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexBytes(input: Uint8Array): string {
  const bitLen = BigInt(input.byteLength) * 8n;
  const padLen = ((56 - ((input.byteLength + 1) % 64)) + 64) % 64;
  const totalLen = input.byteLength + 1 + padLen + 8;
  const buf = new Uint8Array(totalLen);
  buf.set(input, 0);
  buf[input.byteLength] = 0x80;
  const view = new DataView(buf.buffer);
  view.setBigUint64(totalLen - 8, bitLen, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

export function sha256HexString(text: string): string {
  return sha256HexBytes(new TextEncoder().encode(text));
}

/**
 * Calcule une empreinte indicative de détection de doublons (17_Portabilite §5) :
 * `restaurant + entityKind + contact normalisé (téléphone/email) + horaire + taille groupe`.
 * Ne fusionne jamais deux clients sur le seul nom (MIG-006).
 */
export function computeImportRowFingerprint(params: {
  restaurantId: string;
  entityKind: ImportEntityKind;
  externalId?: string | null;
  phoneE164?: string | null;
  emailNormalized?: string | null;
  startsAtIso?: string | null;
  partySize?: number | null;
  labelKey?: string | null;
}): string {
  const email = normalizeCustomerEmail(params.emailNormalized);
  const parts = [
    params.restaurantId,
    params.entityKind,
    params.externalId?.trim().toLowerCase() ?? "",
    params.phoneE164 ?? "",
    email ?? "",
    params.startsAtIso ?? "",
    params.partySize ? String(params.partySize) : "",
    params.labelKey ? normalizeEntityName(params.labelKey) : "",
  ];
  return sha256HexString(parts.join("|"));
}

// ==============================================================================
// Générateur d'archive ZIP de portabilité complète (DEC-088, MIG-020, MIG-021)
// ==============================================================================

export interface PortabilityExportDataset {
  exportedAtUtc: string;
  restaurant: {
    id: string;
    organizationId: string;
    name: string;
    slug: string;
    timezone: string;
    status: string;
    currentPlanCode: string;
    confirmationMode: string;
    pendingTtlMinutes: number;
    selfCancelCutoffHours: number;
    createdAt: string;
  };
  customers: Array<{
    id: string;
    name: string;
    phoneE164: string | null;
    emailNormalized: string | null;
    notesRedacted: string | null;
    consentMetadata: Record<string, unknown>;
    sourceImportJobId: string | null;
    createdAt: string;
  }>;
  reservations: Array<{
    id: string;
    publicReference: string;
    customerId: string;
    partySize: number;
    serviceId: string | null;
    serviceName: string;
    serviceStart: string;
    serviceEnd: string;
    durationMinutes: number;
    state: string;
    confirmationMode: string;
    source: string;
    notesRedacted: string | null;
    canceledAt: string | null;
    cancelReason: string | null;
    sourceImportJobId: string | null;
    createdAt: string;
  }>;
  zones: Array<{
    id: string;
    name: string;
    isActive: boolean;
    sortOrder: number;
    planWidth?: number;
    planHeight?: number;
    layoutVersion?: number;
    createdAt: string;
  }>;
  tables: Array<{
    id: string;
    zoneId: string;
    zoneName?: string;
    label: string;
    minCapacity: number;
    maxCapacity: number;
    isActive: boolean;
    shape?: string;
    posX?: number | null;
    posY?: number | null;
    width?: number | null;
    height?: number | null;
    rotation?: number | null;
    isLocked?: boolean;
    createdAt: string;
  }>;
  zoneFloorElements?: Array<{
    id: string;
    zoneId: string;
    zoneName?: string;
    kind: string;
    label: string;
    posX: number;
    posY: number;
    width: number;
    height: number;
    rotation: number;
    isLocked: boolean;
    zIndex: number;
    createdAt: string;
  }>;
  allocations: Array<{
    id: string;
    reservationId: string;
    tableId: string;
    startsAt: string;
    endsAt: string;
    active: boolean;
  }>;
  services: Array<{
    id: string;
    weekday: number;
    serviceName: string;
    localStart: string;
    localEnd: string;
    durationMinutes: number;
    slotStepMinutes: number;
    isActive: boolean;
  }>;
  billingDocuments: Array<{
    id: string;
    orderId: string;
    documentReference: string;
    documentType: string;
    amountMinor: number;
    currency: string;
    fneReference: string | null;
    status: string;
    issuedAt: string | null;
    createdAt: string;
  }>;
}

export interface PortabilityExportManifest {
  formatVersion: string;
  exportedAtUtc: string;
  restaurantId: string;
  restaurantSlug: string;
  timezone: string;
  currency: "XOF";
  excludedSecrets: readonly string[];
  files: Array<{
    filename: string;
    rowCount: number;
    sha256: string;
    byteSize: number;
    columns: readonly string[];
  }>;
}

export function buildPortabilityExportZip(dataset: PortabilityExportDataset): {
  zipBytes: Uint8Array;
  zipSha256: string;
  manifest: PortabilityExportManifest;
} {
  const zoneNameById = new Map(dataset.zones.map((z) => [z.id, z.name]));

  const csvSpecs: Array<{
    filename: string;
    columns: readonly string[];
    rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>;
  }> = [
    {
      filename: "restaurant.csv",
      columns: [
        "id",
        "organization_id",
        "name",
        "slug",
        "timezone",
        "status",
        "current_plan_code",
        "confirmation_mode",
        "pending_ttl_minutes",
        "self_cancel_cutoff_hours",
        "created_at",
      ],
      rows: [
        [
          dataset.restaurant.id,
          dataset.restaurant.organizationId,
          dataset.restaurant.name,
          dataset.restaurant.slug,
          dataset.restaurant.timezone,
          dataset.restaurant.status,
          dataset.restaurant.currentPlanCode,
          dataset.restaurant.confirmationMode,
          dataset.restaurant.pendingTtlMinutes,
          dataset.restaurant.selfCancelCutoffHours,
          dataset.restaurant.createdAt,
        ],
      ],
    },
    {
      filename: "customers.csv",
      columns: [
        "id",
        "name",
        "phone_e164",
        "email_normalized",
        "notes_redacted",
        "marketing_opt_in_verified",
        "source_import_job_id",
        "created_at",
      ],
      rows: dataset.customers.map((c) => [
        c.id,
        c.name,
        c.phoneE164,
        c.emailNormalized,
        c.notesRedacted,
        Boolean(c.consentMetadata.marketingOptInVerified),
        c.sourceImportJobId,
        c.createdAt,
      ]),
    },
    {
      filename: "reservations.csv",
      columns: [
        "id",
        "public_reference",
        "customer_id",
        "party_size",
        "service_id",
        "service_name",
        "service_start",
        "service_end",
        "duration_minutes",
        "state",
        "confirmation_mode",
        "source",
        "notes_redacted",
        "canceled_at",
        "cancel_reason",
        "source_import_job_id",
        "created_at",
      ],
      rows: dataset.reservations.map((r) => [
        r.id,
        r.publicReference,
        r.customerId,
        r.partySize,
        r.serviceId,
        r.serviceName,
        r.serviceStart,
        r.serviceEnd,
        r.durationMinutes,
        r.state,
        r.confirmationMode,
        r.source,
        r.notesRedacted,
        r.canceledAt,
        r.cancelReason,
        r.sourceImportJobId,
        r.createdAt,
      ]),
    },
    {
      filename: "zones.csv",
      columns: [
        "id",
        "name",
        "is_active",
        "sort_order",
        "plan_width",
        "plan_height",
        "layout_version",
        "created_at",
      ],
      rows: dataset.zones.map((z) => [
        z.id,
        z.name,
        z.isActive,
        z.sortOrder,
        z.planWidth ?? 1000,
        z.planHeight ?? 620,
        z.layoutVersion ?? 1,
        z.createdAt,
      ]),
    },
    {
      filename: "tables.csv",
      columns: [
        "id",
        "zone_id",
        "zone_name",
        "label",
        "min_capacity",
        "max_capacity",
        "is_active",
        "shape",
        "pos_x",
        "pos_y",
        "width",
        "height",
        "rotation",
        "is_locked",
        "created_at",
      ],
      rows: dataset.tables.map((t) => [
        t.id,
        t.zoneId,
        t.zoneName ?? zoneNameById.get(t.zoneId) ?? "",
        t.label,
        t.minCapacity,
        t.maxCapacity,
        t.isActive,
        t.shape ?? "rectangle",
        t.posX ?? "",
        t.posY ?? "",
        t.width ?? "",
        t.height ?? "",
        t.rotation ?? "",
        t.isLocked ?? false,
        t.createdAt,
      ]),
    },
    {
      filename: "zone_floor_elements.csv",
      columns: [
        "id",
        "zone_id",
        "zone_name",
        "kind",
        "label",
        "pos_x",
        "pos_y",
        "width",
        "height",
        "rotation",
        "is_locked",
        "z_index",
        "created_at",
      ],
      rows: (dataset.zoneFloorElements ?? []).map((el) => [
        el.id,
        el.zoneId,
        el.zoneName ?? zoneNameById.get(el.zoneId) ?? "",
        el.kind,
        el.label,
        el.posX,
        el.posY,
        el.width,
        el.height,
        el.rotation,
        el.isLocked,
        el.zIndex,
        el.createdAt,
      ]),
    },
    {
      filename: "allocations.csv",
      columns: ["id", "reservation_id", "table_id", "starts_at", "ends_at", "active"],
      rows: dataset.allocations.map((a) => [
        a.id,
        a.reservationId,
        a.tableId,
        a.startsAt,
        a.endsAt,
        a.active,
      ]),
    },
    {
      filename: "services.csv",
      columns: [
        "id",
        "weekday",
        "service_name",
        "local_start",
        "local_end",
        "duration_minutes",
        "slot_step_minutes",
        "is_active",
      ],
      rows: dataset.services.map((s) => [
        s.id,
        s.weekday,
        s.serviceName,
        s.localStart,
        s.localEnd,
        s.durationMinutes,
        s.slotStepMinutes,
        s.isActive,
      ]),
    },
    {
      filename: "billing_documents.csv",
      columns: [
        "id",
        "order_id",
        "document_reference",
        "document_type",
        "amount_minor",
        "currency",
        "fne_reference",
        "status",
        "issued_at",
        "created_at",
      ],
      rows: dataset.billingDocuments.map((b) => [
        b.id,
        b.orderId,
        b.documentReference,
        b.documentType,
        b.amountMinor,
        b.currency,
        b.fneReference,
        b.status,
        b.issuedAt,
        b.createdAt,
      ]),
    },
  ];

  const encoder = new TextEncoder();
  const zipEntries: ZipInputEntry[] = [];
  const manifestFiles: PortabilityExportManifest["files"] = [];

  for (const spec of csvSpecs) {
    const csvText = serializeCsv(spec.columns, spec.rows);
    const bytes = encoder.encode(csvText);
    manifestFiles.push({
      filename: spec.filename,
      rowCount: spec.rows.length,
      sha256: sha256HexBytes(bytes),
      byteSize: bytes.byteLength,
      columns: spec.columns,
    });
    zipEntries.push({ name: spec.filename, data: bytes });
  }

  const manifest: PortabilityExportManifest = {
    formatVersion: PORTABILITY_LIMITS_V42.formatVersion,
    exportedAtUtc: dataset.exportedAtUtc,
    restaurantId: dataset.restaurant.id,
    restaurantSlug: dataset.restaurant.slug,
    timezone: dataset.restaurant.timezone,
    currency: "XOF",
    excludedSecrets: [
      "passwords",
      "sessions",
      "totp_secrets",
      "api_keys",
      "reservation_access_tokens",
      "payment_methods_pan",
      "other_tenants_data",
    ],
    files: manifestFiles,
  };

  const manifestBytes = encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`);
  zipEntries.unshift({ name: "manifest.json", data: manifestBytes });

  const zipBytes = buildZipArchive(zipEntries);
  const zipSha256 = sha256HexBytes(zipBytes);

  return { zipBytes, zipSha256, manifest };
}
