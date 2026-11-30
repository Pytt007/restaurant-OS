-- ==============================================================================
-- Migration 0014 — UX-02 : Versionnement de la disposition par zone et
--                  dimensions de plan adaptées à chaque zone (Pro & Premium)
--   - Extension non destructive de `zones` :
--       * `layout_version` (integer >= 1, défaut 1) : version optimiste de la
--         disposition graphique de la zone (tables + éléments décoratifs).
--       * `plan_width` / `plan_height` (unités du repère SVG, défaut 1000 × 620) :
--         dimensions propres à chaque zone, remplaçant le repère fixe unique.
--   - Triggers AFTER ROW sur `dining_tables` et `zone_floor_elements` :
--       toute écriture (création, modification, suppression, changement de zone)
--       incrémente `zones.layout_version` de la ou des zones concernées, quel que
--       soit le chemin d'écriture (éditeur 2D, réglages avancés, import CSV,
--       moteur de changement de formule). Aucune modification concurrente ne peut
--       donc être écrasée silencieusement par un enregistrement d'éditeur basé sur
--       une version périmée.
--   - Fonction SECURITY INVOKER : l'UPDATE reste soumis à FORCE ROW LEVEL SECURITY
--     (`app.tenant_id`) ; hors contexte tenant, l'incrément est simplement ignoré.
--   - Aucune donnée existante supprimée ni réécrite (hors valeurs par défaut).
-- ==============================================================================

ALTER TABLE zones
  ADD COLUMN IF NOT EXISTS layout_version integer NOT NULL DEFAULT 1
    CHECK (layout_version >= 1);

ALTER TABLE zones
  ADD COLUMN IF NOT EXISTS plan_width integer NOT NULL DEFAULT 1000
    CHECK (plan_width BETWEEN 400 AND 5000);

ALTER TABLE zones
  ADD COLUMN IF NOT EXISTS plan_height integer NOT NULL DEFAULT 620
    CHECK (plan_height BETWEEN 300 AND 5000);

CREATE OR REPLACE FUNCTION ros_bump_zone_layout_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tx text := txid_current()::text;
  v_key_new text;
  v_key_old text;
BEGIN
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
    v_key_new := 'app.zlv_' || replace(NEW.zone_id::text, '-', '');
    IF COALESCE(current_setting(v_key_new, true), '') <> v_tx THEN
      PERFORM set_config(v_key_new, v_tx, true);
      UPDATE zones
         SET layout_version = layout_version + 1,
             updated_at = now()
       WHERE restaurant_id = NEW.restaurant_id
         AND id = NEW.zone_id;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.zone_id IS DISTINCT FROM NEW.zone_id) THEN
    v_key_old := 'app.zlv_' || replace(OLD.zone_id::text, '-', '');
    IF COALESCE(current_setting(v_key_old, true), '') <> v_tx THEN
      PERFORM set_config(v_key_old, v_tx, true);
      UPDATE zones
         SET layout_version = layout_version + 1,
             updated_at = now()
       WHERE restaurant_id = OLD.restaurant_id
         AND id = OLD.zone_id;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION ros_bump_zone_layout_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ros_bump_zone_layout_version() TO ros_app;

DROP TRIGGER IF EXISTS dining_tables_bump_zone_layout_version ON dining_tables;
CREATE TRIGGER dining_tables_bump_zone_layout_version
  AFTER INSERT OR UPDATE OR DELETE ON dining_tables
  FOR EACH ROW
  EXECUTE FUNCTION ros_bump_zone_layout_version();

DROP TRIGGER IF EXISTS zone_floor_elements_bump_zone_layout_version ON zone_floor_elements;
CREATE TRIGGER zone_floor_elements_bump_zone_layout_version
  AFTER INSERT OR UPDATE OR DELETE ON zone_floor_elements
  FOR EACH ROW
  EXECUTE FUNCTION ros_bump_zone_layout_version();
