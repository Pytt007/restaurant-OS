import "server-only";
import { getValidatedServerEnv } from "@/lib/server-env";
import { createPgPool, type Pool } from "@ros/db";

const DEFAULT_LOCAL_APP_DB_URL =
  "postgresql://ros_app:local_app_dev_only@127.0.0.1:5433/restaurant_os_local";
const NODE_SHARED_POOL_MAX = 20;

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

export function resolveAppDatabaseUrl(): string {
  const appEnv = process.env.APP_ENV?.trim().toLowerCase() || "local";
  if (appEnv !== "local" && appEnv !== "test" && process.env.VITEST !== "true") {
    return getValidatedServerEnv(process.env).DATABASE_URL_APP;
  }

  const configured = process.env.DATABASE_URL_APP?.trim();
  if (configured) return configured;

  if (appEnv === "local" || appEnv === "test") {
    return DEFAULT_LOCAL_APP_DB_URL;
  }
  throw new Error("DATABASE_URL_APP est obligatoire hors environnement local/test.");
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
  const connectionString = resolveAppDatabaseUrl();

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
