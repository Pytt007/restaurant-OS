-- ==============================================================================
-- Migration 0002 — Lot 2 (L02) : RBAC, Rôles personnalisés Premium, Invitations J+7,
--                                Sièges Starter/Pro/Premium, Transfert de propriété 48h
--                                & Transfert exceptionnel double contrôle Super Admin
-- Références : DEC-023, DEC-031, DEC-034, DEC-037, DEC-039, DEC-043, DEC-046,
--              DEC-057, DEC-065, DEC-066, DEC-067, DEC-070, DEC-081
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Plan applicable sur restaurants (entitlement L02 pour sièges Starter=1/Pro=5/Premium=illimité
--    et activation des rôles personnalisés Premium ; sera synchronisé par subscriptions en L07).
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS current_plan_code text NOT NULL DEFAULT 'pro'
  CHECK (current_plan_code IN ('starter', 'pro', 'premium'));

-- 2. Catalogue fermé des permissions (DEC-031, DEC-039, DEC-081)
CREATE TABLE IF NOT EXISTS permission_catalog (
  code text PRIMARY KEY,
  is_protected boolean NOT NULL DEFAULT false,
  scope text NOT NULL CHECK (scope IN ('tenant', 'portability', 'saas_admin')),
  description text NOT NULL
);

INSERT INTO permission_catalog (code, is_protected, scope, description) VALUES
  ('dashboard:read', false, 'tenant', 'Consulter le tableau de bord'),
  ('reservation:read', false, 'tenant', 'Consulter les réservations'),
  ('reservation:create', false, 'tenant', 'Créer une réservation'),
  ('reservation:update', false, 'tenant', 'Modifier une réservation'),
  ('reservation:confirm', false, 'tenant', 'Confirmer une réservation pending'),
  ('reservation:reject', false, 'tenant', 'Refuser une réservation pending'),
  ('reservation:cancel', false, 'tenant', 'Annuler une réservation'),
  ('reservation:checkin', false, 'tenant', 'Enregistrer l arrivée'),
  ('reservation:seat', false, 'tenant', 'Placer à table'),
  ('reservation:complete', false, 'tenant', 'Clôturer le service'),
  ('reservation:no_show', false, 'tenant', 'Marquer no-show'),
  ('reservation:reassign', false, 'tenant', 'Réaffecter zone/table'),
  ('reservation:recover', false, 'tenant', 'Réémettre un lien privé après double vérification'),
  ('table:read', false, 'tenant', 'Consulter tables et zones'),
  ('table:write', false, 'tenant', 'Configurer tables'),
  ('zone:write', false, 'tenant', 'Configurer zones'),
  ('schedule:write', false, 'tenant', 'Configurer horaires et exceptions'),
  ('customer:read', false, 'tenant', 'Consulter les fiches clients'),
  ('customer:write', false, 'tenant', 'Mettre à jour les fiches clients'),
  ('member:read', false, 'tenant', 'Consulter l équipe et les sièges'),
  ('member:invite', false, 'tenant', 'Inviter un collaborateur'),
  ('member:suspend', false, 'tenant', 'Suspendre un collaborateur'),
  ('member:reactivate', false, 'tenant', 'Réactiver un collaborateur'),
  ('role:read', false, 'tenant', 'Consulter les rôles'),
  ('role:write', false, 'tenant', 'Gérer les rôles personnalisés hors droits protégés'),
  ('report:read', false, 'tenant', 'Consulter les rapports autorisés'),
  ('report:create', false, 'tenant', 'Créer un rapport Premium'),
  ('report:edit_own', false, 'tenant', 'Modifier ses propres rapports'),
  ('report:share', false, 'tenant', 'Partager un rapport Premium'),
  ('report:export', false, 'tenant', 'Exporter les rapports analytiques (Pro/Premium)'),
  ('audit:read', false, 'tenant', 'Consulter le journal d audit Premium'),
  -- Portabilité V4.2 (DEC-081..090) — propriétaire uniquement, non délégable aux rôles custom
  ('data:import', true, 'portability', 'Initier et prévisualiser un import de portabilité'),
  ('data:import:commit', true, 'portability', 'Valider le commit transactionnel d un import'),
  ('data:export', true, 'portability', 'Demander une archive ZIP de portabilité complète'),
  ('data:export:download', true, 'portability', 'Obtenir un lien éphémère de téléchargement ZIP'),
  -- Droits protégés non délégables (DEC-039)
  ('billing:change', true, 'tenant', 'Renouveler ou changer de formule'),
  ('payment_method:manage', true, 'tenant', 'Gérer les moyens de paiement'),
  ('integration_secret:manage', true, 'tenant', 'Gérer les secrets d intégration'),
  ('protected_rights:admin', true, 'tenant', 'Administrer les droits protégés'),
  ('ownership:transfer', true, 'tenant', 'Transférer la propriété du restaurant (reauth + TOTP)')
ON CONFLICT (code) DO UPDATE
  SET is_protected = EXCLUDED.is_protected,
      scope = EXCLUDED.scope,
      description = EXCLUDED.description;

-- 3. Rôles système (restaurant_id NULL) et rôles personnalisés Premium (restaurant_id NOT NULL)
CREATE TABLE IF NOT EXISTS roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid REFERENCES restaurants(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,48}$'),
  label text NOT NULL CHECK (char_length(trim(label)) BETWEEN 2 AND 80),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_system_scope_check CHECK (
    (is_system = true AND restaurant_id IS NULL)
    OR (is_system = false AND restaurant_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS roles_system_code_unique ON roles (code) WHERE restaurant_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS roles_tenant_code_unique ON roles (restaurant_id, code) WHERE restaurant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS roles_restaurant_idx ON roles (restaurant_id);

-- Seed des 3 rôles système standards (DEC-065) avec UUID déterministes
INSERT INTO roles (id, restaurant_id, code, label, is_system) VALUES
  ('00000000-0000-4000-8000-000000000001', NULL, 'owner', 'Propriétaire', true),
  ('00000000-0000-4000-8000-000000000002', NULL, 'manager', 'Manager', true),
  ('00000000-0000-4000-8000-000000000003', NULL, 'receptionist', 'Réceptionniste', true)
ON CONFLICT (id) DO NOTHING;

-- 4. Table d'association role_permissions + Trigger PostgreSQL anti-escalade DEC-039
CREATE TABLE IF NOT EXISTS role_permissions (
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES permission_catalog(code) ON DELETE RESTRICT,
  PRIMARY KEY (role_id, permission_code)
);

CREATE OR REPLACE FUNCTION prevent_protected_permission_delegation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_is_system boolean;
  v_role_code text;
  v_is_protected boolean;
BEGIN
  SELECT is_system, code INTO v_is_system, v_role_code
  FROM roles
  WHERE id = NEW.role_id;

  SELECT is_protected INTO v_is_protected
  FROM permission_catalog
  WHERE code = NEW.permission_code;

  IF v_is_protected IS TRUE AND NOT (v_is_system IS TRUE AND v_role_code = 'owner') THEN
    RAISE EXCEPTION 'PROTECTED_PERMISSION_NON_DELEGABLE: % ne peut pas être attribuée au rôle %',
      NEW.permission_code, COALESCE(v_role_code, NEW.role_id::text)
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_protected_permission_delegation ON role_permissions;
CREATE TRIGGER trg_prevent_protected_permission_delegation
  BEFORE INSERT OR UPDATE ON role_permissions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_protected_permission_delegation();

-- Seed matrice RBAC officielle V4.2 (06_Matrice_RBAC_et_securite.md §2)
-- Propriétaire : toutes les permissions du catalogue
INSERT INTO role_permissions (role_id, permission_code)
SELECT '00000000-0000-4000-8000-000000000001', code FROM permission_catalog
ON CONFLICT DO NOTHING;

-- Manager standard : opérations, salle, CRM, équipe (jamais de droit protégé DEC-039 ni role:write)
INSERT INTO role_permissions (role_id, permission_code) VALUES
  ('00000000-0000-4000-8000-000000000002', 'dashboard:read'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:read'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:create'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:update'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:confirm'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:reject'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:cancel'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:checkin'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:seat'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:complete'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:no_show'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:reassign'),
  ('00000000-0000-4000-8000-000000000002', 'reservation:recover'),
  ('00000000-0000-4000-8000-000000000002', 'table:read'),
  ('00000000-0000-4000-8000-000000000002', 'table:write'),
  ('00000000-0000-4000-8000-000000000002', 'zone:write'),
  ('00000000-0000-4000-8000-000000000002', 'schedule:write'),
  ('00000000-0000-4000-8000-000000000002', 'customer:read'),
  ('00000000-0000-4000-8000-000000000002', 'customer:write'),
  ('00000000-0000-4000-8000-000000000002', 'member:read'),
  ('00000000-0000-4000-8000-000000000002', 'member:invite'),
  ('00000000-0000-4000-8000-000000000002', 'member:suspend'),
  ('00000000-0000-4000-8000-000000000002', 'member:reactivate'),
  ('00000000-0000-4000-8000-000000000002', 'role:read'),
  ('00000000-0000-4000-8000-000000000002', 'report:read'),
  ('00000000-0000-4000-8000-000000000002', 'report:create'),
  ('00000000-0000-4000-8000-000000000002', 'report:edit_own'),
  ('00000000-0000-4000-8000-000000000002', 'report:share'),
  ('00000000-0000-4000-8000-000000000002', 'report:export')
ON CONFLICT DO NOTHING;

-- Réceptionniste standard : accueil/réservations, pas de gestion équipe ni opérations sensibles
INSERT INTO role_permissions (role_id, permission_code) VALUES
  ('00000000-0000-4000-8000-000000000003', 'dashboard:read'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:read'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:create'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:update'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:confirm'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:reject'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:cancel'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:checkin'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:seat'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:complete'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:no_show'),
  ('00000000-0000-4000-8000-000000000003', 'reservation:reassign'),
  ('00000000-0000-4000-8000-000000000003', 'table:read'),
  ('00000000-0000-4000-8000-000000000003', 'customer:read'),
  ('00000000-0000-4000-8000-000000000003', 'customer:write'),
  ('00000000-0000-4000-8000-000000000003', 'report:read')
ON CONFLICT DO NOTHING;

-- 5. Liaison memberships -> roles.id (avec support des rôles personnalisés 'custom')
ALTER TABLE memberships
  DROP CONSTRAINT IF EXISTS memberships_role_code_check;

ALTER TABLE memberships
  ADD CONSTRAINT memberships_role_code_check
  CHECK (role_code IN ('owner', 'manager', 'receptionist', 'custom'));

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS role_id uuid REFERENCES roles(id) ON DELETE RESTRICT;

-- Backfill atomique sous transaction migration (FORCE RLS réactivé immédiatement après)
ALTER TABLE memberships NO FORCE ROW LEVEL SECURITY;

UPDATE memberships
SET role_id = CASE role_code
  WHEN 'owner' THEN '00000000-0000-4000-8000-000000000001'::uuid
  WHEN 'manager' THEN '00000000-0000-4000-8000-000000000002'::uuid
  ELSE '00000000-0000-4000-8000-000000000003'::uuid
END
WHERE role_id IS NULL;

ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE memberships
  ALTER COLUMN role_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS memberships_role_id_idx ON memberships (role_id);

-- 6. Invitations J+7 (DEC-023, DEC-034, DEC-070)
CREATE TABLE IF NOT EXISTS invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  recipient_canonical text NOT NULL CHECK (char_length(trim(recipient_canonical)) >= 3),
  recipient_display text NOT NULL CHECK (char_length(trim(recipient_display)) >= 3),
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by_user_id text REFERENCES auth_user(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Empêche la duplication d'une même invitation pending par destinataire canonique et restaurant (DEC-070)
CREATE UNIQUE INDEX IF NOT EXISTS invitations_pending_unique_recipient
  ON invitations (restaurant_id, recipient_canonical)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS invitations_restaurant_status_idx
  ON invitations (restaurant_id, status, expires_at);

-- 7. Transferts ordinaires de propriété 48h (DEC-037, DEC-043, DEC-046, DEC-057, DEC-070)
CREATE TABLE IF NOT EXISTS ownership_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  from_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  to_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'awaiting_acceptance'
    CHECK (state IN ('awaiting_acceptance', 'completed', 'revoked', 'rejected', 'expired')),
  initiated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  owner_reauthenticated_at timestamptz NOT NULL,
  second_factor_verified_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ownership_transfers_distinct_users CHECK (from_user_id <> to_user_id),
  CONSTRAINT ownership_transfers_valid_window CHECK (expires_at > initiated_at)
);
-- Une seule demande en cours par restaurant (DEC-070)
CREATE UNIQUE INDEX IF NOT EXISTS ownership_transfers_one_pending_per_restaurant
  ON ownership_transfers (restaurant_id)
  WHERE state = 'awaiting_acceptance';
CREATE INDEX IF NOT EXISTS ownership_transfers_restaurant_idx
  ON ownership_transfers (restaurant_id, created_at DESC);

-- 8. Super Administration SaaS & Transfert exceptionnel double contrôle (DEC-067)
CREATE TABLE IF NOT EXISTS saas_admins (
  user_id text PRIMARY KEY REFERENCES auth_user(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ownership_recovery_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  target_new_owner_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  justification text NOT NULL CHECK (char_length(trim(justification)) >= 10),
  evidence_summary_redacted text NOT NULL CHECK (char_length(trim(evidence_summary_redacted)) >= 10),
  state text NOT NULL DEFAULT 'open'
    CHECK (state IN ('open', 'first_approved', 'completed', 'rejected')),
  opened_by_admin_id text NOT NULL REFERENCES saas_admins(user_id) ON DELETE RESTRICT,
  first_approver_admin_id text REFERENCES saas_admins(user_id) ON DELETE RESTRICT,
  first_approved_at timestamptz,
  second_approver_admin_id text REFERENCES saas_admins(user_id) ON DELETE RESTRICT,
  second_approved_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ownership_recovery_distinct_approvers CHECK (
    first_approver_admin_id IS NULL
    OR second_approver_admin_id IS NULL
    OR first_approver_admin_id <> second_approver_admin_id
  )
);
CREATE INDEX IF NOT EXISTS ownership_recovery_cases_restaurant_idx
  ON ownership_recovery_cases (restaurant_id, state);

-- 9. Droits minimaux pour ros_app
REVOKE INSERT, UPDATE, DELETE ON TABLE permission_catalog FROM ros_app;
GRANT SELECT ON TABLE permission_catalog TO ros_app;

REVOKE INSERT, UPDATE, DELETE ON TABLE saas_admins FROM ros_app;
GRANT SELECT ON TABLE saas_admins TO ros_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  roles,
  role_permissions,
  invitations,
  ownership_transfers,
  ownership_recovery_cases
TO ros_app;

-- 10. Politiques FORCE ROW LEVEL SECURITY sur TOUTES les nouvelles tables L02
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS roles_rls_select_policy ON roles;
CREATE POLICY roles_rls_select_policy ON roles
  FOR SELECT
  USING (
    is_system = true
    OR (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
  );
DROP POLICY IF EXISTS roles_rls_write_policy ON roles;
CREATE POLICY roles_rls_write_policy ON roles
  FOR ALL
  USING (
    is_system = false
    AND NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    is_system = false
    AND NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS role_permissions_rls_select_policy ON role_permissions;
CREATE POLICY role_permissions_rls_select_policy ON role_permissions
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM roles r
      WHERE r.id = role_permissions.role_id
        AND (
          r.is_system = true
          OR (
            NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
            AND r.restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
          )
        )
    )
  );
DROP POLICY IF EXISTS role_permissions_rls_write_policy ON role_permissions;
CREATE POLICY role_permissions_rls_write_policy ON role_permissions
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM roles r
      WHERE r.id = role_permissions.role_id
        AND r.is_system = false
        AND NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
        AND r.restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM roles r
      WHERE r.id = role_permissions.role_id
        AND r.is_system = false
        AND NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
        AND r.restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
  );

ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS invitations_rls_select_policy ON invitations;
CREATE POLICY invitations_rls_select_policy ON invitations
  FOR SELECT
  USING (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.invitation_token_hash', true), '') IS NOT NULL
      AND token_hash = NULLIF(current_setting('app.invitation_token_hash', true), '')
    )
  );
DROP POLICY IF EXISTS invitations_rls_write_policy ON invitations;
CREATE POLICY invitations_rls_write_policy ON invitations
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE ownership_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE ownership_transfers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ownership_transfers_rls_policy ON ownership_transfers;
CREATE POLICY ownership_transfers_rls_policy ON ownership_transfers
  USING (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        from_user_id = NULLIF(current_setting('app.user_id', true), '')
        OR to_user_id = NULLIF(current_setting('app.user_id', true), '')
      ELSE false
    END
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE ownership_recovery_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE ownership_recovery_cases FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ownership_recovery_cases_rls_policy ON ownership_recovery_cases;
CREATE POLICY ownership_recovery_cases_rls_policy ON ownership_recovery_cases
  USING (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  )
  WITH CHECK (
    NULLIF(current_setting('app.saas_admin_id', true), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM saas_admins sa
      WHERE sa.user_id = NULLIF(current_setting('app.saas_admin_id', true), '')
        AND sa.status = 'active'
    )
  );
