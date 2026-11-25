-- ==============================================================================
-- Migration 0009 — Lot 10 (L10) : Notifications, Outbox transactionnelle & Rappels uniques
--   - notification_outbox (UNIQUE(event_key), leasing lease_owner/lease_until,
--     state, attempts, due_at, stop_after_at, payload_redacted, FORCE RLS, REVOKE DELETE)
--   - reminder_intents (UNIQUE(reservation_id), due_at, state, provider_channel,
--     logical_key, FORCE RLS, REVOKE DELETE)
--   - notification_attempts (UNIQUE(outbox_id, attempt_number), attempt_number <= 3,
--     result_state, provider_ref, FORCE RLS, APPEND-ONLY REVOKE UPDATE, DELETE)
-- Références : 03_Dictionnaire_PostgreSQL.md §E & §F, 08_Paiement_notifications_et_taches.md §5-7 & §10,
--              09_Plan_de_tests_et_recette.md (NOTIF-001..007),
--              DEC-033, DEC-054, DEC-055, DEC-056, DEC-071, DEC-072, DEC-079, DEC-087.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Outbox transactionnelle des notifications sortantes (DEC-079, 08_Paiement §5)
CREATE TABLE IF NOT EXISTS notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  event_key text NOT NULL UNIQUE CHECK (char_length(trim(event_key)) BETWEEN 4 AND 180),
  event_type text NOT NULL CHECK (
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
      'subscription_renewed'
    )
  ),
  entity_type text NOT NULL CHECK (
    entity_type IN ('reservation', 'invitation', 'ownership_transfer', 'subscription', 'reminder_intent')
  ),
  entity_id uuid NOT NULL,
  channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'whatsapp')),
  recipient_address text NULL CHECK (
    recipient_address IS NULL OR char_length(trim(recipient_address)) BETWEEN 3 AND 254
  ),
  due_at timestamptz NOT NULL DEFAULT now(),
  stop_after_at timestamptz NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (
    state IN (
      'pending',
      'leased',
      'delivered',
      'retry_scheduled',
      'uncertain_reconcile',
      'failed_exhausted',
      'canceled',
      'dead_letter'
    )
  ),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 3),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 3),
  lease_owner text NULL CHECK (
    lease_owner IS NULL OR char_length(trim(lease_owner)) BETWEEN 2 AND 128
  ),
  lease_until timestamptz NULL,
  payload_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  provider_ref text NULL CHECK (
    provider_ref IS NULL OR char_length(trim(provider_ref)) BETWEEN 2 AND 180
  ),
  last_error_code text NULL CHECK (
    last_error_code IS NULL OR char_length(trim(last_error_code)) BETWEEN 2 AND 120
  ),
  last_error_message text NULL CHECK (
    last_error_message IS NULL OR char_length(last_error_message) <= 500
  ),
  reconciliation_checks integer NOT NULL DEFAULT 0 CHECK (reconciliation_checks >= 0),
  delivered_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_outbox_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT notification_outbox_attempts_bound CHECK (attempts <= max_attempts)
);

CREATE INDEX IF NOT EXISTS notification_outbox_tenant_state_due_idx
  ON notification_outbox (restaurant_id, state, due_at ASC);

CREATE INDEX IF NOT EXISTS notification_outbox_due_processing_idx
  ON notification_outbox (restaurant_id, due_at ASC)
  WHERE state IN ('pending', 'retry_scheduled', 'uncertain_reconcile', 'leased');

CREATE INDEX IF NOT EXISTS notification_outbox_entity_idx
  ON notification_outbox (restaurant_id, entity_type, entity_id);

-- 2. Intentions logiques uniques de rappel par réservation (DEC-033, NOTIF-001..003)
CREATE TABLE IF NOT EXISTS reminder_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL UNIQUE,
  outbox_id uuid NULL,
  reminder_kind text NOT NULL CHECK (reminder_kind IN ('t_minus_24h', 't_minus_2h')),
  due_at timestamptz NOT NULL,
  service_start timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'scheduled' CHECK (
    state IN (
      'scheduled',
      'sent',
      'uncertain_reconcile',
      'failed_exhausted',
      'canceled',
      'skipped_past_service'
    )
  ),
  provider_channel text NOT NULL DEFAULT 'email' CHECK (provider_channel IN ('email', 'whatsapp')),
  logical_key text NOT NULL UNIQUE CHECK (char_length(trim(logical_key)) BETWEEN 6 AND 180),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 3),
  last_error_code text NULL CHECK (
    last_error_code IS NULL OR char_length(trim(last_error_code)) BETWEEN 2 AND 120
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reminder_intents_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT reminder_intents_outbox_fk
    FOREIGN KEY (restaurant_id, outbox_id)
    REFERENCES notification_outbox (restaurant_id, id)
    ON DELETE SET NULL,
  CONSTRAINT reminder_intents_due_before_service CHECK (due_at < service_start)
);

CREATE INDEX IF NOT EXISTS reminder_intents_tenant_due_idx
  ON reminder_intents (restaurant_id, due_at DESC);

CREATE INDEX IF NOT EXISTS reminder_intents_tenant_state_idx
  ON reminder_intents (restaurant_id, state);

-- 3. Historique APPEND-ONLY des tentatives d'envoi (DEC-054, DEC-055, DEC-056, DEC-072)
CREATE TABLE IF NOT EXISTS notification_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  outbox_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1 AND attempt_number <= 3),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz NULL,
  result_state text NOT NULL CHECK (
    result_state IN (
      'delivered',
      'failed_confirmed',
      'uncertain_timeout',
      'skipped_canceled',
      'skipped_past_service'
    )
  ),
  provider_name text NOT NULL DEFAULT 'local_email_simulator' CHECK (
    char_length(trim(provider_name)) BETWEEN 2 AND 80
  ),
  provider_ref text NULL CHECK (
    provider_ref IS NULL OR char_length(trim(provider_ref)) BETWEEN 2 AND 180
  ),
  error_code text NULL CHECK (
    error_code IS NULL OR char_length(trim(error_code)) BETWEEN 2 AND 120
  ),
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_attempts_outbox_fk
    FOREIGN KEY (restaurant_id, outbox_id)
    REFERENCES notification_outbox (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT notification_attempts_outbox_attempt_unique UNIQUE (outbox_id, attempt_number)
);

CREATE INDEX IF NOT EXISTS notification_attempts_tenant_outbox_idx
  ON notification_attempts (restaurant_id, outbox_id, attempt_number ASC);

-- 4. Droits minimaux ros_app (zéro DELETE sur outbox/reminders ; strict APPEND-ONLY sur attempts)
GRANT SELECT, INSERT, UPDATE ON TABLE notification_outbox, reminder_intents TO ros_app;
REVOKE DELETE ON TABLE notification_outbox, reminder_intents FROM ros_app;

REVOKE UPDATE, DELETE ON TABLE notification_attempts FROM ros_app;
GRANT SELECT, INSERT ON TABLE notification_attempts TO ros_app;

-- 5. FORCE ROW LEVEL SECURITY sur les 3 tables L10 (isolation stricte par app.tenant_id)
ALTER TABLE notification_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notification_outbox_tenant_policy ON notification_outbox;
CREATE POLICY notification_outbox_tenant_policy ON notification_outbox
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE reminder_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE reminder_intents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reminder_intents_tenant_policy ON reminder_intents;
CREATE POLICY reminder_intents_tenant_policy ON reminder_intents
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE notification_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_attempts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notification_attempts_tenant_policy ON notification_attempts;
CREATE POLICY notification_attempts_tenant_policy ON notification_attempts
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
