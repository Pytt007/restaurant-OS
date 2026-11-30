-- ==============================================================================
-- Migration 0013 — UX-02 : Éditeur graphique de plan de salle 2D (Pro & Premium)
--   - Extension non destructive de `dining_tables` :
--       * `shape` ('square' | 'rectangle' | 'round', défaut 'rectangle')
--       * `is_locked` (boolean, verrouillage de position dans l'éditeur)
--   - Création de la table multi-tenant `zone_floor_elements` pour les éléments
--     architecturaux et de mobilier/décor non réservables :
--       * ('wall', 'partition', 'door', 'window', 'counter', 'bench', 'plant', 'lighting')
--   - FORCE ROW LEVEL SECURITY strict par tenant (`app.tenant_id`) et droits
--     minimaux `SELECT, INSERT, UPDATE, DELETE` pour `ros_app`.
-- ==============================================================================

ALTER TABLE dining_tables
  ADD COLUMN IF NOT EXISTS shape text NOT NULL DEFAULT 'rectangle'
    CHECK (shape IN ('square', 'rectangle', 'round'));

ALTER TABLE dining_tables
  ADD COLUMN IF NOT EXISTS is_locked boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS zone_floor_elements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  zone_id uuid NOT NULL,
  kind text NOT NULL CHECK (
    kind IN ('wall', 'partition', 'door', 'window', 'counter', 'bench', 'plant', 'lighting')
  ),
  label text NOT NULL CHECK (char_length(trim(label)) BETWEEN 1 AND 80),
  pos_x numeric(8,2) NOT NULL CHECK (pos_x >= 0 AND pos_x <= 5000),
  pos_y numeric(8,2) NOT NULL CHECK (pos_y >= 0 AND pos_y <= 5000),
  width numeric(8,2) NOT NULL CHECK (width >= 8 AND width <= 3000),
  height numeric(8,2) NOT NULL CHECK (height >= 8 AND height <= 3000),
  rotation numeric(6,2) NOT NULL DEFAULT 0 CHECK (rotation >= -360 AND rotation <= 360),
  is_locked boolean NOT NULL DEFAULT false,
  z_index integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT zone_floor_elements_zone_fk
    FOREIGN KEY (restaurant_id, zone_id)
    REFERENCES zones (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT zone_floor_elements_tenant_id_unique UNIQUE (restaurant_id, id)
);

CREATE INDEX IF NOT EXISTS zone_floor_elements_tenant_zone_idx
  ON zone_floor_elements (restaurant_id, zone_id, z_index);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE zone_floor_elements TO ros_app;

ALTER TABLE zone_floor_elements ENABLE ROW LEVEL SECURITY;
ALTER TABLE zone_floor_elements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS zone_floor_elements_rls_policy ON zone_floor_elements;
CREATE POLICY zone_floor_elements_rls_policy ON zone_floor_elements
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
