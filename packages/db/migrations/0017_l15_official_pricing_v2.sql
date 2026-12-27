-- ==============================================================================
-- Migration 0017 — Lot 15 (L15) : Grille tarifaire officielle approuvée (v2)
--   - Conserve intégralement les versions v1 historiques immuables (price_amount NULL)
--   - Ajoute la version v2 officiellement validée par le propriétaire (DEC-076) :
--       * Starter : 15 000 XOF / mois
--       * Pro     : 39 000 XOF / mois
--       * Premium : 79 000 XOF / mois
--   - Idempotente (ON CONFLICT DO NOTHING) et lecture seule pour ros_app.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
SELECT
  '12000000-0000-4000-8000-000000000001'::uuid,
  plan_id,
  plan_code,
  2,
  entitlements,
  15000,
  'XOF',
  true
FROM plan_versions
WHERE plan_code = 'starter' AND version = 1
ON CONFLICT (plan_id, version) DO NOTHING;

INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
SELECT
  '12000000-0000-4000-8000-000000000002'::uuid,
  plan_id,
  plan_code,
  2,
  entitlements,
  39000,
  'XOF',
  true
FROM plan_versions
WHERE plan_code = 'pro' AND version = 1
ON CONFLICT (plan_id, version) DO NOTHING;

INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
SELECT
  '12000000-0000-4000-8000-000000000003'::uuid,
  plan_id,
  plan_code,
  2,
  entitlements,
  79000,
  'XOF',
  true
FROM plan_versions
WHERE plan_code = 'premium' AND version = 1
ON CONFLICT (plan_id, version) DO NOTHING;
