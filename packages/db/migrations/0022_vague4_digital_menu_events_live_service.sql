-- ==============================================================================
-- Migration 0022 — Vague 4 :
--   1. Menu digital QR, Rupture 1-clic & Pré-commande liée aux réservations
--      (menu_categories, menu_items, reservation_preorders + réglages restaurants)
--   2. Événements, Brunchs & Billetterie Mobile Money Jèko avec Billet QR
--      (restaurant_events, event_bookings)
--   3. Socle Mode Accueil & Salle « Live Service » ouvert à toutes les formules
--   - Isolation multi-tenant stricte `FORCE ROW LEVEL SECURITY` (`app.tenant_id`)
--     sur 100 % des nouvelles tables pour le rôle applicatif `ros_app`.
-- Exécutée exclusivement sous le rôle `ros_migrator`.
-- ==============================================================================

-- 1. Réglages Menu digital & Pré-commande sur `restaurants`
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS digital_menu_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS preorder_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS menu_highlight_note text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_menu_highlight_note_len_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_menu_highlight_note_len_check
      CHECK (menu_highlight_note IS NULL OR char_length(menu_highlight_note) <= 300);
  END IF;
END $$;

-- 2. Catégories de la carte digitale (`menu_categories`)
CREATE TABLE IF NOT EXISTS menu_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name_fr text NOT NULL CHECK (char_length(trim(name_fr)) BETWEEN 1 AND 120),
  name_en text NULL CHECK (name_en IS NULL OR char_length(trim(name_en)) <= 120),
  description_fr text NULL CHECK (description_fr IS NULL OR char_length(description_fr) <= 300),
  description_en text NULL CHECK (description_en IS NULL OR char_length(description_en) <= 300),
  sort_order smallint NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT menu_categories_tenant_id_unique UNIQUE (restaurant_id, id)
);

CREATE INDEX IF NOT EXISTS menu_categories_tenant_sort_idx
  ON menu_categories (restaurant_id, sort_order ASC, created_at ASC);

-- 3. Plats, boissons & spécialités (`menu_items`)
CREATE TABLE IF NOT EXISTS menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  category_id uuid NOT NULL,
  name_fr text NOT NULL CHECK (char_length(trim(name_fr)) BETWEEN 1 AND 140),
  name_en text NULL CHECK (name_en IS NULL OR char_length(trim(name_en)) <= 140),
  description_fr text NULL CHECK (description_fr IS NULL OR char_length(description_fr) <= 400),
  description_en text NULL CHECK (description_en IS NULL OR char_length(description_en) <= 400),
  price_xof integer NOT NULL CHECK (price_xof BETWEEN 0 AND 10000000),
  dietary_tags text[] NOT NULL DEFAULT '{}'::text[] CHECK (
    cardinality(dietary_tags) <= 8
    AND dietary_tags <@ ARRAY[
      'signature',
      'vegetarian',
      'vegan',
      'halal',
      'gluten_free',
      'spicy',
      'seafood',
      'popular'
    ]::text[]
  ),
  is_available boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  sort_order smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT menu_items_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT menu_items_category_fk
    FOREIGN KEY (restaurant_id, category_id)
    REFERENCES menu_categories (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS menu_items_tenant_cat_sort_idx
  ON menu_items (restaurant_id, category_id, sort_order ASC, created_at ASC);

-- 4. Lignes de pré-commande rattachées à une réservation (`reservation_preorders`)
CREATE TABLE IF NOT EXISTS reservation_preorders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  menu_item_id uuid NULL,
  item_name_snapshot text NOT NULL CHECK (char_length(trim(item_name_snapshot)) BETWEEN 1 AND 160),
  unit_price_xof integer NOT NULL CHECK (unit_price_xof BETWEEN 0 AND 10000000),
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  guest_note text NULL CHECK (guest_note IS NULL OR char_length(guest_note) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reservation_preorders_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT reservation_preorders_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT reservation_preorders_menu_item_fk
    FOREIGN KEY (restaurant_id, menu_item_id)
    REFERENCES menu_items (restaurant_id, id)
    ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS reservation_preorders_tenant_res_idx
  ON reservation_preorders (restaurant_id, reservation_id, created_at ASC);

-- 5. Événements, Brunchs & Soirées spéciales (`restaurant_events`)
CREATE TABLE IF NOT EXISTS restaurant_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$'),
  title_fr text NOT NULL CHECK (char_length(trim(title_fr)) BETWEEN 1 AND 160),
  title_en text NULL CHECK (title_en IS NULL OR char_length(trim(title_en)) <= 160),
  description_fr text NULL CHECK (description_fr IS NULL OR char_length(description_fr) <= 800),
  description_en text NULL CHECK (description_en IS NULL OR char_length(description_en) <= 800),
  category text NOT NULL DEFAULT 'brunch' CHECK (
    category IN ('brunch', 'live_music', 'tasting_menu', 'gala', 'afterwork', 'special')
  ),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  capacity_seats integer NOT NULL CHECK (capacity_seats BETWEEN 1 AND 2000),
  price_per_guest_xof integer NOT NULL DEFAULT 0 CHECK (price_per_guest_xof BETWEEN 0 AND 2000000),
  prepayment_required boolean NOT NULL DEFAULT true,
  dress_code text NULL CHECK (dress_code IS NULL OR char_length(trim(dress_code)) <= 120),
  is_published boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT restaurant_events_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT restaurant_events_slug_unique UNIQUE (restaurant_id, slug)
);

CREATE INDEX IF NOT EXISTS restaurant_events_tenant_starts_idx
  ON restaurant_events (restaurant_id, starts_at ASC, is_published);

-- 6. Billets & inscriptions événementielles liés aux réservations (`event_bookings`)
CREATE TABLE IF NOT EXISTS event_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  reservation_id uuid NOT NULL UNIQUE,
  ticket_code text NOT NULL UNIQUE CHECK (ticket_code ~ '^EVT-[A-Z0-9]{6,14}$'),
  seats_count smallint NOT NULL CHECK (seats_count BETWEEN 1 AND 50),
  unit_price_xof integer NOT NULL CHECK (unit_price_xof BETWEEN 0 AND 2000000),
  total_amount_xof integer NOT NULL CHECK (total_amount_xof BETWEEN 0 AND 100000000),
  ticket_state text NOT NULL DEFAULT 'valid' CHECK (
    ticket_state IN ('pending_payment', 'valid', 'checked_in', 'canceled')
  ),
  checked_in_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_bookings_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT event_bookings_event_fk
    FOREIGN KEY (restaurant_id, event_id)
    REFERENCES restaurant_events (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT event_bookings_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS event_bookings_tenant_event_state_idx
  ON event_bookings (restaurant_id, event_id, ticket_state, created_at DESC);

CREATE INDEX IF NOT EXISTS event_bookings_tenant_ticket_code_idx
  ON event_bookings (restaurant_id, ticket_code);

-- 7. Privilèges minimaux `ros_app` & `FORCE ROW LEVEL SECURITY` sur les 5 tables
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  menu_categories,
  menu_items,
  reservation_preorders,
  restaurant_events,
  event_bookings
TO ros_app;

ALTER TABLE menu_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_categories FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS menu_categories_tenant_policy ON menu_categories;
CREATE POLICY menu_categories_tenant_policy ON menu_categories
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS menu_items_tenant_policy ON menu_items;
CREATE POLICY menu_items_tenant_policy ON menu_items
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE reservation_preorders ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservation_preorders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reservation_preorders_tenant_policy ON reservation_preorders;
CREATE POLICY reservation_preorders_tenant_policy ON reservation_preorders
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE restaurant_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS restaurant_events_tenant_policy ON restaurant_events;
CREATE POLICY restaurant_events_tenant_policy ON restaurant_events
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE event_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_bookings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS event_bookings_tenant_policy ON event_bookings;
CREATE POLICY event_bookings_tenant_policy ON event_bookings
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
