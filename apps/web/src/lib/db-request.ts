import "server-only";
import { createPgPool, type Pool } from "@ros/db";

const DEFAULT_LOCAL_APP_DB_URL =
  "postgresql://ros_app:local_app_dev_only@127.0.0.1:5433/restaurant_os_local";

export function resolveAppDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL_APP?.trim();
  if (configured) return configured;

  const appEnv = process.env.APP_ENV ?? "local";
  if (appEnv === "local" || appEnv === "test") {
    return DEFAULT_LOCAL_APP_DB_URL;
  }
  throw new Error("DATABASE_URL_APP est obligatoire hors environnement local/test.");
}

/**
 * Exécute une opération serveur avec un pool PostgreSQL dédié à la requête HTTP (rôle `ros_app`).
 * La fermeture systématique en `finally` garantit la compatibilité totale avec Cloudflare Workers
 * (`workerd` interdit la réutilisation d'une socket TCP entre deux requêtes distinctes) ainsi que
 * l'absence totale de fuite de contexte SQL.
 */
export async function withAppPool<T>(fn: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = createPgPool(resolveAppDatabaseUrl(), 2);
  try {
    return await fn(pool);
  } finally {
    await pool.end().catch(() => undefined);
  }
}
