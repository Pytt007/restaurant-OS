-- ==============================================================================
-- Migration 0008 — Lot 9 (L09) : Parcours commerciaux, changements de formule
--                                (upgrades & downgrades) & Super Admin Finance SaaS
--   - plan_change_requests (demandes programmées / appliquées de changement de formule)
--   - financial_resolutions (dossiers d'arbitrage & régularisation financière SaaS)
--   - financial_resolution_events (journal APPEND-ONLY des décisions financières)
--   - Extension contrôlée de orders (purpose: 'upgrade', 'admin_regularization' + financial_resolution_id)
--   - Lecture seule RLS Super Admin SaaS sur l'état financier (zéro écriture directe sur orders/payments)
-- Références : 03_Dictionnaire_PostgreSQL.md §D & §F, 04_Contrats_API.md §G & §H,
--              05_Machines_a_etats.md §4, 09_Plan_de_tests (PLAN-006, PLAN-011..014),
--              DEC-007, DEC-020, DEC-021, DEC-027, DEC-028, DEC-029, DEC-035,
--              DEC-036, DEC-048, DEC-049, DEC-052, DEC-053, DEC-058, DEC-059, DEC-076.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Demandes de changement de formule (descente programmée fin de cycle / historique upgrade)
CREATE TABLE IF NOT EXISTS plan_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL,
  change_type text NOT NULL CHECK (change_type IN ('upgrade', 'downgrade')),
  from_plan_code text NOT NULL CHECK (from_plan_code IN ('starter', 'pro', 'premium')),
  target_plan_code text NOT NULL CHECK (target_plan_code IN ('starter', 'pro', 'premium')),
  target_plan_version_id uuid NOT NULL REFERENCES plan_versions(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (
    state IN ('scheduled', 'applied', 'applied_with_conflict', 'canceled', 'failed')
  ),
  effective_at timestamptz NOT NULL,
  selection_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  reconciliation_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 4 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  requested_by_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  canceled_by_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  canceled_at timestamptz NULL,
  applied_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pcr_subscription_fk
    FOREIGN KEY (restaurant_id, subscription_id)
    REFERENCES subscriptions (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT pcr_distinct_plans CHECK (from_plan_code <> target_plan_code),
  CONSTRAINT pcr_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT pcr_tenant_idempotency_unique UNIQUE (restaurant_id, idempotency_key)
);

-- Au plus UNE demande programmée simultanée par abonnement
CREATE UNIQUE INDEX IF NOT EXISTS plan_change_requests_one_scheduled_unique
  ON plan_change_requests (restaurant_id, subscription_id)
  WHERE state = 'scheduled';

CREATE INDEX IF NOT EXISTS plan_change_requests_tenant_created_idx
  ON plan_change_requests (restaurant_id, created_at DESC);

-- 2. Dossiers de résolution financière Super Administration SaaS (DEC-028, DEC-049, DEC-058, DEC-059)
CREATE TABLE IF NOT EXISTS financial_resolutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  subscription_id uuid NULL,
  case_reference text NOT NULL UNIQUE CHECK (char_length(trim(case_reference)) BETWEEN 6 AND 64),
  case_type text NOT NULL CHECK (
    case_type IN (
      'multi_cycle_unpaid',
      'prepaid_plan_change_conflict',
      'uncertain_payment_review',
      'downgrade_transition_conflict'
    )
  ),
  status text NOT NULL CHECK (
    status IN ('open', 'proposed', 'owner_acknowledged', 'closed_resolved', 'closed_rejected')
  ),
  related_cycles jsonb NOT NULL DEFAULT '[]'::jsonb,
  justification text NOT NULL CHECK (char_length(trim(justification)) BETWEEN 10 AND 1000),
  proposal jsonb NULL,
  opened_by_admin_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  opened_by_kind text NOT NULL DEFAULT 'saas_admin' CHECK (opened_by_kind IN ('saas_admin', 'system')),
  proposed_by_admin_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  proposed_at timestamptz NULL,
  client_ack_by_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  client_ack_at timestamptz NULL,
  closed_by_admin_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  closed_reason text NULL,
  closed_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fr_subscription_fk
    FOREIGN KEY (restaurant_id, subscription_id)
    REFERENCES subscriptions (restaurant_id, id)
    ON DELETE SET NULL,
  CONSTRAINT fr_proposal_presence_check CHECK (
    (status IN ('proposed', 'owner_acknowledged') AND proposal IS NOT NULL)
    OR status NOT IN ('proposed', 'owner_acknowledged')
  ),
  CONSTRAINT fr_owner_ack_presence_check CHECK (
    (status = 'owner_acknowledged' AND client_ack_at IS NOT NULL AND client_ack_by_user_id IS NOT NULL)
    OR status <> 'owner_acknowledged'
  )
);

CREATE INDEX IF NOT EXISTS financial_resolutions_restaurant_idx
  ON financial_resolutions (restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS financial_resolutions_status_idx
  ON financial_resolutions (status, created_at DESC);

-- 3. Journal APPEND-ONLY des décisions financières SaaS
CREATE TABLE IF NOT EXISTS financial_resolution_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  resolution_id uuid NOT NULL REFERENCES financial_resolutions(id) ON DELETE CASCADE,
  actor_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('saas_admin', 'owner', 'system')),
  from_status text NULL,
  to_status text NOT NULL,
  event_type text NOT NULL CHECK (char_length(trim(event_type)) BETWEEN 2 AND 80),
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS financial_resolution_events_resolution_idx
  ON financial_resolution_events (resolution_id, occurred_at ASC);

-- 4. Extension contrôlée de orders pour upgrade immédiat & régularisation admin approuvée
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE t.relname = 'orders'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%purpose%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', v_conname);
  END IF;
END
$$;

ALTER TABLE orders
  ADD CONSTRAINT orders_purpose_v42_check CHECK (
    purpose IN (
      'renewal',
      'trial_conversion',
      'grace_regularization',
      'late_regularization',
      'upgrade',
      'admin_regularization'
    )
  );

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS financial_resolution_id uuid NULL REFERENCES financial_resolutions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS orders_financial_resolution_idx
  ON orders (restaurant_id, financial_resolution_id)
  WHERE financial_resolution_id IS NOT NULL;

-- 5. Droits minimaux ros_app (zéro DELETE, événements strictement APPEND-ONLY)
GRANT SELECT, INSERT, UPDATE ON TABLE plan_change_requests, financial_resolutions TO ros_app;
REVOKE DELETE ON TABLE plan_change_requests, financial_resolutions FROM ros_app;

REVOKE UPDATE, DELETE ON TABLE financial_resolution_events FROM ros_app;
GRANT SELECT, INSERT ON TABLE financial_resolution_events TO ros_app;

-- 6. FORCE ROW LEVEL SECURITY sur les nouvelles tables L09
ALTER TABLE plan_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_change_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS plan_change_requests_tenant_policy ON plan_change_requests;
CREATE POLICY plan_change_requests_tenant_policy ON plan_change_requests
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

DROP POLICY IF EXISTS plan_change_requests_saas_admin_select_policy ON plan_change_requests;
CREATE POLICY plan_change_requests_saas_admin_select_policy ON plan_change_requests
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

ALTER TABLE financial_resolutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_resolutions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS financial_resolutions_rls_policy ON financial_resolutions;
CREATE POLICY financial_resolutions_rls_policy ON financial_resolutions
  USING (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM saas_admins sa
        WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
          AND sa.status = 'active'
      )
    )
  )
  WITH CHECK (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM saas_admins sa
        WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
          AND sa.status = 'active'
      )
    )
  );

ALTER TABLE financial_resolution_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_resolution_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS financial_resolution_events_rls_policy ON financial_resolution_events;
CREATE POLICY financial_resolution_events_rls_policy ON financial_resolution_events
  USING (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM saas_admins sa
        WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
          AND sa.status = 'active'
      )
    )
  )
  WITH CHECK (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM saas_admins sa
        WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
          AND sa.status = 'active'
      )
    )
  );

-- 7. Politiques LECTURE SEULE Super Administration SaaS (permissives FOR SELECT uniquement :
--    aucune écriture directe admin sur orders/payment_attempts/subscriptions/cycles !)
DROP POLICY IF EXISTS restaurants_saas_admin_select_policy ON restaurants;
CREATE POLICY restaurants_saas_admin_select_policy ON restaurants
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

DROP POLICY IF EXISTS subscriptions_saas_admin_select_policy ON subscriptions;
CREATE POLICY subscriptions_saas_admin_select_policy ON subscriptions
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

DROP POLICY IF EXISTS subscription_cycles_saas_admin_select_policy ON subscription_cycles;
CREATE POLICY subscription_cycles_saas_admin_select_policy ON subscription_cycles
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

DROP POLICY IF EXISTS orders_saas_admin_select_policy ON orders;
CREATE POLICY orders_saas_admin_select_policy ON orders
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

DROP POLICY IF EXISTS payment_attempts_saas_admin_select_policy ON payment_attempts;
CREATE POLICY payment_attempts_saas_admin_select_policy ON payment_attempts
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

DROP POLICY IF EXISTS billing_documents_saas_admin_select_policy ON billing_documents;
CREATE POLICY billing_documents_saas_admin_select_policy ON billing_documents
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );
