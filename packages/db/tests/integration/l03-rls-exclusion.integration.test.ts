import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  OccupancyConflictError,
  allocateTableSetAtomic,
  createPgPool,
  withTenantTransaction,
} from "../../src/index";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

describe("L03 PostgreSQL 16 — FORCE RLS 7 tables, FK composées & exclusion GiST concurrente (RES-001, RES-002)", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const appPool = createPgPool(APP_URL, 15);

  const runId = randomUUID().slice(0, 8);
  const userA = `u-l03-a-${runId}`;
  const userB = `u-l03-b-${runId}`;
  let orgA = "";
  let orgB = "";
  let restA = "";
  let restB = "";
  let zoneA = "";
  let tableA1 = "";
  let tableA2 = "";

  beforeAll(async () => {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO auth_user (id, name, email) VALUES ($1, 'Owner A', $2), ($3, 'Owner B', $4)`,
        [userA, `l03.a.${runId}@example.test`, userB, `l03.b.${runId}@example.test`],
      );

      await c.query("SELECT set_config('app.user_id', $1, true)", [userA]);
      orgA = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L03 A ${runId}`, userA],
        )
      ).rows[0]!.id;
      restA = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code)
           VALUES ($1, $2, 'Resto L03 A', $3, 'pro') RETURNING id`,
          [orgA, `resto-l03-a-${runId}`, userA],
        )
      ).rows[0]!.id;

      await c.query("SELECT set_config('app.user_id', $1, true)", [userB]);
      orgB = (
        await c.query<{ id: string }>(
          `INSERT INTO organizations (name, created_by_user_id) VALUES ($1, $2) RETURNING id`,
          [`Org L03 B ${runId}`, userB],
        )
      ).rows[0]!.id;
      restB = (
        await c.query<{ id: string }>(
          `INSERT INTO restaurants (organization_id, slug, name, primary_owner_user_id, current_plan_code)
           VALUES ($1, $2, 'Resto L03 B', $3, 'pro') RETURNING id`,
          [orgB, `resto-l03-b-${runId}`, userB],
        )
      ).rows[0]!.id;

      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restA]);
      zoneA = (
        await c.query<{ id: string }>(
          `INSERT INTO zones (restaurant_id, name, name_normalized) VALUES ($1, 'Salle A', 'salle a') RETURNING id`,
          [restA],
        )
      ).rows[0]!.id;
      tableA1 = (
        await c.query<{ id: string }>(
          `INSERT INTO dining_tables (restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity)
           VALUES ($1, $2, 'T1', 't1', 1, 2) RETURNING id`,
          [restA, zoneA],
        )
      ).rows[0]!.id;
      tableA2 = (
        await c.query<{ id: string }>(
          `INSERT INTO dining_tables (restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity)
           VALUES ($1, $2, 'T2', 't2', 1, 2) RETURNING id`,
          [restA, zoneA],
        )
      ).rows[0]!.id;
      await c.query(
        `INSERT INTO service_schedules (restaurant_id, weekday, service_name, local_start, local_end)
         VALUES ($1, 2, 'Dîner', '19:00', '23:00')`,
        [restA],
      );

      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      for (const [uid, rid, oid] of [
        [userA, restA, orgA],
        [userB, restB, orgB],
      ] as const) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await c.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await c.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zone_floor_elements WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM table_combination_members WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM table_combinations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM schedule_exceptions WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [oid]);
        await c.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
        await c.query("COMMIT");
      }
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await appPool.end();
      await migratorPool.end();
    }
  });

  it("isole strictement les 7 tables L03 sous FORCE RLS (ros_app) et bloque les FK cross-tenant", async () => {
    // Tenant B ne voit aucune donnée de Tenant A
    const readFromB = await withTenantTransaction(appPool, restB, async (client) => {
      const z = await client.query(`SELECT id FROM zones`);
      const t = await client.query(`SELECT id FROM dining_tables`);
      const s = await client.query(`SELECT id FROM service_schedules`);
      return { z: z.rowCount, t: t.rowCount, s: s.rowCount };
    });
    expect(readFromB).toEqual({ z: 0, t: 0, s: 0 });

    // Tenant B ne peut pas insérer une table référençant zoneA de Tenant A (FK composée + RLS)
    await expect(
      withTenantTransaction(appPool, restB, async (client) => {
        await client.query(
          `INSERT INTO dining_tables (restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity)
           VALUES ($1, $2, 'X1', 'x1', 1, 2)`,
          [restB, zoneA],
        );
      }),
    ).rejects.toThrow();

    // Sans tenant_id, ros_app lit 0 ligne sur zones/dining_tables
    const zeroClient = await appPool.connect();
    try {
      await zeroClient.query("BEGIN");
      await zeroClient.query("SELECT set_config('app.tenant_id', '', true)");
      const r = await zeroClient.query(`SELECT id FROM zones`);
      expect(r.rowCount).toBe(0);
      await zeroClient.query("COMMIT");
    } finally {
      zeroClient.release();
    }
  });

  it("RES-001 & RES-002 (DB) : 10 allocations concurrentes -> 1 seul commit, adjacent [début, fin) admis, combinaison partielle annulée à 100 %", async () => {
    const start1 = new Date("2026-12-10T19:00:00.000Z");
    const end1 = new Date("2026-12-10T20:30:00.000Z");

    // 10 requêtes concurrentes sur T1 [19:00, 20:30) -> exactement 1 succès, 9 conflits
    const race = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        allocateTableSetAtomic(appPool, {
          restaurantId: restA,
          tableIds: [tableA1],
          startsAtUtc: start1,
          endsAtUtc: end1,
          reason: `Race test ${i}`,
          blockKind: "reservation_hold",
        }),
      ),
    );
    const successes = race.filter((r) => r.status === "fulfilled");
    const conflicts = race.filter(
      (r) => r.status === "rejected" && r.reason instanceof OccupancyConflictError,
    );
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(9);

    // Créneau adjacent [20:30, 22:00) sur la même table T1 -> ADMIS ([début, fin) semi-ouvert)
    const adjacent = await allocateTableSetAtomic(appPool, {
      restaurantId: restA,
      tableIds: [tableA1],
      startsAtUtc: new Date("2026-12-10T20:30:00.000Z"),
      endsAtUtc: new Date("2026-12-10T22:00:00.000Z"),
      reason: "Adjacent slot",
      blockKind: "manual_block",
    });
    expect(adjacent.blockIds).toHaveLength(1);

    // RES-002 atomique : T2 occupée sur [21:00, 22:30), tentative d'allocation combinée [T1, T2] sur [21:30, 23:00)
    // ou [T2, T1] alors que T1 est déjà libre sur [17:00, 18:30) mais T2 est occupée sur [17:00, 18:30)
    const start2 = new Date("2026-12-11T17:00:00.000Z");
    const end2 = new Date("2026-12-11T18:30:00.000Z");
    await allocateTableSetAtomic(appPool, {
      restaurantId: restA,
      tableIds: [tableA2],
      startsAtUtc: start2,
      endsAtUtc: end2,
      reason: "Occupe T2 seule",
      blockKind: "manual_block",
    });

    await expect(
      allocateTableSetAtomic(appPool, {
        restaurantId: restA,
        tableIds: [tableA1, tableA2],
        startsAtUtc: start2,
        endsAtUtc: end2,
        reason: "Combinaison T1+T2 bloquée par T2",
        blockKind: "reservation_hold",
      }),
    ).rejects.toBeInstanceOf(OccupancyConflictError);

    // Preuve critique : AUCUN bloc partiel n'a été créé sur T1 pour [17:00, 18:30)
    const t1PartialCheck = await withTenantTransaction(appPool, restA, async (client) => {
      const res = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM occupancy_blocks
         WHERE table_id = $1 AND active = true AND lower(period) = $2::timestamptz`,
        [tableA1, start2.toISOString()],
      );
      return res.rows[0]?.cnt ?? 0;
    });
    expect(t1PartialCheck).toBe(0);
  });

  it("UX-02 (DB) : persiste les formes 2D (round/square/rectangle), isole zone_floor_elements sous FORCE RLS et préserve les UUIDs tables", async () => {
    const saved = await withTenantTransaction(appPool, restA, async (client) => {
      const upd = await client.query<{
        id: string;
        shape: string;
        width: string;
        height: string;
        rotation: string;
        min_capacity: number;
        max_capacity: number;
      }>(
        `UPDATE dining_tables
         SET shape = 'round', pos_x = 320, pos_y = 240, width = 112, height = 112, rotation = 45, is_locked = true
         WHERE id = $1 AND restaurant_id = $2
         RETURNING id, shape, width::text, height::text, rotation::text, min_capacity, max_capacity`,
        [tableA1, restA],
      );

      const dec = await client.query<{ id: string; kind: string }>(
        `INSERT INTO zone_floor_elements (
           restaurant_id, zone_id, kind, label, pos_x, pos_y, width, height, rotation
         )
         VALUES ($1, $2, 'counter', 'Comptoir & Accueil', 780, 120, 190, 52, 0)
         RETURNING id, kind`,
        [restA, zoneA],
      );

      return { table: upd.rows[0]!, decor: dec.rows[0]! };
    });

    expect(saved.table.id).toBe(tableA1);
    expect(saved.table.shape).toBe("round");
    expect(Number(saved.table.width)).toBe(112);
    expect(Number(saved.table.rotation)).toBe(45);
    // Capacité métier réelle intacte malgré le changement de dimensions graphiques
    expect(Number(saved.table.min_capacity)).toBe(1);
    expect(Number(saved.table.max_capacity)).toBe(2);
    expect(saved.decor.kind).toBe("counter");

    // Tenant B voit 0 élément de décor de Tenant A
    const seenByB = await withTenantTransaction(appPool, restB, async (client) => {
      const r = await client.query(`SELECT id FROM zone_floor_elements`);
      return r.rowCount;
    });
    expect(seenByB).toBe(0);
  });

  it("UX-02 (DB 0014) : incrémente zones.layout_version d'au plus +1 par transaction lors de mutations multiples sur la même zone", async () => {
    const beforeVer = await withTenantTransaction(appPool, restA, async (client) => {
      const r = await client.query<{ layout_version: number }>(
        `SELECT layout_version FROM zones WHERE id = $1 AND restaurant_id = $2`,
        [zoneA, restA],
      );
      return Number(r.rows[0]?.layout_version ?? 1);
    });

    const afterVer = await withTenantTransaction(appPool, restA, async (client) => {
      // Plusieurs mutations sur dining_tables et zone_floor_elements dans la même transaction
      await client.query(
        `UPDATE dining_tables SET pos_x = 180 WHERE id = $1 AND restaurant_id = $2`,
        [tableA1, restA],
      );
      await client.query(
        `UPDATE dining_tables SET pos_x = 380 WHERE id = $1 AND restaurant_id = $2`,
        [tableA2, restA],
      );
      await client.query(
        `INSERT INTO zone_floor_elements (
           restaurant_id, zone_id, kind, label, pos_x, pos_y, width, height, rotation
         ) VALUES ($1, $2, 'plant', 'Plante test', 120, 120, 38, 38, 0)`,
        [restA, zoneA],
      );
      const r = await client.query<{ layout_version: number }>(
        `SELECT layout_version FROM zones WHERE id = $1 AND restaurant_id = $2`,
        [zoneA, restA],
      );
      return Number(r.rows[0]?.layout_version ?? 1);
    });

    expect(afterVer).toBe(beforeVer + 1);
  });
});
