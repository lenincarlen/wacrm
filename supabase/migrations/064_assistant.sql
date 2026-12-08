-- ============================================================
-- 064: data model for the business assistant (bot) and the
-- «Registros» panel. Replaces the Airtable tables of the previous
-- Make setup (Clientes, Sesiones, Solicitudes, Consentimientos,
-- Tasas, Errores) with account-scoped tables. Everything specific to
-- a business (texts, rates, hours) is data, not code.
--
-- Safe to re-run.
-- ============================================================

-- 1) Contacts: promotions consent + last channel ----------------------

ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS promo_consent TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS promo_consent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_channel TEXT;

DO $$ BEGIN
  ALTER TABLE contacts ADD CONSTRAINT contacts_promo_consent_check
    CHECK (promo_consent IN ('pending', 'yes', 'no'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE contacts ADD CONSTRAINT contacts_last_channel_check
    CHECK (last_channel IS NULL OR last_channel IN ('whatsapp', 'messenger', 'instagram'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2) Conversations: bot pause, service in progress, follow-up --------
--    Bot mode is derived, so there is one source of truth:
--      ai_autoreply_disabled = true      → human (fixed, until resumed)
--      bot_paused_until > now()          → human (temporary)
--      otherwise                         → bot

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS bot_paused_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS service_in_progress TEXT,
  ADD COLUMN IF NOT EXISTS collected_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS followup_sent_at TIMESTAMPTZ;

DO $$ BEGIN
  ALTER TABLE conversations ADD CONSTRAINT conversations_collected_data_object
    CHECK (jsonb_typeof(collected_data) = 'object');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3) Assistant configuration (one row per account) -------------------

CREATE TABLE IF NOT EXISTS assistant_configs (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  business_name        TEXT,
  address              TEXT,
  opening_hours        TEXT,
  timezone             TEXT NOT NULL DEFAULT 'Europe/Madrid',
  privacy_policy_url   TEXT,
  privacy_version      TEXT,
  human_pause_hours    INTEGER NOT NULL DEFAULT 12
                       CHECK (human_pause_hours BETWEEN 1 AND 168),
  optout_keywords      TEXT[] NOT NULL DEFAULT ARRAY['BAJA', 'STOP']::TEXT[],
  followup_enabled     BOOLEAN NOT NULL DEFAULT false,
  followup_min_hours   INTEGER NOT NULL DEFAULT 2 CHECK (followup_min_hours BETWEEN 1 AND 23),
  followup_max_hours   INTEGER NOT NULL DEFAULT 22 CHECK (followup_max_hours BETWEEN 1 AND 23),
  followup_start_hour  INTEGER NOT NULL DEFAULT 10 CHECK (followup_start_hour BETWEEN 0 AND 23),
  followup_end_hour    INTEGER NOT NULL DEFAULT 21 CHECK (followup_end_hour BETWEEN 1 AND 24),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT assistant_configs_followup_hours_check
    CHECK (followup_min_hours < followup_max_hours),
  CONSTRAINT assistant_configs_followup_window_check
    CHECK (followup_start_hour < followup_end_hour)
);

ALTER TABLE assistant_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS assistant_configs_select ON assistant_configs;
CREATE POLICY assistant_configs_select ON assistant_configs FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS assistant_configs_insert ON assistant_configs;
CREATE POLICY assistant_configs_insert ON assistant_configs FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS assistant_configs_update ON assistant_configs;
CREATE POLICY assistant_configs_update ON assistant_configs FOR UPDATE
  USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS assistant_configs_delete ON assistant_configs;
CREATE POLICY assistant_configs_delete ON assistant_configs FOR DELETE
  USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON assistant_configs;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON assistant_configs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 4) Rates of the day (transfers, currencies) and fixed information --
--    A transfer / currency rate is only used on the day in updated_on
--    (in the assistant's timezone); 'info' rows never expire.

CREATE TABLE IF NOT EXISTS rates (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  concept        TEXT NOT NULL CHECK (length(btrim(concept)) > 0),
  kind           TEXT NOT NULL CHECK (kind IN ('transfer', 'currency', 'info')),
  currency       TEXT,
  rate           NUMERIC(14, 4) CHECK (rate IS NULL OR rate > 0),
  threshold_eur  NUMERIC(12, 2) CHECK (threshold_eur IS NULL OR threshold_eur > 0),
  special_rate   NUMERIC(14, 4) CHECK (special_rate IS NULL OR special_rate > 0),
  condition      TEXT,
  updated_on     DATE,
  active         BOOLEAN NOT NULL DEFAULT true,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rates_special_pair_check
    CHECK ((threshold_eur IS NULL) = (special_rate IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_rates_account_order ON rates(account_id, kind, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rates_account_kind_concept
  ON rates(account_id, kind, lower(concept));

ALTER TABLE rates ENABLE ROW LEVEL SECURITY;

-- Staff update the day's rates, so agents can write them.
DROP POLICY IF EXISTS rates_select ON rates;
CREATE POLICY rates_select ON rates FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS rates_insert ON rates;
CREATE POLICY rates_insert ON rates FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS rates_update ON rates;
CREATE POLICY rates_update ON rates FOR UPDATE
  USING (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS rates_delete ON rates;
CREATE POLICY rates_delete ON rates FOR DELETE
  USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON rates;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON rates
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 5) Requests (one per service the customer asked for) ---------------

CREATE SEQUENCE IF NOT EXISTS assistant_request_number_seq;

CREATE TABLE IF NOT EXISTS assistant_requests (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  number              BIGINT NOT NULL DEFAULT nextval('assistant_request_number_seq'),
  contact_id          UUID REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id     UUID REFERENCES conversations(id) ON DELETE SET NULL,
  channel             TEXT CHECK (channel IS NULL OR channel IN ('whatsapp', 'messenger', 'instagram')),
  service             TEXT NOT NULL CHECK (length(btrim(service)) > 0),
  summary             TEXT,
  data                JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
  priority            TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  status              TEXT NOT NULL DEFAULT 'pending_agent'
                      CHECK (status IN ('pending_agent', 'in_progress', 'pending_customer', 'done')),
  contact_preference  TEXT CHECK (contact_preference IS NULL OR contact_preference IN ('chat', 'call')),
  call_phone          TEXT,
  call_slot           TEXT,
  assigned_to         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  closed_at           TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER SEQUENCE assistant_request_number_seq OWNED BY assistant_requests.number;

CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_requests_number ON assistant_requests(number);
CREATE INDEX IF NOT EXISTS idx_assistant_requests_account_status
  ON assistant_requests(account_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assistant_requests_conversation
  ON assistant_requests(conversation_id) WHERE conversation_id IS NOT NULL;

ALTER TABLE assistant_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS assistant_requests_select ON assistant_requests;
CREATE POLICY assistant_requests_select ON assistant_requests FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS assistant_requests_insert ON assistant_requests;
CREATE POLICY assistant_requests_insert ON assistant_requests FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS assistant_requests_update ON assistant_requests;
CREATE POLICY assistant_requests_update ON assistant_requests FOR UPDATE
  USING (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS assistant_requests_delete ON assistant_requests;
CREATE POLICY assistant_requests_delete ON assistant_requests FOR DELETE
  USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON assistant_requests;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON assistant_requests
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 6) Consent events (proof of every opt-in / opt-out) ----------------
--    Append-only evidence: members can read it; only the server
--    (service role) writes it. No update or delete policies.

CREATE TABLE IF NOT EXISTS consent_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id       UUID REFERENCES contacts(id) ON DELETE CASCADE,
  value            TEXT NOT NULL CHECK (value IN ('yes', 'no')),
  action           TEXT NOT NULL CHECK (action IN ('opt_in', 'opt_out', 'answer')),
  channel          TEXT CHECK (channel IS NULL OR channel IN ('whatsapp', 'messenger', 'instagram')),
  source_text      TEXT,
  privacy_version  TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_consent_events_account_created
  ON consent_events(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_consent_events_contact
  ON consent_events(contact_id, created_at DESC);

ALTER TABLE consent_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS consent_events_select ON consent_events;
CREATE POLICY consent_events_select ON consent_events FOR SELECT
  USING (is_account_member(account_id));

-- 7) Assistant errors -------------------------------------------------

CREATE TABLE IF NOT EXISTS assistant_errors (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id  UUID REFERENCES conversations(id) ON DELETE SET NULL,
  kind             TEXT NOT NULL,
  detail           TEXT,
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed')),
  reviewed_at      TIMESTAMPTZ,
  reviewed_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assistant_errors_account_status
  ON assistant_errors(account_id, status, created_at DESC);

ALTER TABLE assistant_errors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS assistant_errors_select ON assistant_errors;
CREATE POLICY assistant_errors_select ON assistant_errors FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS assistant_errors_update ON assistant_errors;
CREATE POLICY assistant_errors_update ON assistant_errors FOR UPDATE
  USING (is_account_member(account_id, 'agent'));

-- 8) redeem_invitation guards the new tables --------------------------
--    Body identical to migration 062 plus the five new tables.

CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM channel_connections WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM assistant_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM rates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM assistant_requests WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM consent_events WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM assistant_errors WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;
ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
