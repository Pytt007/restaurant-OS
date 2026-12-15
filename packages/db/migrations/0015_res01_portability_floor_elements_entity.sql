-- ==============================================================================
-- Migration 0015 — RES-01 : Portabilité L11 des éléments décoratifs /
--                  architecturaux du plan de salle 2D (`zone_floor_elements`)
--   - Étend non destructivement les contraintes CHECK de L11 (`0010`) afin
--     d'autoriser l'entité d'import `zone_floor_elements` dans `migration_jobs`,
--     `import_mappings`, `import_rows` et le type `'floor_element'` dans
--     `external_record_links`.
--   - Zéro perte de données, zéro modification des politiques FORCE RLS.
-- ==============================================================================

ALTER TABLE migration_jobs
  DROP CONSTRAINT IF EXISTS migration_jobs_entity_kind_check;

ALTER TABLE migration_jobs
  ADD CONSTRAINT migration_jobs_entity_kind_check
  CHECK (
    entity_kind IS NULL
    OR entity_kind IN (
      'customers',
      'reservations_history',
      'reservations_future',
      'zones_tables',
      'schedules',
      'zone_floor_elements'
    )
  );

ALTER TABLE import_mappings
  DROP CONSTRAINT IF EXISTS import_mappings_entity_type_check;

ALTER TABLE import_mappings
  ADD CONSTRAINT import_mappings_entity_type_check
  CHECK (
    entity_type IN (
      'customers',
      'reservations_history',
      'reservations_future',
      'zones_tables',
      'schedules',
      'zone_floor_elements'
    )
  );

ALTER TABLE import_rows
  DROP CONSTRAINT IF EXISTS import_rows_entity_type_check;

ALTER TABLE import_rows
  ADD CONSTRAINT import_rows_entity_type_check
  CHECK (
    entity_type IN (
      'customers',
      'reservations_history',
      'reservations_future',
      'zones_tables',
      'schedules',
      'zone_floor_elements'
    )
  );

ALTER TABLE external_record_links
  DROP CONSTRAINT IF EXISTS external_record_links_entity_type_check;

ALTER TABLE external_record_links
  ADD CONSTRAINT external_record_links_entity_type_check
  CHECK (
    entity_type IN (
      'customer',
      'reservation',
      'zone',
      'table',
      'schedule',
      'floor_element'
    )
  );
