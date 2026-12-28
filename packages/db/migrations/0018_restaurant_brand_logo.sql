-- ==============================================================================
-- Migration 0018 — Logo personnalisé par établissement (Starter, Pro & Premium)
--   - Ajoute le stockage binaire borné (<= 512 Ko, PNG / JPEG / WebP uniquement)
--     directement sur `restaurants` (compatible PostgreSQL local, Neon et
--     Cloudflare Workers sans bucket R2 requis).
--   - Protégé automatiquement par les politiques FORCE ROW LEVEL SECURITY
--     existantes sur `restaurants` (`app.tenant_id`, `app.user_id`,
--     `app.public_restaurant_slug`).
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS logo_bytes BYTEA,
  ADD COLUMN IF NOT EXISTS logo_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS logo_updated_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_logo_mime_type_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_logo_mime_type_check
      CHECK (
        logo_mime_type IS NULL
        OR logo_mime_type IN ('image/png', 'image/jpeg', 'image/webp')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_logo_size_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_logo_size_check
      CHECK (logo_bytes IS NULL OR octet_length(logo_bytes) <= 524288);
  END IF;
END $$;
