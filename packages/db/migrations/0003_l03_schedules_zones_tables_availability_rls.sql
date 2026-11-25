-- ==============================================================================
-- Migration 0003 — Lot 3 (L03) : Configuration opérationnelle des restaurants
--   - Services & horaires récurrents (passages à minuit supportés)
--   - Exceptions calendaires (fermeture ou horaires dérogatoires)
--   - Zones (limite Starter : 1 zone active)
--   - Tables (capacités min/max + coordonnées plan 2D Pro/Premium)
--   - Combinaisons explicites de tables (FK composées multi-tenant)
--   - Blocs d'occupation [début, fin) + EXCLUDE USING gist anti-chevauchement
--   - FORCE ROW LEVEL SECURITY sur toutes les nouvelles tables
-- Références : 03_Dictionnaire_PostgreSQL.md §B & §F, DEC-009, DEC-062, DEC-063, DEC-064
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Services et horaires hebdomadaires (0 = Dimanche .. 6 = Samedi)
--    Si local_end < local_start : service traversant minuit (clôture à J+1 local).
CREATE TABLE IF NOT EXISTS service_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  service_name text NOT NULL CHECK (char_length(trim(service_name)) BETWEEN 2 AND 80),
  local_start time NOT NULL,
  local_end time NOT NULL,
  duration_minutes integer NOT NULL DEFAULT 90 CHECK (duration_minutes IN (60, 90, 120, 150, 180)),
  slot_step_minutes integer NOT NULL DEFAULT 15 CHECK (slot_step_minutes = 15),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_schedules_nonzero_span CHECK (local_start <> local_end),
  CONSTRAINT service_schedules_tenant_id_unique UNIQUE (restaurant_id, id)
);

CREATE INDEX IF NOT EXISTS service_schedules_tenant_weekday_idx
  ON service_schedules (restaurant_id, weekday, is_active);

-- 2. Exceptions calendaires (prioritaires sur service_schedules — 03_Dictionnaire_PostgreSQL.md §B)
CREATE TABLE IF NOT EXISTS schedule_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  local_date date NOT NULL,
  service_id uuid NULL,
  closed boolean NOT NULL DEFAULT true,
  override_start time NULL,
  override_end time NULL,
  reason text NULL CHECK (reason IS NULL OR char_length(trim(reason)) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT schedule_exceptions_service_fk
    FOREIGN KEY (restaurant_id, service_id)
    REFERENCES service_schedules (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT schedule_exceptions_mode_check CHECK (
    (closed = true AND override_start IS NULL AND override_end IS NULL)
    OR (
      closed = false
      AND override_start IS NOT NULL
      AND override_end IS NOT NULL
      AND override_start <> override_end
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS schedule_exceptions_wholeday_unique
  ON schedule_exceptions (restaurant_id, local_date)
  WHERE service_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS schedule_exceptions_service_unique
  ON schedule_exceptions (restaurant_id, local_date, service_id)
  WHERE service_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS schedule_exceptions_tenant_date_idx
  ON schedule_exceptions (restaurant_id, local_date);

-- 3. Zones de salle (Starter = 1 zone active maximum ; Pro/Premium = multi-zones)
CREATE TABLE IF NOT EXISTS zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  name_normalized text NOT NULL CHECK (char_length(name_normalized) BETWEEN 2 AND 80),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT zones_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT zones_tenant_name_unique UNIQUE (restaurant_id, name_normalized)
);

CREATE INDEX IF NOT EXISTS zones_tenant_active_sort_idx
  ON zones (restaurant_id, is_active, sort_order, name);

-- 4. Tables de salle (capacités min/max + coordonnées 2D optionnelles Pro/Premium)
CREATE TABLE IF NOT EXISTS dining_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  zone_id uuid NOT NULL,
  label text NOT NULL CHECK (char_length(trim(label)) BETWEEN 1 AND 40),
  label_normalized text NOT NULL CHECK (char_length(label_normalized) BETWEEN 1 AND 40),
  min_capacity integer NOT NULL DEFAULT 1 CHECK (min_capacity BETWEEN 1 AND 100),
  max_capacity integer NOT NULL CHECK (max_capacity BETWEEN 1 AND 100 AND max_capacity >= min_capacity),
  is_active boolean NOT NULL DEFAULT true,
  pos_x numeric(8,2) NULL CHECK (pos_x IS NULL OR pos_x >= 0),
  pos_y numeric(8,2) NULL CHECK (pos_y IS NULL OR pos_y >= 0),
  width numeric(8,2) NULL CHECK (width IS NULL OR width > 0),
  height numeric(8,2) NULL CHECK (height IS NULL OR height > 0),
  rotation numeric(6,2) NULL CHECK (rotation IS NULL OR (rotation >= -360 AND rotation <= 360)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dining_tables_zone_fk
    FOREIGN KEY (restaurant_id, zone_id)
    REFERENCES zones (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT dining_tables_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT dining_tables_tenant_label_unique UNIQUE (restaurant_id, label_normalized)
);

CREATE INDEX IF NOT EXISTS dining_tables_tenant_zone_active_idx
  ON dining_tables (restaurant_id, zone_id, is_active);

-- 5. Combinaisons explicites de tables (DEC-063)
CREATE TABLE IF NOT EXISTS table_combinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  name_normalized text NOT NULL CHECK (char_length(name_normalized) BETWEEN 2 AND 80),
  min_capacity integer NOT NULL DEFAULT 2 CHECK (min_capacity BETWEEN 2 AND 200),
  total_capacity integer NOT NULL CHECK (total_capacity BETWEEN 2 AND 200 AND total_capacity >= min_capacity),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT table_combinations_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT table_combinations_tenant_name_unique UNIQUE (restaurant_id, name_normalized)
);

CREATE INDEX IF NOT EXISTS table_combinations_tenant_active_idx
  ON table_combinations (restaurant_id, is_active);

-- 6. Membres des combinaisons (FK composées garantissant le même restaurant_id)
CREATE TABLE IF NOT EXISTS table_combination_members (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  combination_id uuid NOT NULL,
  table_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (combination_id, table_id),
  CONSTRAINT tcm_combination_fk
    FOREIGN KEY (restaurant_id, combination_id)
    REFERENCES table_combinations (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT tcm_table_fk
    FOREIGN KEY (restaurant_id, table_id)
    REFERENCES dining_tables (restaurant_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS tcm_tenant_table_idx
  ON table_combination_members (restaurant_id, table_id);

-- 7. Blocs d'occupation [début, fin) avec contrainte d'exclusion GiST PostgreSQL
--    Prépare l'invariant anti-double-occupation du Lot 4 (DEC-063, DEC-064, RES-001, RES-002).
CREATE TABLE IF NOT EXISTS occupancy_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  table_id uuid NOT NULL,
  period tstzrange NOT NULL CHECK (
    NOT isempty(period)
    AND lower_inc(period)
    AND NOT upper_inc(period)
  ),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 2 AND 200),
  block_kind text NOT NULL DEFAULT 'manual_block'
    CHECK (block_kind IN ('manual_block', 'reservation_hold')),
  allocation_group_id uuid NULL,
  created_by_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT occupancy_blocks_table_fk
    FOREIGN KEY (restaurant_id, table_id)
    REFERENCES dining_tables (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT occupancy_blocks_no_overlap
    EXCLUDE USING gist (
      restaurant_id WITH =,
      table_id WITH =,
      period WITH &&
    )
    WHERE (active = true)
);

CREATE INDEX IF NOT EXISTS occupancy_blocks_tenant_active_idx
  ON occupancy_blocks (restaurant_id, active);

-- 8. Droits minimaux pour ros_app sur les tables L03
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  service_schedules,
  schedule_exceptions,
  zones,
  dining_tables,
  table_combinations,
  table_combination_members,
  occupancy_blocks
TO ros_app;

-- 9. Politique RLS lecture seule par slug public sur restaurants (pour GET /public/restaurants/{slug}/availability)
--    Ne permet AUCUNE écriture et ne révèle aucune table équipe/CRM/audit.
DROP POLICY IF EXISTS restaurants_public_slug_select_policy ON restaurants;
CREATE POLICY restaurants_public_slug_select_policy ON restaurants
  FOR SELECT
  USING (
    NULLIF(current_setting('app.public_restaurant_slug', true), '') IS NOT NULL
    AND slug = NULLIF(current_setting('app.public_restaurant_slug', true), '')
  );

-- 10. FORCE ROW LEVEL SECURITY strict par tenant sur toutes les tables L03
ALTER TABLE service_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_schedules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_schedules_rls_policy ON service_schedules;
CREATE POLICY service_schedules_rls_policy ON service_schedules
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE schedule_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_exceptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS schedule_exceptions_rls_policy ON schedule_exceptions;
CREATE POLICY schedule_exceptions_rls_policy ON schedule_exceptions
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE zones FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS zones_rls_policy ON zones;
CREATE POLICY zones_rls_policy ON zones
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE dining_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE dining_tables FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dining_tables_rls_policy ON dining_tables;
CREATE POLICY dining_tables_rls_policy ON dining_tables
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE table_combinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE table_combinations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS table_combinations_rls_policy ON table_combinations;
CREATE POLICY table_combinations_rls_policy ON table_combinations
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE table_combination_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE table_combination_members FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS table_combination_members_rls_policy ON table_combination_members;
CREATE POLICY table_combination_members_rls_policy ON table_combination_members
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE occupancy_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE occupancy_blocks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS occupancy_blocks_rls_policy ON occupancy_blocks;
CREATE POLICY occupancy_blocks_rls_policy ON occupancy_blocks
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
