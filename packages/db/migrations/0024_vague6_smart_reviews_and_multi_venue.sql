-- ==============================================================================
-- Migration 0024 — Vague 6 (Parité 100 % EatNow Web) :
--   1. Filtre intelligent de satisfaction post-visite (1 à 5 ★) avant Google Maps
--      & Gestion des avis clients avec réponses assistées par IA
--      (colonnes `review_filter_*` sur `restaurants` + table `guest_feedback_reviews`)
--   2. Index analytiques pour le Dashboard consolidé Multi-établissements (Groupe & Hôtels)
--   - Isolation stricte `FORCE ROW LEVEL SECURITY` (`app.tenant_id`) pour `ros_app`.
-- Exécutée exclusivement sous le rôle `ros_migrator`.
-- ==============================================================================

-- 1. Colonnes de configuration du filtre intelligent d'avis sur `restaurants`
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS review_filter_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS review_filter_min_stars integer NOT NULL DEFAULT 4;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_review_filter_min_stars_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_review_filter_min_stars_check
      CHECK (review_filter_min_stars IN (4, 5));
  END IF;
END $$;

-- 2. Table des avis & retours de satisfaction post-visite (`guest_feedback_reviews`)
CREATE TABLE IF NOT EXISTS guest_feedback_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NULL,
  customer_id uuid NULL,
  reservation_reference text NULL CHECK (
    reservation_reference IS NULL OR char_length(trim(reservation_reference)) BETWEEN 4 AND 32
  ),
  guest_name text NOT NULL CHECK (char_length(trim(guest_name)) BETWEEN 1 AND 120),
  guest_email text NULL CHECK (guest_email IS NULL OR char_length(trim(guest_email)) <= 254),
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  food_rating integer NULL CHECK (food_rating IS NULL OR food_rating BETWEEN 1 AND 5),
  service_rating integer NULL CHECK (service_rating IS NULL OR service_rating BETWEEN 1 AND 5),
  ambiance_rating integer NULL CHECK (ambiance_rating IS NULL OR ambiance_rating BETWEEN 1 AND 5),
  comment text NULL CHECK (comment IS NULL OR char_length(trim(comment)) <= 2000),
  redirected_to_google boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'new' CHECK (
    status IN ('new', 'acknowledged', 'replied', 'resolved')
  ),
  ai_draft_reply text NULL CHECK (ai_draft_reply IS NULL OR char_length(ai_draft_reply) <= 2500),
  staff_reply text NULL CHECK (staff_reply IS NULL OR char_length(staff_reply) <= 2500),
  replied_by_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  replied_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT guest_feedback_reviews_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT guest_feedback_reviews_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE SET NULL (reservation_id),
  CONSTRAINT guest_feedback_reviews_customer_fk
    FOREIGN KEY (restaurant_id, customer_id)
    REFERENCES customers (restaurant_id, id)
    ON DELETE SET NULL (customer_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS guest_feedback_reviews_unique_res_idx
  ON guest_feedback_reviews (restaurant_id, reservation_id)
  WHERE reservation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS guest_feedback_reviews_tenant_created_idx
  ON guest_feedback_reviews (restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS guest_feedback_reviews_tenant_rating_status_idx
  ON guest_feedback_reviews (restaurant_id, rating ASC, status, created_at DESC);

-- 3. Privilèges `ros_app` & `FORCE ROW LEVEL SECURITY`
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE guest_feedback_reviews TO ros_app;

ALTER TABLE guest_feedback_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE guest_feedback_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS guest_feedback_reviews_tenant_policy ON guest_feedback_reviews;
CREATE POLICY guest_feedback_reviews_tenant_policy ON guest_feedback_reviews
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
