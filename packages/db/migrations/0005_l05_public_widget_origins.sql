-- ==============================================================================
-- Migration 0005 — Lot 5 (L05) : Origines autorisées du widget & description publique
--   - widget_allowed_origins : liste blanche stricte d'origines autorisées pour
--     CSP frame-ancestors et CORS widget (Pro & Premium uniquement, DEC-009).
--   - public_description : texte court affiché sur /r/{slug} et /widget/{slug}.
--   - Aucune modification des politiques FORCE ROW LEVEL SECURITY existantes.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS widget_allowed_origins text[] NOT NULL DEFAULT '{}'::text[]
    CHECK (cardinality(widget_allowed_origins) <= 20);

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS public_description text NULL
    CHECK (public_description IS NULL OR char_length(trim(public_description)) <= 400);
