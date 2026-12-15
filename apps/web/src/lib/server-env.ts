import "server-only";
import { parseServerEnv, type ServerEnv } from "@ros/config/env";

const DEFAULT_LOCAL_APP_DB_URL =
  "postgresql://ros_app:local_app_dev_only@127.0.0.1:5433/restaurant_os_local";
const DEFAULT_LOCAL_AUTH_SECRET = "local-only-synthetic-secret-minimum-32-chars-0000";

/**
 * Valide la configuration serveur au démarrage ou sur les points d'entrée critiques.
 * - En `local` / `test` : applique les valeurs synthétiques locales si absentes.
 * - En `staging` / `production` : validation Zod stricte sans aucun fallback (fail-closed).
 */
export function getValidatedServerEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): ServerEnv {
  const appEnv = rawEnv.APP_ENV?.trim().toLowerCase() || "local";
  if (appEnv === "local" || appEnv === "test") {
    return parseServerEnv({
      ...rawEnv,
      APP_ENV: appEnv,
      DATABASE_URL_APP: rawEnv.DATABASE_URL_APP?.trim() || DEFAULT_LOCAL_APP_DB_URL,
      BETTER_AUTH_SECRET: rawEnv.BETTER_AUTH_SECRET?.trim() || DEFAULT_LOCAL_AUTH_SECRET,
    });
  }
  return parseServerEnv({ ...rawEnv });
}
