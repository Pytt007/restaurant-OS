import { defineConfig } from "drizzle-kit";

/**
 * Configuration Drizzle Kit (Lot 0 : aucune table métier créée tant que L01 n'est pas autorisé).
 * Les migrations utilisent exclusivement DATABASE_URL_MIGRATOR (rôle ros_migrator).
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  strict: true,
  verbose: true,
  dbCredentials: {
    url:
      process.env.DATABASE_URL_MIGRATOR ??
      "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_local",
  },
});
