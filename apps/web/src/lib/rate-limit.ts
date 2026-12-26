export interface RateLimitRule {
  readonly bucket: string;
  readonly limit: number;
  readonly windowMs: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly bucket: string;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtSeconds: number;
  readonly retryAfterSeconds: number;
}

interface CounterEntry {
  count: number;
  resetAtMs: number;
}

const MAX_STORE_ENTRIES = 10_000;

const globalRateLimitState = globalThis as unknown as {
  __rosRateLimitCounters?: Map<string, CounterEntry>;
};

function getRateLimitStore(): Map<string, CounterEntry> {
  if (!globalRateLimitState.__rosRateLimitCounters) {
    globalRateLimitState.__rosRateLimitCounters = new Map<string, CounterEntry>();
  }
  return globalRateLimitState.__rosRateLimitCounters;
}

export function resetRateLimitStore(): void {
  globalRateLimitState.__rosRateLimitCounters?.clear();
}

/**
 * Détermine si le rate-limiting applicatif périmétrique est actif.
 * - Activé par défaut en `staging` et `production`.
 * - Désactivé par défaut en `test` / `VITEST` afin de ne pas perturber les tests de charge locaux,
 *   sauf activation explicite via `RATE_LIMIT_ENABLED=true`.
 */
export function isRateLimitingEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const explicit = env.RATE_LIMIT_ENABLED?.trim().toLowerCase();
  if (explicit === "true") return true;
  if (explicit === "false") return false;
  if (env.VITEST === "true") return false;
  const appEnv = env.APP_ENV?.trim().toLowerCase() || "local";
  return appEnv === "staging" || appEnv === "production";
}

/**
 * Résout la règle de rate-limiting applicable selon la route et la méthode HTTP.
 * Retourne `null` pour les routes non soumises au plafond périmétrique (pages statiques, santé, etc.).
 */
export function matchRateLimitRule(pathname: string, method: string): RateLimitRule | null {
  const upper = method.toUpperCase();
  if (upper === "OPTIONS" || upper === "HEAD") return null;

  if (pathname.startsWith("/api/auth/")) {
    if (upper === "POST") {
      return { bucket: "auth_write", limit: 20, windowMs: 60_000 };
    }
    return { bucket: "auth_read", limit: 120, windowMs: 60_000 };
  }

  if (pathname.startsWith("/api/v1/public/")) {
    if (upper === "GET") {
      return { bucket: "public_read", limit: 120, windowMs: 60_000 };
    }
    return { bucket: "public_write", limit: 30, windowMs: 60_000 };
  }

  if (pathname.startsWith("/api/v1/invitations/")) {
    return { bucket: "invitations", limit: 20, windowMs: 60_000 };
  }

  if (pathname.startsWith("/api/v1/providers/") && pathname.endsWith("/webhook")) {
    return { bucket: "webhooks", limit: 120, windowMs: 60_000 };
  }

  if (pathname.startsWith("/api/internal/cron/")) {
    return { bucket: "internal_cron", limit: 30, windowMs: 60_000 };
  }

  return null;
}

function evictExpiredEntries(store: Map<string, CounterEntry>, nowMs: number): void {
  if (store.size < MAX_STORE_ENTRIES) return;
  for (const [key, entry] of store) {
    if (entry.resetAtMs <= nowMs) {
      store.delete(key);
    }
  }
  // Si toujours saturé sous attaque distribuée, purger les plus anciennes clés
  if (store.size >= MAX_STORE_ENTRIES) {
    let removed = 0;
    const toRemove = Math.ceil(MAX_STORE_ENTRIES * 0.25);
    for (const key of store.keys()) {
      store.delete(key);
      removed += 1;
      if (removed >= toRemove) break;
    }
  }
}

export function evaluateRateLimit(params: {
  clientIp: string;
  rule: RateLimitRule;
  nowMs?: number;
  store?: Map<string, CounterEntry>;
}): RateLimitDecision {
  const nowMs = params.nowMs ?? Date.now();
  const store = params.store ?? getRateLimitStore();
  const key = `${params.rule.bucket}:${params.clientIp}`;

  evictExpiredEntries(store, nowMs);

  let entry = store.get(key);
  if (!entry || entry.resetAtMs <= nowMs) {
    entry = { count: 0, resetAtMs: nowMs + params.rule.windowMs };
    store.set(key, entry);
  }

  entry.count += 1;
  const allowed = entry.count <= params.rule.limit;
  const remaining = Math.max(0, params.rule.limit - entry.count);
  const resetAtSeconds = Math.ceil(entry.resetAtMs / 1000);
  const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAtMs - nowMs) / 1000));

  return {
    allowed,
    bucket: params.rule.bucket,
    limit: params.rule.limit,
    remaining,
    resetAtSeconds,
    retryAfterSeconds,
  };
}

export function buildRateLimitHeaders(decision: RateLimitDecision): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(decision.resetAtSeconds),
    ...(decision.allowed ? {} : { "Retry-After": String(decision.retryAfterSeconds) }),
  };
}
