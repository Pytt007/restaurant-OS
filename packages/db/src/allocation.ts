import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { assertValidTenantId } from "./index";

export interface TransactionalAllocationInput {
  restaurantId: string;
  tableIds: readonly string[];
  startsAtUtc: Date;
  endsAtUtc: Date;
  reason: string;
  blockKind?: "manual_block" | "reservation_hold";
  createdByUserId?: string | null;
}

export interface TransactionalAllocationResult {
  allocationGroupId: string;
  blockIds: string[];
  tableIds: string[];
  startsAt: string;
  endsAt: string;
}

export class OccupancyConflictError extends Error {
  readonly code = "OCCUPANCY_CONFLICT";
  constructor(message = "Au moins une table est déjà occupée sur l'intervalle [début, fin).") {
    super(message);
    this.name = "OccupancyConflictError";
  }
}

export class InactiveTableAllocationError extends Error {
  readonly code = "INACTIVE_TABLE";
  constructor(message = "Une ou plusieurs tables cibles sont inactives ou hors périmètre.") {
    super(message);
    this.name = "InactiveTableAllocationError";
  }
}

/**
 * Mécanisme transactionnel préparé en L03 pour l'allocation sécurisée du Lot 4
 * (05_Machines_a_etats.md §2 & §10, DEC-063, DEC-064) :
 * - Ordre de verrouillage stable : `restaurants FOR UPDATE` -> `dining_tables ORDER BY id FOR UPDATE`
 * - Vérifie que toutes les tables (et leurs zones) sont actives dans le tenant
 * - Insère les blocs `[startsAt, endsAt)` en une seule transaction atomique :
 *   une collision `23P01` (contrainte `occupancy_blocks_no_overlap` GiST) sur une seule table
 *   annule l'ensemble de l'allocation (zéro allocation partielle sur une combinaison).
 */
export async function allocateTableSetInTransaction(
  client: PoolClient,
  input: TransactionalAllocationInput,
): Promise<TransactionalAllocationResult> {
  const safeTenantId = assertValidTenantId(input.restaurantId);
  const uniqueTableIds = Array.from(new Set(input.tableIds)).sort();
  if (uniqueTableIds.length === 0) {
    throw new Error("Au moins une table doit être spécifiée pour l'allocation.");
  }
  if (input.endsAtUtc.getTime() <= input.startsAtUtc.getTime()) {
    throw new Error("L'intervalle d'occupation [début, fin) exige fin > début.");
  }

  // 1. Verrou stable sur le restaurant (ordre canonique 05_Machines_a_etats.md §10)
  const restLock = await client.query<{ id: string }>(
    `SELECT id FROM restaurants WHERE id = $1 FOR UPDATE`,
    [safeTenantId],
  );
  if (restLock.rowCount === 0) {
    throw new InactiveTableAllocationError("Restaurant introuvable dans le contexte RLS.");
  }

  // 2. Verrou déterministe sur les tables ordonnées par UUID (anti-deadlock) + vérification active
  const tablesCheck = await client.query<{ id: string }>(
    `SELECT t.id
     FROM dining_tables t
     INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
     WHERE t.restaurant_id = $1
       AND t.id = ANY($2::uuid[])
       AND t.is_active = true
       AND z.is_active = true
     ORDER BY t.id ASC
     FOR UPDATE OF t`,
    [safeTenantId, uniqueTableIds],
  );
  if (tablesCheck.rows.length !== uniqueTableIds.length) {
    throw new InactiveTableAllocationError();
  }

  const allocationGroupId = randomUUID();
  const blockIds: string[] = [];
  const blockKind = input.blockKind ?? "manual_block";

  // 3. Insertion atomique avec contrainte PostgreSQL EXCLUDE USING gist (period &&)
  try {
    for (const tableId of uniqueTableIds) {
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO occupancy_blocks (
           restaurant_id, table_id, period, reason, block_kind, allocation_group_id, created_by_user_id, active
         )
         VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), $5, $6, $7, $8, true)
         RETURNING id`,
        [
          safeTenantId,
          tableId,
          input.startsAtUtc.toISOString(),
          input.endsAtUtc.toISOString(),
          input.reason.trim(),
          blockKind,
          allocationGroupId,
          input.createdByUserId ?? null,
        ],
      );
      blockIds.push(insertRes.rows[0]!.id);
    }
  } catch (err) {
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === "23P01") {
      throw new OccupancyConflictError();
    }
    throw err;
  }

  return {
    allocationGroupId,
    blockIds,
    tableIds: uniqueTableIds,
    startsAt: input.startsAtUtc.toISOString(),
    endsAt: input.endsAtUtc.toISOString(),
  };
}

/**
 * Exécute une allocation atomique autonome dans une transaction tenant RLS dédiée.
 */
export async function allocateTableSetAtomic(
  pool: Pool,
  input: TransactionalAllocationInput,
): Promise<TransactionalAllocationResult> {
  const safeTenantId = assertValidTenantId(input.restaurantId);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [safeTenantId]);
    if (input.createdByUserId) {
      await client.query("SELECT set_config('app.user_id', $1, true)", [input.createdByUserId]);
    }
    const result = await allocateTableSetInTransaction(client, input);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
