-- ==============================================================================
-- Migration 0001 — Lot 1 (L01) : Better Auth + Organisations + Restaurants + RLS
-- Exécutée exclusivement sous le rôle ros_migrator.
-- Toutes les tables métier/tenant sont protégées par FORCE ROW LEVEL SECURITY
-- appliqué au rôle applicatif non-superuser ros_app (NOSUPERUSER NOBYPASSRLS).
-- ==============================================================================

-- 1. Tables Better Auth (1.7 + plugin twoFactor)
CREATE TABLE IF NOT EXISTS auth_user (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  email_verified boolean NOT NULL DEFAULT false,
  image text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  two_factor_enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS auth_session (
  id text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  ip_address text,
  user_agent text,
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS auth_session_user_id_idx ON auth_session (user_id);

CREATE TABLE IF NOT EXISTS auth_account (
  id text PRIMARY KEY,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_account_user_id_idx ON auth_account (user_id);

CREATE TABLE IF NOT EXISTS auth_verification (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_verification_identifier_idx ON auth_verification (identifier);

CREATE TABLE IF NOT EXISTS auth_two_factor (
  id text PRIMARY KEY,
  secret text NOT NULL,
  backup_codes text NOT NULL,
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  verified boolean NOT NULL DEFAULT true,
  failed_verification_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz
);
CREATE INDEX IF NOT EXISTS auth_two_factor_user_id_idx ON auth_two_factor (user_id);
CREATE INDEX IF NOT EXISTS auth_two_factor_secret_idx ON auth_two_factor (secret);

-- 2. Tables Tenants & Identité L01
CREATE TABLE IF NOT EXISTS organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  trial_claimed_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_by_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS restaurants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 64),
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  timezone text NOT NULL DEFAULT 'Africa/Abidjan',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'suspended', 'closed')),
  activated_at timestamptz,
  primary_owner_user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS restaurants_slug_unique ON restaurants (slug);
CREATE INDEX IF NOT EXISTS restaurants_org_id_idx ON restaurants (organization_id);
CREATE INDEX IF NOT EXISTS restaurants_owner_idx ON restaurants (primary_owner_user_id);

CREATE TABLE IF NOT EXISTS memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE RESTRICT,
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  role_code text NOT NULL DEFAULT 'owner' CHECK (role_code IN ('owner', 'manager', 'receptionist')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'left')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS memberships_restaurant_user_unique ON memberships (restaurant_id, user_id);
CREATE INDEX IF NOT EXISTS memberships_user_active_idx ON memberships (user_id, status);

CREATE TABLE IF NOT EXISTS user_active_contexts (
  session_id text PRIMARY KEY REFERENCES auth_session(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  active_restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_active_contexts_user_idx ON user_active_contexts (user_id);

CREATE TABLE IF NOT EXISTS security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid REFERENCES restaurants(id) ON DELETE RESTRICT,
  user_id text REFERENCES auth_user(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  risk_level text NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
  outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'failed')),
  metadata_redacted jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_events_restaurant_created_idx ON security_events (restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS security_events_user_created_idx ON security_events (user_id, created_at DESC);

-- 3. Droits minimaux pour ros_app (security_events strictement APPEND-ONLY)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  auth_user,
  auth_session,
  auth_account,
  auth_verification,
  auth_two_factor,
  organizations,
  restaurants,
  memberships,
  user_active_contexts
TO ros_app;

REVOKE UPDATE, DELETE ON TABLE security_events FROM ros_app;
GRANT SELECT, INSERT ON TABLE security_events TO ros_app;

-- 4. FORCE ROW LEVEL SECURITY sur TOUTES les tables multi-tenant et de contexte
-- Règles non-récursives :
--   * Si app.tenant_id est défini -> verrouillage strict sur ce seul restaurant (zéro fuite cross-tenant).
--   * Sinon si app.user_id est défini -> contexte utilisateur (annuaire /api/v1/me & création org/resto).
--   * Si aucun des deux n'est défini -> 0 ligne lue, 0 écriture autorisée.

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS memberships_rls_policy ON memberships;
CREATE POLICY memberships_rls_policy ON memberships
  USING (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        user_id = NULLIF(current_setting('app.user_id', true), '')
      ELSE false
    END
  )
  WITH CHECK (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        user_id = NULLIF(current_setting('app.user_id', true), '')
      ELSE false
    END
  );

ALTER TABLE restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS restaurants_rls_policy ON restaurants;
CREATE POLICY restaurants_rls_policy ON restaurants
  USING (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        primary_owner_user_id = NULLIF(current_setting('app.user_id', true), '')
        OR EXISTS (
          SELECT 1
          FROM memberships m
          WHERE m.restaurant_id = restaurants.id
            AND m.user_id = NULLIF(current_setting('app.user_id', true), '')
            AND m.status = 'active'
        )
      ELSE false
    END
  )
  WITH CHECK (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        primary_owner_user_id = NULLIF(current_setting('app.user_id', true), '')
      ELSE false
    END
  );

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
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
    NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    AND created_by_user_id = NULLIF(current_setting('app.user_id', true), '')
  );

ALTER TABLE user_active_contexts ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_active_contexts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_active_contexts_rls_policy ON user_active_contexts;
CREATE POLICY user_active_contexts_rls_policy ON user_active_contexts
  USING (
    NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    AND user_id = NULLIF(current_setting('app.user_id', true), '')
  )
  WITH CHECK (
    NULLIF(current_setting('app.user_id', true), '') IS NOT NULL
    AND user_id = NULLIF(current_setting('app.user_id', true), '')
  );

ALTER TABLE security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS security_events_rls_policy ON security_events;
CREATE POLICY security_events_rls_policy ON security_events
  USING (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        restaurant_id IS NULL
        AND user_id = NULLIF(current_setting('app.user_id', true), '')
      ELSE false
    END
  )
  WITH CHECK (
    CASE
      WHEN NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL THEN
        restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
      WHEN NULLIF(current_setting('app.user_id', true), '') IS NOT NULL THEN
        user_id = NULLIF(current_setting('app.user_id', true), '')
      ELSE false
    END
  );
