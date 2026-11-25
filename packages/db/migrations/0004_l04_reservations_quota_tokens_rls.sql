-- ==============================================================================
-- Migration 0004 — Lot 4 (L04) : Moteur de réservation transactionnel
--   - Paramètres de réservation sur restaurants (DEC-002, DEC-008, DEC-012, DEC-015, DEC-024)
--   - customers (déduplication prudente, zéro fusion non sûre)
--   - reservations (machine à états complète, expectedVersion, public_reference unique)
--   - reservation_table_allocations (EXCLUDE USING gist [début, fin) anti-double-occupation)
--   - reservation_events (append-only pour ros_app)
--   - reservation_access_tokens (hash SHA-256 uniquement, index unique 1 seul actif)
--   - recovery_requests (double preuve + staff habilité)
--   - quota_ledger (append-only pour ros_app, Starter 100/cycle idempotent)
--   - idempotency_keys (rejeu sûr / 409 payload différent)
--   - FORCE ROW LEVEL SECURITY sur toutes les nouvelles tables
-- Références : 03_Dictionnaire_PostgreSQL.md §C & §F, 05_Machines_a_etats.md §1/2/8/10,
--              DEC-001, DEC-002, DEC-005, DEC-008, DEC-011, DEC-012, DEC-015, DEC-024,
--              DEC-030, DEC-038, DEC-042, DEC-044, DEC-062, DEC-063, DEC-064, DEC-068, DEC-069
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Paramètres de politique de réservation sur restaurants (valeurs exactes V4.2)
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS confirmation_mode text NOT NULL DEFAULT 'auto'
    CHECK (confirmation_mode IN ('auto', 'manual'));

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS pending_ttl_minutes integer NOT NULL DEFAULT 30
    CHECK (pending_ttl_minutes IN (15, 30, 60, 120));

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS self_cancel_cutoff_hours integer NOT NULL DEFAULT 2
    CHECK (self_cancel_cutoff_hours IN (0, 2, 6, 24));

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS quota_cycle_anchor_day smallint NOT NULL DEFAULT 1
    CHECK (quota_cycle_anchor_day BETWEEN 1 AND 31);

-- 2. Clients du restaurant (isolation stricte par tenant, aucune fusion globale inter-restaurants)
CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  phone_e164 text NULL CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{6,15}$'),
  email_normalized text NULL CHECK (email_normalized IS NULL OR char_length(email_normalized) BETWEEN 3 AND 254),
  notes_redacted text NULL CHECK (notes_redacted IS NULL OR char_length(notes_redacted) <= 500),
  consent_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customers_tenant_id_unique UNIQUE (restaurant_id, id)
);

CREATE INDEX IF NOT EXISTS customers_tenant_phone_idx
  ON customers (restaurant_id, phone_e164)
  WHERE phone_e164 IS NOT NULL;

CREATE INDEX IF NOT EXISTS customers_tenant_email_idx
  ON customers (restaurant_id, email_normalized)
  WHERE email_normalized IS NOT NULL;

-- 3. Réservations (machine à états V4.2 + verrouillage optimiste version)
CREATE TABLE IF NOT EXISTS reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  public_reference text NOT NULL CHECK (public_reference ~ '^ROS-[A-Z0-9]{6,12}$'),
  customer_id uuid NOT NULL,
  party_size integer NOT NULL CHECK (party_size BETWEEN 1 AND 200),
  service_id uuid NULL,
  service_name text NOT NULL DEFAULT 'Service' CHECK (char_length(trim(service_name)) BETWEEN 1 AND 80),
  service_start timestamptz NOT NULL,
  service_end timestamptz NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes IN (60, 90, 120, 150, 180)),
  state text NOT NULL CHECK (
    state IN (
      'pending', 'confirmed', 'rejected', 'expired', 'canceled',
      'checked_in', 'seated', 'completed', 'no_show'
    )
  ),
  confirmation_mode text NOT NULL CHECK (confirmation_mode IN ('auto', 'manual')),
  expires_at timestamptz NULL,
  source text NOT NULL CHECK (source IN ('public', 'widget', 'staff', 'imported')),
  notes_redacted text NULL CHECK (notes_redacted IS NULL OR char_length(notes_redacted) <= 500),
  canceled_at timestamptz NULL,
  cancel_reason text NULL CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 250),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reservations_customer_fk
    FOREIGN KEY (restaurant_id, customer_id)
    REFERENCES customers (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT reservations_valid_window CHECK (service_end > service_start),
  CONSTRAINT reservations_pending_expiry_check CHECK (
    (state = 'pending' AND expires_at IS NOT NULL AND expires_at <= service_start)
    OR state <> 'pending'
  ),
  CONSTRAINT reservations_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT reservations_tenant_public_ref_unique UNIQUE (restaurant_id, public_reference)
);

CREATE INDEX IF NOT EXISTS reservations_tenant_start_state_idx
  ON reservations (restaurant_id, service_start, state);

CREATE INDEX IF NOT EXISTS reservations_tenant_customer_idx
  ON reservations (restaurant_id, customer_id);

CREATE INDEX IF NOT EXISTS reservations_pending_expiry_idx
  ON reservations (restaurant_id, expires_at)
  WHERE state = 'pending';

-- 4. Allocations de tables par réservation [début, fin) avec EXCLUDE USING gist anti-collision
CREATE TABLE IF NOT EXISTS reservation_table_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  table_id uuid NOT NULL,
  occupancy_period tstzrange NOT NULL CHECK (
    NOT isempty(occupancy_period)
    AND lower_inc(occupancy_period)
    AND NOT upper_inc(occupancy_period)
  ),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rta_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT rta_table_fk
    FOREIGN KEY (restaurant_id, table_id)
    REFERENCES dining_tables (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT reservation_table_allocations_no_overlap
    EXCLUDE USING gist (
      restaurant_id WITH =,
      table_id WITH =,
      occupancy_period WITH &&
    )
    WHERE (active = true)
);

CREATE INDEX IF NOT EXISTS rta_tenant_reservation_active_idx
  ON reservation_table_allocations (restaurant_id, reservation_id, active);

-- 5. Historique des transitions de réservation (APPEND-ONLY pour ros_app)
CREATE TABLE IF NOT EXISTS reservation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  actor_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('staff', 'guest', 'system')),
  from_state text NULL,
  to_state text NOT NULL,
  event_type text NOT NULL CHECK (char_length(trim(event_type)) BETWEEN 2 AND 80),
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT re_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS reservation_events_tenant_res_idx
  ON reservation_events (restaurant_id, reservation_id, occurred_at ASC);

-- 6. Jetons privés d'accès client (SHA-256 uniquement, 1 seul actif par réservation — DEC-069, SEC-009)
CREATE TABLE IF NOT EXISTS reservation_access_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  generation integer NOT NULL CHECK (generation >= 1),
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NULL,
  CONSTRAINT rat_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT rat_res_generation_unique UNIQUE (restaurant_id, reservation_id, generation)
);

-- Invariant SQL critique : au plus UN jeton non révoqué par réservation à tout instant (SEC-009)
CREATE UNIQUE INDEX IF NOT EXISTS reservation_access_tokens_one_active_unique
  ON reservation_access_tokens (restaurant_id, reservation_id)
  WHERE revoked_at IS NULL;

-- 7. Demandes et audits de récupération de lien privé (DEC-038, DEC-044, DEC-068)
CREATE TABLE IF NOT EXISTS recovery_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  initiator text NOT NULL CHECK (initiator IN ('guest', 'staff')),
  contact_channel text NOT NULL CHECK (contact_channel IN ('phone', 'email')),
  contact_digest text NOT NULL CHECK (contact_digest ~ '^[a-f0-9]{64}$'),
  authorized_staff_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  channel_verified_at timestamptz NULL,
  secondary_verified_at timestamptz NULL,
  outcome text NOT NULL CHECK (outcome IN ('requested', 'approved_reissued', 'denied', 'unmatched')),
  token_generation integer NULL,
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT rr_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS recovery_requests_tenant_res_idx
  ON recovery_requests (restaurant_id, reservation_id, requested_at DESC);

-- 8. Ledger transactionnel des quotas Starter (APPEND-ONLY pour ros_app — DEC-001, DEC-005, DEC-011)
--    reserve (+1), consume (+1 création auto ou 0 conversion pending->confirmed), release (-1 refus/expiration pending)
CREATE TABLE IF NOT EXISTS quota_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL,
  cycle_key text NOT NULL CHECK (cycle_key ~ '^\d{4}-\d{2}-\d{2}$'),
  subscription_cycle_id uuid NULL,
  entry_kind text NOT NULL CHECK (entry_kind IN ('reserve', 'consume', 'release', 'grace_provisional', 'adjust')),
  units integer NOT NULL CHECK (units IN (-1, 0, 1)),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 3 AND 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ql_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES reservations (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT ql_tenant_idempotency_unique UNIQUE (restaurant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS quota_ledger_tenant_cycle_idx
  ON quota_ledger (restaurant_id, cycle_key);

-- 9. Clés d'idempotence API (04_Contrats_API.md §A : même clé + même payload => rejeu sûr ; payload différent => 409)
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  actor_scope text NOT NULL CHECK (char_length(actor_scope) BETWEEN 2 AND 128),
  operation text NOT NULL CHECK (char_length(operation) BETWEEN 2 AND 80),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 4 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  response_status integer NOT NULL CHECK (response_status BETWEEN 100 AND 599),
  response_body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  CONSTRAINT idempotency_keys_unique UNIQUE (restaurant_id, actor_scope, operation, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idempotency_keys_expires_idx
  ON idempotency_keys (expires_at);

-- 10. Droits minimaux pour ros_app (reservation_events & quota_ledger strictement APPEND-ONLY)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  customers,
  reservations,
  reservation_table_allocations,
  reservation_access_tokens,
  recovery_requests,
  idempotency_keys
TO ros_app;

REVOKE UPDATE, DELETE ON TABLE reservation_events FROM ros_app;
GRANT SELECT, INSERT ON TABLE reservation_events TO ros_app;

REVOKE UPDATE, DELETE ON TABLE quota_ledger FROM ros_app;
GRANT SELECT, INSERT ON TABLE quota_ledger TO ros_app;

-- 11. FORCE ROW LEVEL SECURITY sur TOUTES les tables L04
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS customers_rls_policy ON customers;
CREATE POLICY customers_rls_policy ON customers
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reservations_rls_policy ON reservations;
CREATE POLICY reservations_rls_policy ON reservations
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE reservation_table_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservation_table_allocations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rta_rls_policy ON reservation_table_allocations;
CREATE POLICY rta_rls_policy ON reservation_table_allocations
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE reservation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservation_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reservation_events_rls_policy ON reservation_events;
CREATE POLICY reservation_events_rls_policy ON reservation_events
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE reservation_access_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservation_access_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rat_rls_select_policy ON reservation_access_tokens;
CREATE POLICY rat_rls_select_policy ON reservation_access_tokens
  FOR SELECT
  USING (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.reservation_token_hash', true), '') IS NOT NULL
      AND token_hash = NULLIF(current_setting('app.reservation_token_hash', true), '')
    )
  );
DROP POLICY IF EXISTS rat_rls_write_policy ON reservation_access_tokens;
CREATE POLICY rat_rls_write_policy ON reservation_access_tokens
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE recovery_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS recovery_requests_rls_policy ON recovery_requests;
CREATE POLICY recovery_requests_rls_policy ON recovery_requests
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE quota_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE quota_ledger FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS quota_ledger_rls_policy ON quota_ledger;
CREATE POLICY quota_ledger_rls_policy ON quota_ledger
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS idempotency_keys_rls_policy ON idempotency_keys;
CREATE POLICY idempotency_keys_rls_policy ON idempotency_keys
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
