import "server-only";
import { getValidatedServerEnv } from "@/lib/server-env";
import { createPgPool, type Pool } from "@ros/db";

const DEFAULT_LOCAL_APP_DB_URL =
  "postgresql://ros_app:local_app_dev_only@127.0.0.1:5433/restaurant_os_local";
const DEFAULT_HYPERDRIVE_BINDING_NAME = "HYPERDRIVE";
const NODE_SHARED_POOL_MAX = 20;

export interface HyperdriveBindingLike {
  readonly connectionString: string;
}

const globalForPgPools = globalThis as unknown as {
  __rosNodeAppPools?: Map<string, Pool>;
};

function isCloudflareWorkersRuntime(): boolean {
  const g = globalThis as unknown as {
    WebSocketPair?: unknown;
    navigator?: { userAgent?: string };
  };
  return (
    g.navigator?.userAgent === "Cloudflare-Workers" || typeof g.WebSocketPair !== "undefined"
  );
}

function isHyperdriveBindingLike(value: unknown): value is HyperdriveBindingLike {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as { connectionString?: unknown }).connectionString === "string" &&
    (value as { connectionString: string }).connectionString.trim().length > 0
  );
}

async function resolveHyperdriveBinding(
  bindingName: string,
  explicitHyperdrive?: HyperdriveBindingLike | null,
): Promise<HyperdriveBindingLike | null> {
  if (isHyperdriveBindingLike(explicitHyperdrive)) {
    return explicitHyperdrive;
  }

  const globalCandidate = (globalThis as Record<string, unknown>)[bindingName];
  if (isHyperdriveBindingLike(globalCandidate)) {
    return globalCandidate;
  }

  if (isCloudflareWorkersRuntime()) {
    try {
      const modName = "cloudflare:workers";
      const cf = (await import(/* webpackIgnore: true */ modName)) as {
        env?: Record<string, unknown>;
      };
      const workerCandidate = cf?.env?.[bindingName];
      if (isHyperdriveBindingLike(workerCandidate)) {
        return workerCandidate;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function getOrCreateNodeSharedPool(connectionString: string): Pool {
  if (!globalForPgPools.__rosNodeAppPools) {
    globalForPgPools.__rosNodeAppPools = new Map<string, Pool>();
  }
  const existing = globalForPgPools.__rosNodeAppPools.get(connectionString);
  if (existing) return existing;

  const pool = createPgPool(connectionString, NODE_SHARED_POOL_MAX);
  globalForPgPools.__rosNodeAppPools.set(connectionString, pool);
  return pool;
}

export function resolveAppDatabaseUrl(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const appEnv = rawEnv.APP_ENV?.trim().toLowerCase() || "local";
  if (appEnv !== "local" && appEnv !== "test" && rawEnv.VITEST !== "true") {
    return getValidatedServerEnv(rawEnv).DATABASE_URL_APP;
  }

  const configured = rawEnv.DATABASE_URL_APP?.trim();
  if (configured) return configured;

  if (appEnv === "local" || appEnv === "test") {
    return DEFAULT_LOCAL_APP_DB_URL;
  }
  throw new Error("DATABASE_URL_APP est obligatoire hors environnement local/test.");
}

/**
 * Résout l'URL PostgreSQL applicative (rôle `ros_app`, FORCE RLS) en priorisant
 * le binding Cloudflare Hyperdrive lorsqu'il est actif dans le runtime Workers,
 * tout en conservant la validation fail-closed `getValidatedServerEnv` en staging/production.
 */
export async function resolveAppDatabaseUrlAsync(options?: {
  env?: Readonly<Record<string, string | undefined>>;
  hyperdrive?: HyperdriveBindingLike | null;
}): Promise<string> {
  const rawEnv = options?.env ?? process.env;
  const bindingName = rawEnv.HYPERDRIVE_BINDING?.trim() || DEFAULT_HYPERDRIVE_BINDING_NAME;
  const hyperdrive = await resolveHyperdriveBinding(bindingName, options?.hyperdrive);
  const hyperdriveUrl = hyperdrive?.connectionString.trim() || "";

  if (hyperdriveUrl) {
    const appEnv = rawEnv.APP_ENV?.trim().toLowerCase() || "local";
    if (appEnv !== "local" && appEnv !== "test" && rawEnv.VITEST !== "true") {
      return getValidatedServerEnv({
        ...rawEnv,
        DATABASE_URL_APP: hyperdriveUrl,
      }).DATABASE_URL_APP;
    }
    return hyperdriveUrl;
  }

  return resolveAppDatabaseUrl(rawEnv);
}

/**
 * Exécute une opération serveur sur PostgreSQL (rôle `ros_app`, FORCE RLS).
 * - Sous Cloudflare Workers (`workerd`) ou tests Vitest isolés : pool éphémère fermé en `finally`
 *   (`workerd` interdit la réutilisation de sockets TCP entre requêtes ; Hyperdrive/PgBouncer mutualise en amont).
 * - Sous serveur Node.js persistant (`next start`) : pool borné partagé (`max=20`) évitant
 *   la saturation `max_connections` (53300) sous pics >= 100 requêtes concurrentes.
 *   Toute transaction utilise `SET LOCAL` (purgé automatiquement au COMMIT/ROLLBACK — zéro fuite RLS).
 */
export async function withAppPool<T>(fn: (pool: Pool) => Promise<T>): Promise<T> {
  const connectionString = await resolveAppDatabaseUrlAsync();

  if (isCloudflareWorkersRuntime() || process.env.VITEST === "true") {
    const pool = createPgPool(connectionString, 2);
    try {
      return await fn(pool);
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  const sharedPool = getOrCreateNodeSharedPool(connectionString);
  return fn(sharedPool);
}
