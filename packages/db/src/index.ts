import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "./schema";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RosDatabase = NodePgDatabase<typeof schema>;
export type RosAuthDatabase = NodePgDatabase<typeof schema.betterAuthDrizzleSchema>;
export type { Pool, PoolClient } from "pg";

export * from "./allocation";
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

/**
 * Instance Drizzle restreinte aux 5 tables Better Auth (`betterAuthDrizzleSchema`) :
 * évite de parser tout le graphe relationnel des tables métier lors de chaque vérification
 * de session sur Cloudflare Workers (budget CPU strict <= 10 ms en plan gratuit).
 */
export function createAuthDrizzleDb(pool: Pool): RosAuthDatabase {
  return drizzle(pool, { schema: schema.betterAuthDrizzleSchema });
}

/**
 * Proxy paresseux `RosDatabase` : n'instancie `drizzle(client, { schema })` que si le callback
 * accède réellement à une propriété de `db` (0 ms CPU pour les transactions SQL directes `client.query`).
 */
function createLazyDrizzleDb(client: PoolClient): RosDatabase {
  let instance: RosDatabase | null = null;
  const resolve = (): RosDatabase => {
    if (!instance) {
      instance = drizzle(client, { schema });
    }
    return instance;
  };
  return new Proxy({} as RosDatabase, {
    get(_target, prop, receiver) {
      const db = resolve();
      const val = Reflect.get(db as object, prop, receiver);
      return typeof val === "function" ? val.bind(db) : val;
    },
    has(_target, prop) {
      return prop in (resolve() as object);
    },
  });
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

export const SYSTEM_ROLE_IDS = {
  owner: "00000000-0000-4000-8000-000000000001",
  manager: "00000000-0000-4000-8000-000000000002",
  receptionist: "00000000-0000-4000-8000-000000000003",
} as const;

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
  options?: { userId?: string; readOnly?: boolean },
): Promise<T> {
  const safeTenantId = assertValidTenantId(tenantId);
  const safeUserId = options?.userId ? assertValidUserId(options.userId) : null;
  const client = await pool.connect();
  try {
    await client.query(options?.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    if (safeUserId) {
      await client.query(
        "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
        [safeTenantId, safeUserId],
      );
    } else {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [safeTenantId]);
    }
    const db = createLazyDrizzleDb(client);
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
 * SANS `app.tenant_id`), réservé aux parcours transverses légitimes :
 *   - GET /api/v1/me, POST /api/v1/me/active-restaurant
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
    await client.query(
      "SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', $1, true)",
      [safeUserId],
    );
    const db = createLazyDrizzleDb(client);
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
 * Exécute une lecture ponctuelle d'invitation par hash SHA-256 de jeton (sans exposer d'autres données).
 */
export async function withInvitationTokenLookup<T>(
  pool: Pool,
  tokenHash: string,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
): Promise<T> {
  if (!/^[a-f0-9]{64}$/i.test(tokenHash)) {
    throw new Error("Hash de jeton d'invitation invalide.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', '', true), set_config('app.invitation_token_hash', $1, true)",
      [tokenHash],
    );
    const db = createLazyDrizzleDb(client);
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
 * Exécute une transaction Super Administration SaaS contrôlée (DEC-067 : transfert exceptionnel
 * double contrôle par 2 administrateurs distincts).
 */
export async function withSaasAdminTransaction<T>(
  pool: Pool,
  adminUserId: string,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
  options?: { tenantId?: string },
): Promise<T> {
  const safeAdminId = assertValidUserId(adminUserId);
  const safeTenantId = options?.tenantId ? assertValidTenantId(options.tenantId) : "";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.saas_admin_id', $1, true), set_config('app.user_id', $1, true), set_config('app.tenant_id', $2, true)",
      [safeAdminId, safeTenantId],
    );
    const db = createLazyDrizzleDb(client);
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
 * Résout en lecture seule un restaurant public par son `slug` (GET /public/restaurants/{slug}/availability).
 * Transaction READ ONLY : aucune mutation possible et aucune exposition des tables équipe/CRM/audit.
 */
export async function withPublicSlugLookup<T>(
  pool: Pool,
  slug: string,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
): Promise<T> {
  const safeSlug = slug.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/.test(safeSlug)) {
    throw new Error("Slug de restaurant invalide.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(
      "SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', '', true), set_config('app.public_restaurant_slug', $1, true)",
      [safeSlug],
    );
    const db = createLazyDrizzleDb(client);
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
 * Résout en lecture seule un jeton privé de réservation par son hash SHA-256 (L04 — DEC-069).
 * Aucune autre ligne n'est visible sous ros_app (anti-énumération).
 */
export async function withReservationTokenLookup<T>(
  pool: Pool,
  tokenHash: string,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
): Promise<T> {
  if (!/^[a-f0-9]{64}$/i.test(tokenHash)) {
    throw new Error("Hash de jeton de réservation invalide.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(
      "SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', '', true), set_config('app.reservation_token_hash', $1, true)",
      [tokenHash],
    );
    const db = createLazyDrizzleDb(client);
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
 * Résout en lecture seule une tentative de paiement par sa référence fournisseur (L08 webhook).
 * Transaction READ ONLY : ne révèle que la ligne correspondant exactement à `provider_ref`.
 */
export async function withPaymentWebhookLookup<T>(
  pool: Pool,
  providerRef: string,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
): Promise<T> {
  const safeRef = providerRef.trim();
  if (safeRef.length < 4 || safeRef.length > 128) {
    throw new Error("Référence fournisseur de paiement invalide.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(
      "SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', '', true), set_config('app.webhook_provider_ref', $1, true)",
      [safeRef],
    );
    const db = createLazyDrizzleDb(client);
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
 * Transaction d'audit dédiée à la journalisation append-only des webhooks rejetés ou non reconnus
 * (`restaurant_id IS NULL`) sous `app.webhook_ingest = 'true'` (L08).
 */
export async function withWebhookIngestTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient, db: RosDatabase) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('app.tenant_id', '', true), set_config('app.user_id', '', true), set_config('app.webhook_ingest', 'true', true)",
    );
    const db = createLazyDrizzleDb(client);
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
