/**
 * Restaurant OS — Redaction automatique et logger JSON structuré (Lot 0)
 * Conformité : 06_Matrice_RBAC_et_securite.md §5 (Politique de secrets)
 * Interdit de journaliser Authorization, cookies, Jeko-Signature complet,
 * tokens privés, TOTP, codes de secours, mots de passe ou secrets.
 */

const SENSITIVE_KEY_PATTERNS = [
  /authorization/i,
  /cookie/i,
  /jeko[-_]?signature/i,
  /password/i,
  /secret/i,
  /token/i,
  /totp/i,
  /backup[-_]?code/i,
  /private[-_]?link/i,
  /api[-_]?key/i,
  /credit[-_]?card/i,
  /\bpan\b/i,
];

const SENSITIVE_VALUE_PATTERNS = [
  /^Bearer\s+.+/i,
  /\bxkeysib-[a-zA-Z0-9-]{10,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export const REDACTED_MARKER = "[REDACTED]";

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function redactString(value: string): string {
  let result = value;
  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    result = result.replace(pattern, REDACTED_MARKER);
  }
  return result;
}

export function redactPayload(input: unknown, depth = 0): unknown {
  if (depth > 8) return "[MAX_DEPTH]";
  if (input === null || input === undefined) return input;
  if (typeof input === "string") return redactString(input);
  if (typeof input !== "object") return input;
  if (Array.isArray(input)) {
    return input.map((item) => redactPayload(item, depth + 1));
  }

  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      output[key] = REDACTED_MARKER;
    } else {
      output[key] = redactPayload(value, depth + 1);
    }
  }
  return output;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  requestId?: string;
  context?: Record<string, unknown>;
}

export function formatLogEntry(
  level: LogLevel,
  message: string,
  options?: { requestId?: string; context?: Record<string, unknown> },
): StructuredLogEntry {
  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    message: redactString(message),
  };
  if (options?.requestId) {
    entry.requestId = options.requestId;
  }
  if (options?.context) {
    entry.context = redactPayload(options.context) as Record<string, unknown>;
  }
  return entry;
}

export function createLogger(sink: (line: string) => void = (line) => process.stdout.write(`${line}\n`)) {
  const write = (
    level: LogLevel,
    message: string,
    options?: { requestId?: string; context?: Record<string, unknown> },
  ) => {
    const entry = formatLogEntry(level, message, options);
    sink(JSON.stringify(entry));
  };

  return {
    debug: (message: string, options?: { requestId?: string; context?: Record<string, unknown> }) =>
      write("debug", message, options),
    info: (message: string, options?: { requestId?: string; context?: Record<string, unknown> }) =>
      write("info", message, options),
    warn: (message: string, options?: { requestId?: string; context?: Record<string, unknown> }) =>
      write("warn", message, options),
    error: (message: string, options?: { requestId?: string; context?: Record<string, unknown> }) =>
      write("error", message, options),
  };
}
