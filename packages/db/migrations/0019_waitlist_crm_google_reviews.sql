-- ==============================================================================
-- Migration 0019 — Vague 1 : Liste d'attente intelligente (Waitlist),
--                  CRM enrichi (tags VIP/habitué/no-show & allergies),
--                  et Relance automatique d'avis Google post-visite.
--   - customers : tags text[], dietary_notes text
--   - restaurants : google_review_url, google_review_enabled, google_review_delay_hours
--   - waitlist_entries : table multi-tenant sous FORCE ROW LEVEL SECURITY
--   - notification_outbox : extension idempotente des CHECK event_type & entity_type
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. CRM enrichi sur `customers`
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS dietary_notes text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'customers_tags_allowed_check'
  ) THEN
    ALTER TABLE customers
      ADD CONSTRAINT customers_tags_allowed_check
      CHECK (
        cardinality(tags) <= 10
        AND tags <@ ARRAY['vip', 'regular', 'allergies', 'anniversary', 'corporate', 'watch_no_show']::text[]
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'customers_dietary_notes_len_check'
  ) THEN
    ALTER TABLE customers
      ADD CONSTRAINT customers_dietary_notes_len_check
      CHECK (dietary_notes IS NULL OR char_length(dietary_notes) <= 300);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS customers_tenant_tags_gin_idx
  ON customers USING gin (tags);

-- 2. Relance automatique d'avis Google sur `restaurants`
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS google_review_url text NULL,
  ADD COLUMN IF NOT EXISTS google_review_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS google_review_delay_hours smallint NOT NULL DEFAULT 2;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_google_review_url_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_google_review_url_check
      CHECK (
        google_review_url IS NULL
        OR (
          char_length(trim(google_review_url)) BETWEEN 10 AND 500
          AND google_review_url ~* '^https://'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_google_review_delay_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_google_review_delay_check
      CHECK (google_review_delay_hours IN (0, 1, 2, 4, 24));
  END IF;
END $$;

-- 3. Table `waitlist_entries` (isolation stricte par app.tenant_id + FORCE RLS)
CREATE TABLE IF NOT EXISTS waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  public_reference text NOT NULL CHECK (public_reference ~ '^WL-[A-Z0-9]{6,12}$'),
  requested_date date NOT NULL,
  preferred_service_name text NULL CHECK (
    preferred_service_name IS NULL OR char_length(trim(preferred_service_name)) <= 80
  ),
  preferred_time_label text NULL CHECK (
    preferred_time_label IS NULL OR char_length(trim(preferred_time_label)) <= 40
  ),
  party_size integer NOT NULL CHECK (party_size BETWEEN 1 AND 50),
  guest_name text NOT NULL CHECK (char_length(trim(guest_name)) BETWEEN 1 AND 120),
  guest_phone_e164 text NULL CHECK (
    guest_phone_e164 IS NULL OR guest_phone_e164 ~ '^\+[1-9][0-9]{6,15}$'
  ),
  guest_email text NULL CHECK (
    guest_email IS NULL OR char_length(trim(guest_email)) BETWEEN 3 AND 254
  ),
  notes_redacted text NULL CHECK (
    notes_redacted IS NULL OR char_length(notes_redacted) <= 400
  ),
  locale text NOT NULL DEFAULT 'fr' CHECK (locale IN ('fr', 'en')),
  source text NOT NULL DEFAULT 'public' CHECK (source IN ('public', 'widget', 'staff')),
  state text NOT NULL DEFAULT 'waiting' CHECK (
    state IN ('waiting', 'notified', 'converted', 'canceled', 'expired')
  ),
  converted_reservation_id uuid NULL,
  notified_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waitlist_entries_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT waitlist_entries_public_ref_unique UNIQUE (restaurant_id, public_reference),
  CONSTRAINT waitlist_entries_contact_required CHECK (
    guest_phone_e164 IS NOT NULL OR guest_email IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS waitlist_entries_tenant_date_state_idx
  ON waitlist_entries (restaurant_id, requested_date ASC, state, created_at ASC);

CREATE INDEX IF NOT EXISTS waitlist_entries_tenant_state_created_idx
  ON waitlist_entries (restaurant_id, state, created_at ASC);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE waitlist_entries TO ros_app;

ALTER TABLE waitlist_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE waitlist_entries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS waitlist_entries_tenant_policy ON waitlist_entries;
CREATE POLICY waitlist_entries_tenant_policy ON waitlist_entries
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- 4. Extension idempotente des CHECK event_type et entity_type sur `notification_outbox`
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'notification_outbox'
      AND c.contype = 'c'
      AND (
        pg_get_constraintdef(c.oid) ILIKE '%event_type%'
        OR pg_get_constraintdef(c.oid) ILIKE '%entity_type%'
      )
  LOOP
    EXECUTE format('ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  ALTER TABLE notification_outbox
    ADD CONSTRAINT notification_outbox_event_type_check
    CHECK (
      event_type IN (
        'reservation_pending',
        'reservation_confirmed',
        'reservation_rejected',
        'reservation_expired',
        'reservation_canceled',
        'reservation_modified',
        'reservation_reminder',
        'member_invitation',
        'ownership_transfer_requested',
        'ownership_transfer_accepted',
        'ownership_transfer_revoked',
        'ownership_transfer_expired',
        'subscription_trial_ending',
        'subscription_grace_started',
        'subscription_restricted',
        'subscription_renewed',
        'waitlist_joined',
        'waitlist_notified',
        'google_review_request'
      )
    );

  ALTER TABLE notification_outbox
    ADD CONSTRAINT notification_outbox_entity_type_check
    CHECK (
      entity_type IN (
        'reservation',
        'invitation',
        'ownership_transfer',
        'subscription',
        'reminder_intent',
        'waitlist_entry'
      )
    );
END $$;
