-- ==============================================================================
-- Restaurant OS — Support fournisseur paiement Jèko live (non destructif)
-- Étend `payment_attempts.provider` pour autoriser `'jeko'` aux côtés de `'jeko_simulator'`
-- et ajoute `provider_order_reference` pour la corrélation RLS des webhooks Jèko
-- (en-tête `Jeko-Event: TRANSACTION_COMPLETED` qui transmet `reference` = `order_reference`).
-- ==============================================================================

ALTER TABLE payment_attempts
  DROP CONSTRAINT IF EXISTS payment_attempts_provider_check;

ALTER TABLE payment_attempts
  ADD CONSTRAINT payment_attempts_provider_check
  CHECK (provider IN ('jeko_simulator', 'jeko'));

ALTER TABLE payment_attempts
  ADD COLUMN IF NOT EXISTS provider_order_reference text NULL
  CHECK (
    provider_order_reference IS NULL
    OR char_length(trim(provider_order_reference)) BETWEEN 4 AND 128
  );

CREATE UNIQUE INDEX IF NOT EXISTS pa_provider_order_ref_unique
  ON payment_attempts (provider, provider_order_reference)
  WHERE provider_order_reference IS NOT NULL;

DROP POLICY IF EXISTS payment_attempts_rls_policy ON payment_attempts;
CREATE POLICY payment_attempts_rls_policy ON payment_attempts
  USING (
    (
      NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
      AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    OR (
      NULLIF(current_setting('app.webhook_provider_ref', true), '') IS NOT NULL
      AND (
        provider_ref = NULLIF(current_setting('app.webhook_provider_ref', true), '')
        OR provider_order_reference = NULLIF(current_setting('app.webhook_provider_ref', true), '')
      )
    )
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
