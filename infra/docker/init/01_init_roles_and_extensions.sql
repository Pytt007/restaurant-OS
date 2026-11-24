-- ==============================================================================
-- Restaurant OS — Initialisation locale PostgreSQL 16 (Lot 0)
-- Séparation stricte des privilèges :
--   1. ros_migrator : propriétaire du schéma public (migrations Drizzle uniquement)
--   2. ros_app      : rôle applicatif NOSUPERUSER NOBYPASSRLS (soumis à FORCE RLS)
-- Extensions requises par V4.2 : btree_gist (EXCLUDE sur tstzrange) et pgcrypto
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ros_migrator') THEN
    CREATE ROLE ros_migrator LOGIN PASSWORD 'local_migrator_dev_only' NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ros_app') THEN
    CREATE ROLE ros_app LOGIN PASSWORD 'local_app_dev_only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- Droits de base sur la base locale
GRANT CONNECT ON DATABASE restaurant_os_local TO ros_migrator, ros_app;
GRANT USAGE, CREATE ON SCHEMA public TO ros_migrator;
GRANT USAGE ON SCHEMA public TO ros_app;

-- Droits par défaut sur les futures tables/séquences créées par ros_migrator
ALTER DEFAULT PRIVILEGES FOR ROLE ros_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ros_app;

ALTER DEFAULT PRIVILEGES FOR ROLE ros_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO ros_app;

-- Base dédiée isolée pour les tests d'intégration (aucune interférence avec local)
SELECT 'CREATE DATABASE restaurant_os_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'restaurant_os_test')\gexec

\connect restaurant_os_test

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

GRANT CONNECT ON DATABASE restaurant_os_test TO ros_migrator, ros_app;
GRANT USAGE, CREATE ON SCHEMA public TO ros_migrator;
GRANT USAGE ON SCHEMA public TO ros_app;

ALTER DEFAULT PRIVILEGES FOR ROLE ros_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ros_app;

ALTER DEFAULT PRIVILEGES FOR ROLE ros_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO ros_app;
