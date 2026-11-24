import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "./schema";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RosDatabase = NodePgDatabase<typeof schema>;
export type { Pool, PoolClient } from "pg";

export * from "./schema";

export function createPgPool(connectionString: string, maxConnections = 10): Pool {
  return new Pool({
    connectionString,
    max: maxConnections,
    idleTimeoutMillis: 15_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function createDrizzleDb(pool: Pool): RosDatabase {
  return drizzle(pool, { schema });
}

export function assertValidTenantId(tenantId: string): string {
  if (!UUID_REGEX.test(tenantId)) {
    throw new Error("Identifiant tenant_id invalide (UUID requis).");
  }
  return tenantId;
}

export function assertValidUserId(userId: string): string {
  const trimmed = userId.trim();
  if (trimmed.length < 1 || trimmed.length > 128) {
    throw new Error("Identifiant user_id invalide.");
  }
  return trimmed;
}

/**
 * Exécute une transaction PostgreSQL sous contexte RLS strict (`SET LOCAL app.tenant_id`).
 * Verrouille la session SQL sur un seul restaurant : toute autre donnée tenant est invisible
 * et non modifiable par le rôle `ros_app` (`NOSUPERUSER NOBYPASSRLS`).
 * `SET LOCAL` est automatiquement purgé au COMMIT/ROLLBACK (zéro fuite sur le pool).
 */
export async function withTenantTransaction<T>(
  pool: Pool,
  tenantId: string,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
  options?: { userId?: string },
): Promise<T> {
  const safeTenantId = assertValidTenantId(tenantId);
  const safeUserId = options?.userId ? assertValidUserId(options.userId) : null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [safeTenantId]);
    if (safeUserId) {
      await client.query("SELECT set_config('app.user_id', $1, true)", [safeUserId]);
    }
    const db = drizzle(client, { schema });
    const result = await fn(client, db);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Exécute une transaction PostgreSQL sous contexte utilisateur (`SET LOCAL app.user_id` uniquement,
 * SANS `app.tenant_id`), réservé aux parcours transverses légitimes de L01 :
 *   - GET /api/v1/me (annuaire des organisations/restaurants de l'utilisateur)
 *   - POST /api/v1/me/active-restaurant
 *   - POST /api/v1/organizations et POST /api/v1/organizations/{id}/restaurants
 */
export async function withUserContextTransaction<T>(
  pool: Pool,
  userId: string,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
): Promise<T> {
  const safeUserId = assertValidUserId(userId);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', '', true)");
    await client.query("SELECT set_config('app.user_id', $1, true)", [safeUserId]);
    const db = drizzle(client, { schema });
    const result = await fn(client, db);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
