-- ==============================================================================
-- Migration 0006 — Lot 7 (L07) : Plans, Versions de plans, Abonnements, Cycles,
--                                Ancre mensuelle, Grâce 72h, Essai 14j & Quotas
--   - plans & plan_versions (catalogue versionné, price_amount NULL — DEC-076)
--   - subscriptions (1 par restaurant, séparation plan applicable vs état financier)
--   - subscription_cycles (ancre 1..31, grâce 72h, au plus 1 cycle futur prépayé — DEC-048)
--   - subscription_events (journal append-only pour ros_app)
--   - FORCE ROW LEVEL SECURITY sur toutes les tables multi-tenant L07
-- Références : 03_Dictionnaire_PostgreSQL.md §D & §F, 05_Machines_a_etats.md §3,
--              DEC-001, DEC-003, DEC-004, DEC-006, DEC-009, DEC-011, DEC-013,
--              DEC-014, DEC-016, DEC-017, DEC-018, DEC-019, DEC-022, DEC-025,
--              DEC-026, DEC-048, DEC-052, DEC-076
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Catalogue global des plans (lecture seule pour ros_app)
CREATE TABLE IF NOT EXISTS plans (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code IN ('starter', 'pro', 'premium')),
  label text NOT NULL CHECK (char_length(trim(label)) BETWEEN 2 AND 40),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Versions immuables de plans (DEC-076 : price_amount NULL tant que non approuvé formellement)
CREATE TABLE IF NOT EXISTS plan_versions (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  plan_code text NOT NULL CHECK (plan_code IN ('starter', 'pro', 'premium')),
  version integer NOT NULL CHECK (version >= 1),
  entitlements jsonb NOT NULL,
  price_amount integer NULL CHECK (price_amount IS NULL OR price_amount > 0),
  currency text NOT NULL DEFAULT 'XOF' CHECK (currency = 'XOF'),
  price_approved boolean NOT NULL DEFAULT false,
  effective_from timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_versions_plan_version_unique UNIQUE (plan_id, version),
  CONSTRAINT plan_versions_approved_price_check CHECK (
    (price_approved = false AND price_amount IS NULL)
    OR (price_approved = true AND price_amount IS NOT NULL AND price_amount > 0)
  )
);

-- Seed déterministe des 3 offres officielles V4.2 (01_PRD_et_regles_metier.md §3, DEC-009, DEC-076)
INSERT INTO plans (id, code, label, is_active) VALUES
  ('10000000-0000-4000-8000-000000000001', 'starter', 'Starter', true),
  ('10000000-0000-4000-8000-000000000002', 'pro', 'Pro', true),
  ('10000000-0000-4000-8000-000000000003', 'premium', 'Premium', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved) VALUES
  (
    '11000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001',
    'starter',
    1,
    '{"code":"starter","maxReservationsPerCycle":100,"maxSeats":1,"maxActiveZones":1,"floorPlan2D":false,"publicWidget":false,"advancedReportsAndExport":false,"customRolesPremium":false,"savedAndSharedReports":false,"activityDashboardAndAuditLog":false,"ownerDataPortability":true}'::jsonb,
    NULL,
    'XOF',
    false
  ),
  (
    '11000000-0000-4000-8000-000000000002',
    '10000000-0000-4000-8000-000000000002',
    'pro',
    1,
    '{"code":"pro","maxReservationsPerCycle":null,"maxSeats":5,"maxActiveZones":null,"floorPlan2D":true,"publicWidget":true,"advancedReportsAndExport":true,"customRolesPremium":false,"savedAndSharedReports":false,"activityDashboardAndAuditLog":false,"ownerDataPortability":true}'::jsonb,
    NULL,
    'XOF',
    false
  ),
  (
    '11000000-0000-4000-8000-000000000003',
    '10000000-0000-4000-8000-000000000003',
    'premium',
    1,
    '{"code":"premium","maxReservationsPerCycle":null,"maxSeats":null,"maxActiveZones":null,"floorPlan2D":true,"publicWidget":true,"advancedReportsAndExport":true,"customRolesPremium":true,"savedAndSharedReports":true,"activityDashboardAndAuditLog":true,"ownerDataPortability":true}'::jsonb,
    NULL,
    'XOF',
    false
  )
ON CONFLICT (plan_id, version) DO NOTHING;

-- 3. Abonnement courant par restaurant (05_Machines_a_etats.md §3 : 2 dimensions séparées)
CREATE TABLE IF NOT EXISTS subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL UNIQUE REFERENCES restaurants(id) ON DELETE CASCADE,
  current_plan_version_id uuid NOT NULL REFERENCES plan_versions(id) ON DELETE RESTRICT,
  current_plan_code text NOT NULL CHECK (current_plan_code IN ('starter', 'pro', 'premium')),
  scheduled_plan_version_id uuid NULL REFERENCES plan_versions(id) ON DELETE RESTRICT,
  scheduled_plan_code text NULL CHECK (scheduled_plan_code IS NULL OR scheduled_plan_code IN ('starter', 'pro', 'premium')),
  billing_anchor_day smallint NOT NULL CHECK (billing_anchor_day BETWEEN 1 AND 31),
  state text NOT NULL CHECK (state IN ('trial', 'active', 'grace', 'restricted', 'closed')),
  payment_status text NOT NULL CHECK (payment_status IN ('trial', 'paid', 'grace', 'unpaid')),
  trial_started_at timestamptz NULL,
  trial_ends_at timestamptz NULL,
  current_cycle_id uuid NULL,
  next_prepaid_cycle_id uuid NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT subscriptions_trial_bounds_check CHECK (
    (trial_started_at IS NULL AND trial_ends_at IS NULL)
    OR (trial_started_at IS NOT NULL AND trial_ends_at IS NOT NULL AND trial_ends_at > trial_started_at)
  ),
  CONSTRAINT subscriptions_scheduled_plan_consistency CHECK (
    (scheduled_plan_version_id IS NULL AND scheduled_plan_code IS NULL)
    OR (scheduled_plan_version_id IS NOT NULL AND scheduled_plan_code IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS subscriptions_state_idx
  ON subscriptions (state, trial_ends_at);

-- 4. Cycles d'abonnement (ancre 1..31, grâce 72h, au plus 1 cycle futur prépayé — DEC-018, DEC-022, DEC-048)
CREATE TABLE IF NOT EXISTS subscription_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL,
  plan_version_id uuid NOT NULL REFERENCES plan_versions(id) ON DELETE RESTRICT,
  plan_code text NOT NULL CHECK (plan_code IN ('starter', 'pro', 'premium')),
  cycle_key text NOT NULL CHECK (cycle_key ~ '^\d{4}-\d{2}-\d{2}$'),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  paid_state text NOT NULL CHECK (paid_state IN ('trial', 'paid', 'grace', 'unpaid', 'prepaid_future')),
  paid_at timestamptz NULL,
  grace_ends_at timestamptz NULL,
  is_prepaid_future boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sc_subscription_fk
    FOREIGN KEY (restaurant_id, subscription_id)
    REFERENCES subscriptions (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT sc_valid_bounds CHECK (ends_at > starts_at),
  CONSTRAINT sc_grace_after_end CHECK (grace_ends_at IS NULL OR grace_ends_at > ends_at),
  CONSTRAINT sc_tenant_id_unique UNIQUE (restaurant_id, id)
);

-- Invariant critique DEC-048 / PLAN-010 : au plus UN seul cycle futur prépayé par abonnement
CREATE UNIQUE INDEX IF NOT EXISTS subscription_cycles_one_prepaid_future_unique
  ON subscription_cycles (restaurant_id, subscription_id)
  WHERE is_prepaid_future = true;

CREATE INDEX IF NOT EXISTS subscription_cycles_tenant_sub_starts_idx
  ON subscription_cycles (restaurant_id, subscription_id, starts_at DESC);

-- 5. Journal append-only des transitions commerciales & droits d'abonnement
CREATE TABLE IF NOT EXISTS subscription_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL,
  actor_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('staff', 'system', 'saas_admin')),
  from_state text NULL,
  to_state text NOT NULL,
  event_type text NOT NULL CHECK (char_length(trim(event_type)) BETWEEN 2 AND 80),
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT se_subscription_fk
    FOREIGN KEY (restaurant_id, subscription_id)
    REFERENCES subscriptions (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS subscription_events_tenant_sub_idx
  ON subscription_events (restaurant_id, subscription_id, occurred_at ASC);

CREATE INDEX IF NOT EXISTS quota_ledger_tenant_sub_cycle_idx
  ON quota_ledger (restaurant_id, subscription_cycle_id)
  WHERE subscription_cycle_id IS NOT NULL;

-- 6. Droits minimaux pour ros_app
REVOKE INSERT, UPDATE, DELETE ON TABLE plans, plan_versions FROM ros_app;
GRANT SELECT ON TABLE plans, plan_versions TO ros_app;

GRANT SELECT, INSERT, UPDATE ON TABLE subscriptions, subscription_cycles TO ros_app;
REVOKE DELETE ON TABLE subscriptions, subscription_cycles FROM ros_app;

REVOKE UPDATE, DELETE ON TABLE subscription_events FROM ros_app;
GRANT SELECT, INSERT ON TABLE subscription_events TO ros_app;

-- 7. FORCE ROW LEVEL SECURITY sur toutes les tables multi-tenant L07
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS subscriptions_rls_policy ON subscriptions;
CREATE POLICY subscriptions_rls_policy ON subscriptions
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE subscription_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_cycles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS subscription_cycles_rls_policy ON subscription_cycles;
CREATE POLICY subscription_cycles_rls_policy ON subscription_cycles
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE subscription_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS subscription_events_rls_policy ON subscription_events;
CREATE POLICY subscription_events_rls_policy ON subscription_events
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- Permet la mise à jour atomique de organizations.trial_claimed_at depuis une transaction tenant verrouillée
-- appartenant à cette organisation (DEC-016), tout en maintenant l'isolation stricte inter-tenants.
DROP POLICY IF EXISTS organizations_rls_policy ON organizations;
CREATE POLICY organizations_rls_policy ON organizations
  USING (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        EXISTS (
          SELECT 1
          FROM restaurants r
          WHERE r.organization_id = organizations.id
            AND r.id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        )
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        created_by_user_id = NULLIF(current_setting('app.user_id', true), '')
        OR EXISTS (
          SELECT 1
          FROM restaurants r
          WHERE r.organization_id = organizations.id
        )
      ELSE false
    END
  )
  WITH CHECK (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        EXISTS (
          SELECT 1
          FROM restaurants r
          WHERE r.organization_id = organizations.id
            AND r.id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
        )
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        created_by_user_id = NULLIF(current_setting('app.user_id', true), '')
      ELSE false
    END
  );
