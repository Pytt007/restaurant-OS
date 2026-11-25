-- ==============================================================================
-- Migration 0011 — Lot 12 (L12) : Rapports Premium Partagés/Readonly,
--                                 Journal d'Audit Premium APPEND-ONLY &
--                                 Super Administration Opérationnelle lecture seule
--   - saved_reports (privé par défaut, historical_readonly, original_report_id, REVOKE DELETE, FORCE RLS)
--   - report_shares (UNIQUE actif par destinataire, révocation immédiate, REVOKE DELETE, FORCE RLS)
--   - audit_events (APPEND-ONLY strict pour ros_app, FORCE RLS + SELECT saas_admins actifs)
--   - Politiques SELECT lecture seule Super Admin SaaS sur organizations, security_events, payment_events
-- Références : 03_Dictionnaire_PostgreSQL.md §E, 04_Contrats_API.md §D/§G/§H,
--              09_Plan_de_tests (REPORT-001..005, AUDIT-001..002),
--              DEC-032, DEC-040, DEC-041, DEC-045, DEC-047, DEC-050, DEC-051, DEC-073.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Rapports Premium sauvegardés (DEC-040 privé par défaut, DEC-047 historical_readonly + copie)
CREATE TABLE IF NOT EXISTS saved_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  creator_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 120),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private')),
  historical_readonly boolean NOT NULL DEFAULT false,
  original_report_id uuid NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_reports_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT saved_reports_original_fk
    FOREIGN KEY (restaurant_id, original_report_id)
    REFERENCES saved_reports (restaurant_id, id)
    ON DELETE SET NULL,
  CONSTRAINT saved_reports_no_self_copy CHECK (
    original_report_id IS NULL OR original_report_id <> id
  )
);

CREATE INDEX IF NOT EXISTS saved_reports_tenant_creator_idx
  ON saved_reports (restaurant_id, creator_user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS saved_reports_tenant_readonly_idx
  ON saved_reports (restaurant_id, historical_readonly, updated_at DESC);

-- 2. Partages explicites de rapports Premium (DEC-045, DEC-050, REPORT-002..005)
CREATE TABLE IF NOT EXISTS report_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  report_id uuid NOT NULL,
  recipient_membership_id uuid NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  granted_by_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz NULL,
  revoked_by_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  CONSTRAINT report_shares_report_fk
    FOREIGN KEY (restaurant_id, report_id)
    REFERENCES saved_reports (restaurant_id, id)
    ON DELETE CASCADE,
  CONSTRAINT report_shares_tenant_id_unique UNIQUE (restaurant_id, id)
);

-- Unicité stricte : au plus un partage actif par (restaurant, rapport, destinataire)
CREATE UNIQUE INDEX IF NOT EXISTS report_shares_active_unique
  ON report_shares (restaurant_id, report_id, recipient_membership_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS report_shares_recipient_active_idx
  ON report_shares (restaurant_id, recipient_membership_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS report_shares_report_idx
  ON report_shares (restaurant_id, report_id, granted_at DESC);

-- 3. Journal d'audit Premium & supervision (STRICTEMENT APPEND-ONLY pour ros_app — DEC-041, DEC-051, DEC-073)
CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  actor_user_id text NULL REFERENCES auth_user(id) ON DELETE SET NULL,
  actor_kind text NOT NULL CHECK (
    actor_kind IN ('staff', 'owner', 'guest', 'system', 'saas_admin')
  ),
  event_family text NOT NULL CHECK (
    event_family IN (
      'reservation',
      'reassignment',
      'staff',
      'permissions',
      'sensitive_settings',
      'reports',
      'crm',
      'saas_admin'
    )
  ),
  action text NOT NULL CHECK (char_length(trim(action)) BETWEEN 2 AND 100),
  object_kind text NOT NULL CHECK (char_length(trim(object_kind)) BETWEEN 2 AND 60),
  object_id text NULL CHECK (object_id IS NULL OR char_length(object_id) <= 128),
  diff_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_events_tenant_occurred_idx
  ON audit_events (restaurant_id, occurred_at DESC, id DESC)
  WHERE restaurant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_events_tenant_family_idx
  ON audit_events (restaurant_id, event_family, occurred_at DESC)
  WHERE restaurant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_events_tenant_actor_idx
  ON audit_events (restaurant_id, actor_user_id, occurred_at DESC)
  WHERE restaurant_id IS NOT NULL AND actor_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_events_occurred_idx
  ON audit_events (occurred_at DESC, id DESC);

-- 4. Droits minimaux pour ros_app :
--    * saved_reports & report_shares : REVOKE DELETE (conservation historique & audit)
--    * audit_events : STRICTEMENT APPEND-ONLY (REVOKE UPDATE, DELETE)
REVOKE DELETE ON TABLE saved_reports FROM ros_app;
GRANT SELECT, INSERT, UPDATE ON TABLE saved_reports TO ros_app;

REVOKE DELETE ON TABLE report_shares FROM ros_app;
GRANT SELECT, INSERT, UPDATE ON TABLE report_shares TO ros_app;

REVOKE UPDATE, DELETE ON TABLE audit_events FROM ros_app;
GRANT SELECT, INSERT ON TABLE audit_events TO ros_app;

-- 5. FORCE ROW LEVEL SECURITY sur toutes les nouvelles tables L12
ALTER TABLE saved_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS saved_reports_rls_policy ON saved_reports;
CREATE POLICY saved_reports_rls_policy ON saved_reports
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE report_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_shares FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS report_shares_rls_policy ON report_shares;
CREATE POLICY report_shares_rls_policy ON report_shares
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

-- Politique tenant : lecture & écriture strictement cantonnées au restaurant courant (AUDIT-002)
DROP POLICY IF EXISTS audit_events_tenant_policy ON audit_events;
CREATE POLICY audit_events_tenant_policy ON audit_events
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- Politique SELECT Super Admin SaaS actif sur audit_events (lecture transversale supervisée)
DROP POLICY IF EXISTS audit_events_saas_admin_select_policy ON audit_events;
CREATE POLICY audit_events_saas_admin_select_policy ON audit_events
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

-- Politique INSERT Super Admin SaaS actif pour tracer les actions de supervision globale
DROP POLICY IF EXISTS audit_events_saas_admin_insert_policy ON audit_events;
CREATE POLICY audit_events_saas_admin_insert_policy ON audit_events
  FOR INSERT
  WITH CHECK (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

-- 6. Politiques LECTURE SEULE Super Administration Opérationnelle (04_Contrats_API.md §H)
--    Zéro politique d'écriture : aucune mutation ou contournement financier possible.
DROP POLICY IF EXISTS organizations_saas_admin_select_policy ON organizations;
CREATE POLICY organizations_saas_admin_select_policy ON organizations
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

DROP POLICY IF EXISTS security_events_saas_admin_select_policy ON security_events;
CREATE POLICY security_events_saas_admin_select_policy ON security_events
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );

DROP POLICY IF EXISTS payment_events_saas_admin_select_policy ON payment_events;
CREATE POLICY payment_events_saas_admin_select_policy ON payment_events
  FOR SELECT
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );
