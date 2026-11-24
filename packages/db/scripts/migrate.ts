import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";

/**
 * Exécute les migrations SQL versionnées de packages/db/migrations sous le rôle ros_migrator.
 * Usage :
 *   pnpm --filter @ros/db db:migrate
 *   DATABASE_URL_MIGRATOR=... pnpm --filter @ros/db db:migrate
 */
export async function applySqlMigrations(migratorConnectionString: string): Promise<string[]> {
  const pool = new Pool({ connectionString: migratorConnectionString, max: 2 });
  const migrationsDir = path.resolve(import.meta.dirname, "..", "migrations");
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const appliedNow: string[] = [];
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS _ros_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const existing = await client.query<{ filename: string }>(
      `SELECT filename FROM _ros_migrations`,
    );
    const alreadyApplied = new Set(existing.rows.map((r) => r.filename));

    for (const file of files) {
      if (alreadyApplied.has(file)) continue;
      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(`INSERT INTO _ros_migrations (filename) VALUES ($1)`, [file]);
        await client.query("COMMIT");
        appliedNow.push(file);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      }
    }
    return appliedNow;
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url =
    process.env.DATABASE_URL_MIGRATOR ??
    "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_local";
  applySqlMigrations(url)
    .then((applied) => {
      process.stdout.write(
        applied.length > 0
          ? `Migrations appliquées : ${applied.join(", ")}\n`
          : "Base déjà à jour (0 nouvelle migration).\n",
      );
    })
    .catch((err) => {
      console.error("Erreur migration SQL :", err);
      process.exit(1);
    });
}
