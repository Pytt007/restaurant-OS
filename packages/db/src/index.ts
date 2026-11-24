import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "./schema";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RosDatabase = NodePgDatabase<typeof schema>;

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

/**
 * Exécute une transaction PostgreSQL sous contexte RLS strict (`SET LOCAL app.tenant_id`).
 * Comme `SET LOCAL` est borné à la transaction, le contexte disparaît automatiquement au COMMIT/ROLLBACK,
 * empêchant toute fuite inter-tenant sur le pool de connexions.
 */
export async function withTenantTransaction<T>(
  pool: Pool,
  tenantId: string,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
): Promise<T> {
  const safeTenantId = assertValidTenantId(tenantId);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [safeTenantId]);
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
