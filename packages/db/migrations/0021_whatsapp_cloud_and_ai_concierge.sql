-- ==============================================================================
-- Migration 0021 — Vague 3 : WhatsApp officiel (Meta Cloud API) & Agent IA 24h/24
--   - restaurants : opt-in explicite WhatsApp (DEC-071), activation Agent IA,
--     instructions personnalisées (menu, FAQ, parking, terrasse), plafond mensuel
--     anti-abus, et identifiants Meta Cloud API chiffrés en AES-256-GCM.
--   - whatsapp_conversations : fils clients (WhatsApp réel + bac à sable démo)
--     avec bouton de reprise en main humaine (`ai_paused_by_staff`).
--   - whatsapp_messages : historique horodaté avec déduplication `provider_message_id`.
--   - whatsapp_usage_monthly : compteur mensuel atomique anti-dépassement de budget.
--   - Isolation stricte `FORCE ROW LEVEL SECURITY` (`app.tenant_id`) sur les 3 tables.
-- Exécutée exclusivement sous le rôle ros_migrator.
-- ==============================================================================

-- 1. Colonnes de configuration WhatsApp & Agent IA sur `restaurants`
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS whatsapp_notifications_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS whatsapp_ai_agent_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id text NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_display_phone text NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_access_token_enc text NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_app_secret_enc text NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_verify_token_enc text NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_ai_custom_instructions text NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_monthly_msg_cap integer NOT NULL DEFAULT 500;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_wa_instructions_len_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_wa_instructions_len_check
      CHECK (
        whatsapp_ai_custom_instructions IS NULL
        OR char_length(whatsapp_ai_custom_instructions) <= 1200
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_wa_monthly_cap_check'
  ) THEN
    ALTER TABLE restaurants
      ADD CONSTRAINT restaurants_wa_monthly_cap_check
      CHECK (whatsapp_monthly_msg_cap BETWEEN 50 AND 50000);
  END IF;
END $$;

-- 2. Conversations WhatsApp & Sandbox par restaurant
CREATE TABLE IF NOT EXISTS whatsapp_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  guest_phone_e164 text NOT NULL CHECK (guest_phone_e164 ~ '^\+[1-9][0-9]{6,15}$'),
  guest_name text NULL CHECK (guest_name IS NULL OR char_length(trim(guest_name)) <= 120),
  locale text NOT NULL DEFAULT 'fr' CHECK (locale IN ('fr', 'en')),
  channel_source text NOT NULL DEFAULT 'whatsapp' CHECK (
    channel_source IN ('whatsapp', 'sandbox')
  ),
  ai_paused_by_staff boolean NOT NULL DEFAULT false,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_conversations_tenant_id_unique UNIQUE (restaurant_id, id),
  CONSTRAINT whatsapp_conversations_guest_unique UNIQUE (
    restaurant_id,
    guest_phone_e164,
    channel_source
  )
);

CREATE INDEX IF NOT EXISTS whatsapp_conversations_tenant_last_msg_idx
  ON whatsapp_conversations (restaurant_id, last_message_at DESC);

-- 3. Messages entrants / sortants (Agent IA, notifications, équipe, client)
CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  sender_kind text NOT NULL CHECK (
    sender_kind IN ('guest', 'ai_agent', 'staff', 'system_notification')
  ),
  body_text text NOT NULL CHECK (char_length(body_text) BETWEEN 1 AND 4096),
  provider_message_id text NULL CHECK (
    provider_message_id IS NULL OR char_length(trim(provider_message_id)) BETWEEN 2 AND 180
  ),
  delivery_state text NOT NULL DEFAULT 'sent' CHECK (
    delivery_state IN ('received', 'queued', 'sent', 'delivered', 'failed', 'simulated')
  ),
  linked_reservation_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_messages_conv_fk
    FOREIGN KEY (restaurant_id, conversation_id)
    REFERENCES whatsapp_conversations (restaurant_id, id)
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_provider_dedup_idx
  ON whatsapp_messages (restaurant_id, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS whatsapp_messages_conv_created_idx
  ON whatsapp_messages (restaurant_id, conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS whatsapp_messages_rate_limit_idx
  ON whatsapp_messages (restaurant_id, conversation_id, sender_kind, created_at DESC);

-- 4. Compteur mensuel atomique anti-abus
CREATE TABLE IF NOT EXISTS whatsapp_usage_monthly (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  month_key text NOT NULL CHECK (month_key ~ '^\d{4}-\d{2}$'),
  outbound_notifications_count integer NOT NULL DEFAULT 0 CHECK (
    outbound_notifications_count >= 0
  ),
  ai_replies_count integer NOT NULL DEFAULT 0 CHECK (ai_replies_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, month_key)
);

-- 5. Privilèges `ros_app` & `FORCE ROW LEVEL SECURITY`
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE whatsapp_conversations, whatsapp_messages TO ros_app;
GRANT SELECT, INSERT, UPDATE ON TABLE whatsapp_usage_monthly TO ros_app;

ALTER TABLE whatsapp_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_conversations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS whatsapp_conversations_tenant_policy ON whatsapp_conversations;
CREATE POLICY whatsapp_conversations_tenant_policy ON whatsapp_conversations
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_messages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS whatsapp_messages_tenant_policy ON whatsapp_messages;
CREATE POLICY whatsapp_messages_tenant_policy ON whatsapp_messages
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE whatsapp_usage_monthly ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_usage_monthly FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS whatsapp_usage_monthly_tenant_policy ON whatsapp_usage_monthly;
CREATE POLICY whatsapp_usage_monthly_tenant_policy ON whatsapp_usage_monthly
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL
    AND restaurant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
