-- ==============================================================================
-- Migration 0010 — Lot 11 (L11) : Portabilité & Migration de données V4.2
--   - Colonnes facultatives source_import_job_id sur customers et reservations
--   - migration_jobs (import/export, SHA-256, taille, preview_version, payload privé,
--     FORCE RLS, REVOKE DELETE pour ros_app)
--   - import_mappings (mapping versionné en liste blanche, FORCE RLS)
--   - import_rows (UNIQUE(job_id, row_number, entity_type), empreinte, diagnostics expurgés, FORCE RLS)
--   - external_record_links (UNIQUE(restaurant_id, source_system, entity_type, source_external_id), FORCE RLS)
--   - export_artifacts (archive ZIP privée temporaire, token SHA-256 15 min, purge 24h, FORCE RLS)
--   - migration_audit_events (APPEND-ONLY REVOKE UPDATE, DELETE, FORCE RLS)
-- Références : 17_Portabilite_et_migration.md, 03_Dictionnaire_PostgreSQL.md §I,
--              04_Contrats_API.md §K, DEC-081 à DEC-090, MIG-001..030.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Jobs d'import et d'export de portabilité (périmètre tenant strict, zéro DELETE ros_app)
CREATE TABLE IF NOT EXISTS migration_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('import', 'export')),
  entity_kind text NULL CHECK (
    entity_kind IS NULL OR entity_kind IN (
      'customers',
      'reservations_history',
      'reservations_future',
      'zones_tables',
      'schedules'
    )
  ),
  status text NOT NULL CHECK (
    status IN (
      'draft',
      'uploaded',
      'mapped',
      'previewed',
      'committing',
      'completed',
      'failed',
      'expired',
      'ready',
      'purged'
    )
  ),
  requested_by_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  source_label text NOT NULL CHECK (char_length(trim(source_label)) BETWEEN 1 AND 120),
  source_filename text NULL CHECK (source_filename IS NULL OR char_length(trim(source_filename)) BETWEEN 1 AND 255),
  source_mime text NULL CHECK (source_mime IS NULL OR char_length(trim(source_mime)) BETWEEN 1 AND 120),
  source_format text NULL CHECK (source_format IS NULL OR source_format IN ('csv', 'xlsx')),
  source_timezone text NOT NULL DEFAULT 'Africa/Abidjan' CHECK (char_length(trim(source_timezone)) BETWEEN 2 AND 64),
  file_sha256 text NULL CHECK (file_sha256 IS NULL OR file_sha256 ~ '^[a-f0-9]{64}$'),
  file_size_bytes integer NULL CHECK (file_size_bytes IS NULL OR (file_size_bytes >= 0 AND file_size_bytes <= 10485760)),
  object_key text NULL CHECK (object_key IS NULL OR char_length(trim(object_key)) BETWEEN 3 AND 255),
  source_payload bytea NULL,
  detected_headers jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  preview_version text NULL CHECK (preview_version IS NULL OR preview_version ~ '^[a-f0-9]{64}$'),
  preview_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  commit_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz NULL,
  CONSTRAINT migration_jobs_tenant_id_unique UNIQUE (restaurant_id, id)
);

CREATE INDEX IF NOT EXISTS migration_jobs_tenant_status_created_idx
  ON migration_jobs (restaurant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS migration_jobs_tenant_type_created_idx
  ON migration_jobs (restaurant_id, type, created_at DESC);

-- 2. Colonnes optionnelles de provenance sur customers et reservations (03_Dictionnaire §I)
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS source_import_job_id uuid NULL REFERENCES migration_jobs(id) ON DELETE SET NULL;

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS source_import_job_id uuid NULL REFERENCES migration_jobs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS customers_tenant_import_job_idx
  ON customers (restaurant_id, source_import_job_id)
  WHERE source_import_job_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS reservations_tenant_import_job_idx
  ON reservations (restaurant_id, source_import_job_id)
  WHERE source_import_job_id IS NOT NULL;

-- 3. Mappings de colonnes versionnés (liste blanche uniquement côté serveur)
CREATE TABLE IF NOT EXISTS import_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'customers',
      'reservations_history',
      'reservations_future',
      'zones_tables',
      'schedules'
    )
  ),
  source_column text NOT NULL CHECK (char_length(trim(source_column)) BETWEEN 1 AND 120),
  target_field text NOT NULL CHECK (char_length(trim(target_field)) BETWEEN 1 AND 80),
  transform_rule jsonb NOT NULL DEFAULT '{}'::jsonb,
  mapping_version integer NOT NULL DEFAULT 1 CHECK (mapping_version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT import_mappings_job_fk
    FOREIGN KEY (restaurant_id, job_id)
    REFERENCES migration_jobs (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT import_mappings_unique_target
    UNIQUE (job_id, entity_type, target_field, mapping_version)
);

CREATE INDEX IF NOT EXISTS import_mappings_tenant_job_idx
  ON import_mappings (restaurant_id, job_id, mapping_version DESC);

-- 4. Lignes analysées / importées par job (diagnostics expurgés, 0 PII brute dans les erreurs)
CREATE TABLE IF NOT EXISTS import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number >= 1),
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'customers',
      'reservations_history',
      'reservations_future',
      'zones_tables',
      'schedules'
    )
  ),
  source_external_id text NULL CHECK (source_external_id IS NULL OR char_length(source_external_id) <= 160),
  normalized_fingerprint text NULL CHECK (normalized_fingerprint IS NULL OR normalized_fingerprint ~ '^[a-f0-9]{64}$'),
  preview_status text NOT NULL DEFAULT 'ready' CHECK (
    preview_status IN ('ready', 'duplicate_existing', 'duplicate_potential', 'conflict', 'invalid', 'to_review', 'excluded')
  ),
  outcome text NOT NULL DEFAULT 'pending' CHECK (
    outcome IN ('pending', 'imported', 'skipped_duplicate', 'skipped_excluded', 'rejected', 'failed')
  ),
  error_code text NULL CHECK (error_code IS NULL OR char_length(trim(error_code)) BETWEEN 2 AND 80),
  target_record_id uuid NULL,
  normalized_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  redacted_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT import_rows_job_fk
    FOREIGN KEY (restaurant_id, job_id)
    REFERENCES migration_jobs (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT import_rows_job_row_entity_unique UNIQUE (job_id, row_number, entity_type)
);

CREATE INDEX IF NOT EXISTS import_rows_tenant_job_row_idx
  ON import_rows (restaurant_id, job_id, row_number ASC);

CREATE INDEX IF NOT EXISTS import_rows_tenant_fingerprint_idx
  ON import_rows (restaurant_id, normalized_fingerprint)
  WHERE normalized_fingerprint IS NOT NULL;

-- 5. Table de provenance externe anti-duplication inter-rejeux et anti-fuite inter-tenants
CREATE TABLE IF NOT EXISTS external_record_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  source_system text NOT NULL CHECK (char_length(trim(source_system)) BETWEEN 1 AND 80),
  entity_type text NOT NULL CHECK (entity_type IN ('customer', 'reservation', 'zone', 'table', 'schedule')),
  source_external_id text NOT NULL CHECK (char_length(trim(source_external_id)) BETWEEN 1 AND 160),
  target_id uuid NOT NULL,
  import_job_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erl_job_fk
    FOREIGN KEY (restaurant_id, import_job_id)
    REFERENCES migration_jobs (restaurant_id, id)
    ON DELETE SET NULL,
  CONSTRAINT external_record_links_unique
    UNIQUE (restaurant_id, source_system, entity_type, source_external_id)
);

CREATE INDEX IF NOT EXISTS external_record_links_tenant_target_idx
  ON external_record_links (restaurant_id, entity_type, target_id);

-- 6. Artefacts ZIP d'export portabilité temporaires (TTL lien 15 min, purge artefact 24h)
CREATE TABLE IF NOT EXISTS export_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  job_id uuid NOT NULL,
  object_key text NOT NULL CHECK (char_length(trim(object_key)) BETWEEN 3 AND 255),
  format_version text NOT NULL DEFAULT '1.0' CHECK (char_length(trim(format_version)) BETWEEN 1 AND 32),
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
  byte_size integer NOT NULL CHECK (byte_size >= 0),
  archive_bytes bytea NULL,
  manifest_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  download_token_hash text NULL CHECK (download_token_hash IS NULL OR download_token_hash ~ '^[a-f0-9]{64}$'),
  token_expires_at timestamptz NULL,
  purge_at timestamptz NOT NULL,
  purged_at timestamptz NULL,
  download_count integer NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  last_downloaded_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT export_artifacts_job_fk
    FOREIGN KEY (restaurant_id, job_id)
    REFERENCES migration_jobs (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT export_artifacts_tenant_job_unique UNIQUE (restaurant_id, job_id)
);

CREATE INDEX IF NOT EXISTS export_artifacts_tenant_purge_idx
  ON export_artifacts (restaurant_id, purge_at);

-- 7. Journal d'audit de portabilité (STRICTEMENT APPEND-ONLY pour ros_app : REVOKE UPDATE, DELETE)
CREATE TABLE IF NOT EXISTS migration_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  job_id uuid NULL,
  actor_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (char_length(trim(action)) BETWEEN 2 AND 80),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  details_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT mae_job_fk
    FOREIGN KEY (restaurant_id, job_id)
    REFERENCES migration_jobs (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS migration_audit_events_tenant_occurred_idx
  ON migration_audit_events (restaurant_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS migration_audit_events_tenant_job_idx
  ON migration_audit_events (restaurant_id, job_id, occurred_at ASC)
  WHERE job_id IS NOT NULL;

-- 8. Droits minimaux pour ros_app
GRANT SELECT, INSERT, UPDATE ON TABLE migration_jobs, export_artifacts TO ros_app;
REVOKE DELETE ON TABLE migration_jobs, export_artifacts FROM ros_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE import_mappings, import_rows TO ros_app;

GRANT SELECT, INSERT ON TABLE external_record_links TO ros_app;
REVOKE UPDATE, DELETE ON TABLE external_record_links FROM ros_app;

REVOKE UPDATE, DELETE ON TABLE migration_audit_events FROM ros_app;
GRANT SELECT, INSERT ON TABLE migration_audit_events TO ros_app;

-- 9. FORCE ROW LEVEL SECURITY strict par tenant sur TOUTES les tables L11
ALTER TABLE migration_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS migration_jobs_rls_policy ON migration_jobs;
CREATE POLICY migration_jobs_rls_policy ON migration_jobs
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE import_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_mappings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS import_mappings_rls_policy ON import_mappings;
CREATE POLICY import_mappings_rls_policy ON import_mappings
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS import_rows_rls_policy ON import_rows;
CREATE POLICY import_rows_rls_policy ON import_rows
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE external_record_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_record_links FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS external_record_links_rls_policy ON external_record_links;
CREATE POLICY external_record_links_rls_policy ON external_record_links
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE export_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE export_artifacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS export_artifacts_rls_policy ON export_artifacts;
CREATE POLICY export_artifacts_rls_policy ON export_artifacts
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE migration_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_audit_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS migration_audit_events_rls_policy ON migration_audit_events;
CREATE POLICY migration_audit_events_rls_policy ON migration_audit_events
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
