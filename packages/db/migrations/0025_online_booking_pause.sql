-- ==============================================================================
-- Migration 0025 — Ergonomie Coup de Feu (Stop-Booking 1-tap) :
--   Permet au maître d'hôtel / gérant de suspendre temporairement les nouvelles
--   réservations en ligne (30 min, 1 h ou fin de service) en 1 clic depuis
--   /app/service, tout en laissant actifs les passages Walk-in et la gestion salle.
--   - Isolation stricte `FORCE ROW LEVEL SECURITY` (`restaurants_rls_policy`).
-- Exécutée exclusivement sous le rôle `ros_migrator`.
-- ==============================================================================

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS online_booking_paused_until timestamptz NULL,
  ADD COLUMN IF NOT EXISTS online_booking_pause_reason text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_online_booking_pause_reason_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_online_booking_pause_reason_check
      CHECK (
        online_booking_pause_reason IS NULL
        OR char_length(trim(online_booking_pause_reason)) <= 160
      );
  END IF;
END $$;
