-- ==============================================================================
-- Migration 0020 — Vague 2 : Acompte anti no-show par Mobile Money (Jèko)
--   - restaurants : politique d'acompte (seuil couverts, mode par convive/forfait,
--     montant XOF, délai d'annulation remboursable) + identifiants marchands Jèko
--     propres au restaurant chiffrés en AES-256-GCM (encaissement direct restaurant).
--   - reservation_deposits : suivi transactionnel des acomptes sous FORCE RLS
--     (app.tenant_id + app.deposit_webhook_ref pour la corrélation webhook Jèko).
--   - notification_outbox : ajout de l'événement 'deposit_paid' et entité 'reservation_deposit'.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Politique d'acompte & clés marchandes Jèko chiffrées sur `restaurants`
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS deposit_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deposit_min_party_size smallint NOT NULL DEFAULT 6,
  ADD COLUMN IF NOT EXISTS deposit_mode text NOT NULL DEFAULT 'per_guest',
  ADD COLUMN IF NOT EXISTS deposit_amount_xof integer NOT NULL DEFAULT 5000,
  ADD COLUMN IF NOT EXISTS deposit_refund_cutoff_hours smallint NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS deposit_jeko_store_id text NULL,
  ADD COLUMN IF NOT EXISTS deposit_jeko_api_key_id text NULL,
  ADD COLUMN IF NOT EXISTS deposit_jeko_api_key_enc text NULL,
  ADD COLUMN IF NOT EXISTS deposit_jeko_webhook_secret_enc text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_deposit_min_party_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_deposit_min_party_check
      CHECK (deposit_min_party_size BETWEEN 1 AND 50);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_deposit_mode_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_deposit_mode_check
      CHECK (deposit_mode IN ('per_guest', 'flat'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_deposit_amount_xof_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_deposit_amount_xof_check
      CHECK (deposit_amount_xof BETWEEN 500 AND 500000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_deposit_refund_cutoff_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_deposit_refund_cutoff_check
      CHECK (deposit_refund_cutoff_hours IN (0, 2, 6, 24, 48));
  END IF;
END $$;

-- 2. Table `reservation_deposits` (1 acompte logique par réservation, isolation stricte RLS)
CREATE TABLE IF NOT EXISTS reservation_deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL UNIQUE,
  deposit_reference text NOT NULL UNIQUE CHECK (deposit_reference ~ '^DEP-[A-Z0-9]{6,16}$'),
  amount_xof integer NOT NULL CHECK (amount_xof BETWEEN 500 AND 10000000),
  currency text NOT NULL DEFAULT 'XOF' CHECK (currency = 'XOF'),
  payment_method text NOT NULL DEFAULT 'wave' CHECK (
    payment_method IN ('wave', 'orange', 'mtn', 'moov', 'djamo')
  ),
  provider text NOT NULL CHECK (provider IN ('jeko_simulator', 'jeko')),
  provider_ref text NULL CHECK (
    provider_ref IS NULL OR char_length(trim(provider_ref)) BETWEEN 2 AND 180
  ),
  checkout_url text NULL CHECK (
    checkout_url IS NULL OR char_length(trim(checkout_url)) <= 1000
  ),
  state text NOT NULL DEFAULT 'pending' CHECK (
    state IN ('pending', 'paid', 'failed', 'expired', 'refunded', 'waived')
  ),
  last_webhook_event_id text NULL CHECK (
    last_webhook_event_id IS NULL OR char_length(trim(last_webhook_event_id)) <= 180
  ),
  paid_at timestamptz NULL,
  refunded_at timestamptz NULL,
  notes_redacted text NULL CHECK (
    notes_redacted IS NULL OR char_length(notes_redacted) <= 300
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reservation_deposits_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT reservation_deposits_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS reservation_deposits_tenant_state_idx
  ON reservation_deposits (restaurant_id, state, created_at DESC);

CREATE INDEX IF NOT EXISTS reservation_deposits_provider_ref_idx
  ON reservation_deposits (provider_ref)
  WHERE provider_ref IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON TABLE reservation_deposits TO ros_app;
REVOKE DELETE ON TABLE reservation_deposits FROM ros_app;

ALTER TABLE reservation_deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservation_deposits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reservation_deposits_rls_policy ON reservation_deposits;
CREATE POLICY reservation_deposits_rls_policy ON reservation_deposits
  USING (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.deposit_webhook_ref', true), '') IS NOT NULL
      AND (
        deposit_reference = NULLIF(current_setting('app.deposit_webhook_ref', true), '')
        OR provider_ref = NULLIF(current_setting('app.deposit_webhook_ref', true), '')
      )
    )
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- 3. Extension idempotente de `notification_outbox` pour `deposit_paid`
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
        'google_review_request',
        'deposit_paid'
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
        'waitlist_entry',
        'reservation_deposit'
      )
    );
END $$;
