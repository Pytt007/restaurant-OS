-- ==============================================================================
-- Migration 0007 — Lot 8 (L08) : Commandes, Tentatives de paiement, Webhooks,
--                                Documents de facturation (FNE pending) & RLS
--   - orders (commandes d'abonnement idempotentes, montant serveur snapshot)
--   - payment_attempts (tentatives fournisseur, UNIQUE(provider, provider_ref))
--   - payment_events (journal webhooks APPEND-ONLY, UNIQUE(provider, external_event_id))
--   - order_events (journal transitions commandes APPEND-ONLY)
--   - billing_documents (registre reçus/factures avec fne_reference NULL par défaut)
--   - FORCE ROW LEVEL SECURITY sur toutes les tables L08
-- Références : 03_Dictionnaire_PostgreSQL.md §D & §F, 05_Machines_a_etats.md §5,
--              08_Paiement_notifications_et_taches.md §2-3, 09_Plan_de_tests (PAY-001..005,
--              PLAN-009, PLAN-010), DEC-018, DEC-022, DEC-025, DEC-026, DEC-028,
--              DEC-048, DEC-060, DEC-076, DEC-077.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Commandes commerciales d'abonnement (montant serveur immuable, clé d'idempotence unique)
CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL,
  cycle_id uuid NULL,
  plan_version_id uuid NOT NULL REFERENCES plan_versions(id) ON DELETE RESTRICT,
  plan_code text NOT NULL CHECK (plan_code IN ('starter', 'pro', 'premium')),
  order_reference text NOT NULL CHECK (char_length(trim(order_reference)) BETWEEN 6 AND 64),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 4 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  purpose text NOT NULL CHECK (
    purpose IN ('renewal', 'trial_conversion', 'grace_regularization', 'late_regularization')
  ),
  state text NOT NULL CHECK (
    state IN ('created', 'pending', 'verified_paid', 'failed', 'expired', 'canceled', 'under_review')
  ),
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'XOF' CHECK (currency = 'XOF'),
  period_starts_at timestamptz NOT NULL,
  period_ends_at timestamptz NOT NULL,
  target_cycle_key text NOT NULL CHECK (target_cycle_key ~ '^\d{4}-\d{2}-\d{2}$'),
  is_prepaid_future_target boolean NOT NULL DEFAULT false,
  price_snapshot jsonb NOT NULL,
  client_acknowledged_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  verified_paid_at timestamptz NULL,
  created_by_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_subscription_fk
    FOREIGN KEY (restaurant_id, subscription_id)
    REFERENCES subscriptions (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT orders_cycle_fk
    FOREIGN KEY (restaurant_id, cycle_id)
    REFERENCES subscription_cycles (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT orders_valid_period CHECK (period_ends_at > period_starts_at),
  CONSTRAINT orders_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT orders_tenant_reference_unique UNIQUE (restaurant_id, order_reference),
  CONSTRAINT orders_tenant_idempotency_unique UNIQUE (restaurant_id, idempotency_key)
);

-- Invariant anti-double activation : au plus UNE commande verified_paid liée à un cycle donné
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_verified_paid_per_cycle_unique
  ON orders (restaurant_id, cycle_id)
  WHERE state = 'verified_paid' AND cycle_id IS NOT NULL;

-- Invariant anti-concurrence PLAN-010 : au plus UNE commande ouverte simultanée par abonnement
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_open_per_subscription_unique
  ON orders (restaurant_id, subscription_id)
  WHERE state IN ('created', 'pending', 'under_review');

CREATE INDEX IF NOT EXISTS orders_tenant_created_idx
  ON orders (restaurant_id, created_at DESC);

-- 2. Tentatives de paiement fournisseur (Jèko simulateur local en L08 — aucun paiement réel)
CREATE TABLE IF NOT EXISTS payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('jeko_simulator')),
  provider_ref text NOT NULL CHECK (char_length(trim(provider_ref)) BETWEEN 4 AND 128),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 4 AND 128),
  requested_amount_minor integer NOT NULL CHECK (requested_amount_minor > 0),
  currency text NOT NULL DEFAULT 'XOF' CHECK (currency = 'XOF'),
  provider_status text NOT NULL CHECK (
    provider_status IN ('created', 'pending', 'verified_paid', 'failed', 'expired', 'under_review')
  ),
  checkout_url text NOT NULL,
  merchant_id text NOT NULL CHECK (char_length(trim(merchant_id)) BETWEEN 2 AND 80),
  verified_amount_minor integer NULL CHECK (verified_amount_minor IS NULL OR verified_amount_minor >= 0),
  verified_at timestamptz NULL,
  provider_payload_digest text NULL CHECK (
    provider_payload_digest IS NULL OR provider_payload_digest ~ '^[a-f0-9]{64}$'
  ),
  incident_reason text NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pa_order_fk
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES orders (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT pa_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT pa_provider_ref_unique UNIQUE (provider, provider_ref),
  CONSTRAINT pa_tenant_idempotency_unique UNIQUE (restaurant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS payment_attempts_tenant_order_idx
  ON payment_attempts (restaurant_id, order_id, created_at DESC);

-- 3. Journal APPEND-ONLY des événements webhook reçus (anti-replay & déduplication stricte)
CREATE TABLE IF NOT EXISTS payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  payment_attempt_id uuid NULL,
  provider text NOT NULL CHECK (provider IN ('jeko_simulator', 'jeko')),
  external_event_id text NOT NULL CHECK (char_length(trim(external_event_id)) BETWEEN 3 AND 160),
  event_type text NOT NULL CHECK (char_length(trim(event_type)) BETWEEN 2 AND 80),
  signature_valid boolean NOT NULL,
  payload_digest text NOT NULL CHECK (payload_digest ~ '^[a-f0-9]{64}$'),
  process_status text NOT NULL CHECK (
    process_status IN (
      'processed',
      'duplicate_ignored',
      'rejected_signature',
      'rejected_invalid',
      'ignored_out_of_order',
      'under_review_mismatch',
      'unknown_reference'
    )
  ),
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pe_provider_external_event_unique UNIQUE (provider, external_event_id),
  CONSTRAINT pe_attempt_fk
    FOREIGN KEY (restaurant_id, payment_attempt_id)
    REFERENCES payment_attempts (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS payment_events_tenant_received_idx
  ON payment_events (restaurant_id, received_at DESC)
  WHERE restaurant_id IS NOT NULL;

-- 4. Journal APPEND-ONLY des transitions de commande
CREATE TABLE IF NOT EXISTS order_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  actor_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('staff', 'provider_webhook', 'system')),
  from_state text NULL,
  to_state text NOT NULL,
  event_type text NOT NULL CHECK (char_length(trim(event_type)) BETWEEN 2 AND 80),
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT oe_order_fk
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES orders (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS order_events_tenant_order_idx
  ON order_events (restaurant_id, order_id, occurred_at ASC);

-- 5. Registre de documents de facturation (08_Paiement §3 — aucune facture FNE fictive !)
CREATE TABLE IF NOT EXISTS billing_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  cycle_id uuid NULL,
  document_reference text NOT NULL CHECK (char_length(trim(document_reference)) BETWEEN 6 AND 64),
  document_type text NOT NULL CHECK (
    document_type IN ('subscription_receipt_pending_fne', 'fne_invoice')
  ),
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'XOF' CHECK (currency = 'XOF'),
  fne_reference text NULL,
  status text NOT NULL CHECK (
    status IN ('pending_fne_verification', 'issued', 'failed')
  ),
  legal_metadata_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  issued_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bd_order_fk
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES orders (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT bd_cycle_fk
    FOREIGN KEY (restaurant_id, cycle_id)
    REFERENCES subscription_cycles (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT bd_tenant_order_unique UNIQUE (restaurant_id, order_id),
  CONSTRAINT bd_tenant_ref_unique UNIQUE (restaurant_id, document_reference),
  CONSTRAINT bd_fne_issued_consistency CHECK (
    (status = 'issued' AND fne_reference IS NOT NULL AND issued_at IS NOT NULL)
    OR (status <> 'issued')
  )
);

CREATE INDEX IF NOT EXISTS billing_documents_tenant_created_idx
  ON billing_documents (restaurant_id, created_at DESC);

-- 6. Droits minimaux pour ros_app (zéro DELETE, événements strictement append-only)
GRANT SELECT, INSERT, UPDATE ON TABLE orders, payment_attempts, billing_documents TO ros_app;
REVOKE DELETE ON TABLE orders, payment_attempts, billing_documents FROM ros_app;

REVOKE UPDATE, DELETE ON TABLE payment_events, order_events FROM ros_app;
GRANT SELECT, INSERT ON TABLE payment_events, order_events TO ros_app;

-- 7. FORCE ROW LEVEL SECURITY sur toutes les tables L08
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS orders_rls_policy ON orders;
CREATE POLICY orders_rls_policy ON orders
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_attempts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payment_attempts_rls_policy ON payment_attempts;
CREATE POLICY payment_attempts_rls_policy ON payment_attempts
  USING (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.webhook_provider_ref', true), '') IS NOT NULL
      AND provider_ref = NULLIF(current_setting('app.webhook_provider_ref', true), '')
    )
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payment_events_rls_policy ON payment_events;
CREATE POLICY payment_events_rls_policy ON payment_events
  USING (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.webhook_ingest', true), '') = 'true'
      AND restaurant_id IS NULL
    )
  )
  WITH CHECK (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.webhook_ingest', true), '') = 'true'
      AND restaurant_id IS NULL
    )
  );

ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS order_events_rls_policy ON order_events;
CREATE POLICY order_events_rls_policy ON order_events
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE billing_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS billing_documents_rls_policy ON billing_documents;
CREATE POLICY billing_documents_rls_policy ON billing_documents
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
