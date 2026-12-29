-- ==============================================================================
-- Migration 0023 — Vague 5 (Parité EatNow Web & API — Briques A1 à A5) :
--   A1. Campagnes Marketing CRM multi-canal (Email, SMS, WhatsApp)
--       (`crm_campaigns`, `crm_campaign_deliveries`)
--   A2. Canal SMS transactionnel & fallback BYOK + plafond mensuel anti-abus
--       (colonnes `sms_*` sur `restaurants` + `sms_usage_monthly`)
--   A3. Day-Pass, Beach Clubs, Piscines & Salons VIP avec Minimum Spend & QR Pass
--       (`daypass_offers`, `daypass_bookings`)
--   A4. Carte Bancaire Visa/Mastercard & Empreinte CB anti no-show (0 débité sauf no-show)
--       (colonnes `card_*` sur `restaurants` + extension `reservation_deposits` :
--        `payment_method = 'card'`, `state = 'authorized_hold'`)
--   A5. Ticket moyen / Dépenses CRM en FCFA & Connecteur Webhook Caisse (POS)
--       (colonnes `pos_*` sur `restaurants` + `pos_transactions`)
--   - Isolation stricte `FORCE ROW LEVEL SECURITY` (`app.tenant_id`) sur 100 %
--     des nouvelles tables pour le rôle applicatif `ros_app`.
-- Exécutée exclusivement sous le rôle `ros_migrator`.
-- ==============================================================================

-- 1. Colonnes SMS (A2), Carte Bancaire / Empreinte CB (A4) & Webhook POS (A5) sur `restaurants`
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS sms_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sms_provider text NOT NULL DEFAULT 'simulator',
  ADD COLUMN IF NOT EXISTS sms_sender_id text NULL,
  ADD COLUMN IF NOT EXISTS sms_api_url text NULL,
  ADD COLUMN IF NOT EXISTS sms_api_key_enc text NULL,
  ADD COLUMN IF NOT EXISTS sms_monthly_cap integer NOT NULL DEFAULT 300,
  ADD COLUMN IF NOT EXISTS card_payments_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS card_hold_only_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS card_provider text NOT NULL DEFAULT 'simulator',
  ADD COLUMN IF NOT EXISTS card_api_base_url text NULL,
  ADD COLUMN IF NOT EXISTS card_public_key text NULL,
  ADD COLUMN IF NOT EXISTS card_secret_key_enc text NULL,
  ADD COLUMN IF NOT EXISTS card_webhook_secret_enc text NULL,
  ADD COLUMN IF NOT EXISTS pos_provider_label text NULL,
  ADD COLUMN IF NOT EXISTS pos_webhook_secret_enc text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_sms_provider_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_sms_provider_check
      CHECK (sms_provider IN ('simulator', 'http_byok'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_sms_monthly_cap_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_sms_monthly_cap_check
      CHECK (sms_monthly_cap BETWEEN 20 AND 50000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_card_provider_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_card_provider_check
      CHECK (card_provider IN ('simulator', 'paystack_byok', 'stripe_byok'));
  END IF;
END $$;

-- 2. Extension idempotente des CHECK sur `reservation_deposits` pour Carte CB & Empreinte (`authorized_hold`)
DO $$
DECLARE
  r record;
BEGIN
  IF to_regclass('public.reservation_deposits') IS NOT NULL THEN
    FOR r IN
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      WHERE t.relname = 'reservation_deposits'
        AND c.contype = 'c'
        AND (
          pg_get_constraintdef(c.oid) ILIKE '%payment_method%'
          OR pg_get_constraintdef(c.oid) ILIKE '%provider%'
          OR pg_get_constraintdef(c.oid) ILIKE '%state%'
        )
    LOOP
      EXECUTE format('ALTER TABLE reservation_deposits DROP CONSTRAINT IF EXISTS %I', r.conname);
    END LOOP;

    ALTER TABLE reservation_deposits
      ADD CONSTRAINT reservation_deposits_payment_method_check
      CHECK (payment_method IN ('wave', 'orange', 'mtn', 'moov', 'djamo', 'card'));

    ALTER TABLE reservation_deposits
      ADD CONSTRAINT reservation_deposits_provider_check
      CHECK (
        provider IN (
          'jeko_simulator',
          'jeko',
          'card_simulator',
          'paystack',
          'stripe'
        )
        AND (
          provider_ref IS NULL
          OR char_length(trim(provider_ref)) BETWEEN 2 AND 180
        )
      );

    ALTER TABLE reservation_deposits
      ADD CONSTRAINT reservation_deposits_state_check
      CHECK (
        state IN (
          'pending',
          'authorized_hold',
          'paid',
          'failed',
          'expired',
          'refunded',
          'waived'
        )
      );
  END IF;
END $$;

-- 3. Compteur mensuel SMS anti-dépassement (`sms_usage_monthly`)
CREATE TABLE IF NOT EXISTS sms_usage_monthly (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  month_key text NOT NULL CHECK (month_key ~ '^\d{4}-\d{2}$'),
  outbound_count integer NOT NULL DEFAULT 0 CHECK (outbound_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, month_key)
);

-- 4. Campagnes Marketing CRM (`crm_campaigns` & `crm_campaign_deliveries`)
CREATE TABLE IF NOT EXISTS crm_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 160),
  channel text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  segment_filter text NOT NULL DEFAULT 'all' CHECK (
    segment_filter IN (
      'all',
      'vip',
      'regular',
      'anniversary',
      'corporate',
      'inactive_60d'
    )
  ),
  subject text NULL CHECK (subject IS NULL OR char_length(trim(subject)) <= 180),
  body_text text NOT NULL CHECK (char_length(trim(body_text)) BETWEEN 5 AND 2000),
  cta_url text NULL CHECK (cta_url IS NULL OR char_length(trim(cta_url)) <= 500),
  state text NOT NULL DEFAULT 'completed' CHECK (
    state IN ('draft', 'sending', 'completed', 'failed')
  ),
  targeted_count integer NOT NULL DEFAULT 0 CHECK (targeted_count >= 0),
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  created_by_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  sent_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_campaigns_tenant_id_unique UNIQUE (restaurant_id, id)
);

CREATE INDEX IF NOT EXISTS crm_campaigns_tenant_created_idx
  ON crm_campaigns (restaurant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS crm_campaign_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL,
  customer_id uuid NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  recipient_masked text NOT NULL CHECK (char_length(trim(recipient_masked)) BETWEEN 2 AND 160),
  delivery_state text NOT NULL CHECK (
    delivery_state IN ('sent', 'simulated', 'skipped_quota', 'failed')
  ),
  provider_ref text NULL CHECK (provider_ref IS NULL OR char_length(trim(provider_ref)) <= 180),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_campaign_deliveries_campaign_fk
    FOREIGN KEY (restaurant_id, campaign_id)
    REFERENCES crm_campaigns (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT crm_campaign_deliveries_customer_fk
    FOREIGN KEY (restaurant_id, customer_id)
    REFERENCES customers (restaurant_id, id)
    ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS crm_campaign_deliveries_tenant_camp_idx
  ON crm_campaign_deliveries (restaurant_id, campaign_id, created_at ASC);

-- 5. Day-Pass, Beach Clubs, Piscines & Salons VIP (`daypass_offers` & `daypass_bookings`)
CREATE TABLE IF NOT EXISTS daypass_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  title_fr text NOT NULL CHECK (char_length(trim(title_fr)) BETWEEN 2 AND 160),
  title_en text NULL CHECK (title_en IS NULL OR char_length(trim(title_en)) <= 160),
  description_fr text NULL CHECK (description_fr IS NULL OR char_length(description_fr) <= 600),
  description_en text NULL CHECK (description_en IS NULL OR char_length(description_en) <= 600),
  kind text NOT NULL DEFAULT 'daybed' CHECK (
    kind IN ('sunbed', 'daybed', 'cabana', 'vip_lounge', 'pool_pass')
  ),
  daily_units smallint NOT NULL DEFAULT 5 CHECK (daily_units BETWEEN 1 AND 500),
  max_guests_per_unit smallint NOT NULL DEFAULT 2 CHECK (max_guests_per_unit BETWEEN 1 AND 50),
  pass_price_xof integer NOT NULL DEFAULT 0 CHECK (pass_price_xof BETWEEN 0 AND 5000000),
  minimum_spend_xof integer NOT NULL DEFAULT 0 CHECK (minimum_spend_xof BETWEEN 0 AND 10000000),
  check_in_time text NOT NULL DEFAULT '10:00' CHECK (check_in_time ~ '^\d{2}:\d{2}$'),
  check_out_time text NOT NULL DEFAULT '18:00' CHECK (check_out_time ~ '^\d{2}:\d{2}$'),
  prepayment_required boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  sort_order smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daypass_offers_tenant_id_unique UNIQUE (restaurant_id, id)
);

CREATE INDEX IF NOT EXISTS daypass_offers_tenant_active_sort_idx
  ON daypass_offers (restaurant_id, is_active, sort_order ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS daypass_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  offer_id uuid NOT NULL,
  reservation_id uuid NOT NULL UNIQUE,
  pass_code text NOT NULL UNIQUE CHECK (pass_code ~ '^PASS-[A-Z0-9]{6,14}$'),
  booking_date date NOT NULL,
  units_count smallint NOT NULL DEFAULT 1 CHECK (units_count BETWEEN 1 AND 50),
  guests_count smallint NOT NULL DEFAULT 2 CHECK (guests_count BETWEEN 1 AND 200),
  unit_pass_price_xof integer NOT NULL DEFAULT 0 CHECK (unit_pass_price_xof >= 0),
  unit_minimum_spend_xof integer NOT NULL DEFAULT 0 CHECK (unit_minimum_spend_xof >= 0),
  total_guarantee_xof integer NOT NULL DEFAULT 0 CHECK (total_guarantee_xof >= 0),
  pass_state text NOT NULL DEFAULT 'valid' CHECK (
    pass_state IN ('pending_payment', 'valid', 'checked_in', 'canceled')
  ),
  checked_in_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daypass_bookings_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT daypass_bookings_offer_fk
    FOREIGN KEY (restaurant_id, offer_id)
    REFERENCES daypass_offers (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT daypass_bookings_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS daypass_bookings_tenant_date_offer_idx
  ON daypass_bookings (restaurant_id, booking_date ASC, offer_id, pass_state);

CREATE INDEX IF NOT EXISTS daypass_bookings_tenant_pass_code_idx
  ON daypass_bookings (restaurant_id, pass_code);

-- 6. Transactions d'additions & Connecteur Caisse POS (`pos_transactions`)
CREATE TABLE IF NOT EXISTS pos_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NULL,
  customer_id uuid NULL,
  external_ticket_ref text NULL CHECK (
    external_ticket_ref IS NULL OR char_length(trim(external_ticket_ref)) BETWEEN 1 AND 160
  ),
  table_label text NULL CHECK (table_label IS NULL OR char_length(trim(table_label)) <= 40),
  amount_xof integer NOT NULL CHECK (amount_xof BETWEEN 0 AND 100000000),
  payment_channel text NOT NULL DEFAULT 'mixed' CHECK (
    payment_channel IN ('cash', 'mobile_money', 'card', 'mixed')
  ),
  source text NOT NULL DEFAULT 'staff_close' CHECK (
    source IN ('staff_close', 'pos_webhook')
  ),
  notes_redacted text NULL CHECK (notes_redacted IS NULL OR char_length(notes_redacted) <= 250),
  closed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pos_transactions_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT pos_transactions_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE SET NULL,
  CONSTRAINT pos_transactions_customer_fk
    FOREIGN KEY (restaurant_id, customer_id)
    REFERENCES customers (restaurant_id, id)
    ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS pos_transactions_external_dedup_idx
  ON pos_transactions (restaurant_id, external_ticket_ref)
  WHERE external_ticket_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS pos_transactions_tenant_customer_idx
  ON pos_transactions (restaurant_id, customer_id, closed_at DESC);

CREATE INDEX IF NOT EXISTS pos_transactions_tenant_res_idx
  ON pos_transactions (restaurant_id, reservation_id);

-- 7. Privilèges `ros_app` & `FORCE ROW LEVEL SECURITY` sur les 6 nouvelles tables
GRANT SELECT, INSERT, UPDATE ON TABLE sms_usage_monthly TO ros_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  crm_campaigns,
  crm_campaign_deliveries,
  daypass_offers,
  daypass_bookings,
  pos_transactions
TO ros_app;

ALTER TABLE sms_usage_monthly ENABLE ROW LEVEL SECURITY;
ALTER TABLE sms_usage_monthly FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sms_usage_monthly_tenant_policy ON sms_usage_monthly;
CREATE POLICY sms_usage_monthly_tenant_policy ON sms_usage_monthly
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE crm_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_campaigns FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS crm_campaigns_tenant_policy ON crm_campaigns;
CREATE POLICY crm_campaigns_tenant_policy ON crm_campaigns
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE crm_campaign_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_campaign_deliveries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS crm_campaign_deliveries_tenant_policy ON crm_campaign_deliveries;
CREATE POLICY crm_campaign_deliveries_tenant_policy ON crm_campaign_deliveries
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE daypass_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE daypass_offers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS daypass_offers_tenant_policy ON daypass_offers;
CREATE POLICY daypass_offers_tenant_policy ON daypass_offers
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE daypass_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE daypass_bookings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS daypass_bookings_tenant_policy ON daypass_bookings;
CREATE POLICY daypass_bookings_tenant_policy ON daypass_bookings
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE pos_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_transactions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pos_transactions_tenant_policy ON pos_transactions;
CREATE POLICY pos_transactions_tenant_policy ON pos_transactions
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
