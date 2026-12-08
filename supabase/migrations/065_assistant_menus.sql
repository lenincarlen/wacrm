-- ============================================================
-- 065 — Assistant menus and conversation building blocks
--
-- Fixed menus the system (never the AI) sends: a main menu and its
-- submenus, each option with an order, an on/off switch and an action.
-- Everything business-specific is per-account data.
--
--   assistant_menus          one main menu + any number of submenus;
--                            a menu can list today's rates as options
--   assistant_menu_options   ordered options with an action
--   assistant_configs        + building blocks for the AI instructions
--   conversations            + snapshot of the last menu sent, so a
--                              typed number resolves deterministically
-- ============================================================

-- 1) Menus ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS assistant_menus (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key           TEXT NOT NULL CHECK (key ~ '^[a-z0-9_-]{1,40}$'),
  name          TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  is_main       BOOLEAN NOT NULL DEFAULT false,
  intro         TEXT NOT NULL CHECK (length(btrim(intro)) > 0),
  footer        TEXT,
  button_label  TEXT NOT NULL DEFAULT 'Ver opciones'
                CHECK (length(button_label) BETWEEN 1 AND 20),
  -- 'transfer_rates' / 'currency_rates': today's usable rates of that
  -- kind are listed first, then the static options.
  rate_source   TEXT CHECK (rate_source IN ('transfer_rates', 'currency_rates')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, key),
  -- Target of the composite keys below: an option can only point at
  -- menus of its own account.
  UNIQUE (id, account_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS assistant_menus_one_main
  ON assistant_menus (account_id) WHERE is_main;

ALTER TABLE assistant_menus ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS assistant_menus_select ON assistant_menus;
CREATE POLICY assistant_menus_select ON assistant_menus FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS assistant_menus_insert ON assistant_menus;
CREATE POLICY assistant_menus_insert ON assistant_menus FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS assistant_menus_update ON assistant_menus;
CREATE POLICY assistant_menus_update ON assistant_menus FOR UPDATE
  USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS assistant_menus_delete ON assistant_menus;
CREATE POLICY assistant_menus_delete ON assistant_menus FOR DELETE
  USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON assistant_menus;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON assistant_menus
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 2) Menu options -----------------------------------------------------
--    action:
--      submenu  → send target_menu_id
--      text     → send reply_text as is
--      ai       → hand to the AI with `topic` as the chosen option
--      human    → hand over to an agent (reply_text optional)

CREATE TABLE IF NOT EXISTS assistant_menu_options (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  menu_id         UUID NOT NULL,
  position        INTEGER NOT NULL DEFAULT 0,
  label           TEXT NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 72),
  description     TEXT CHECK (description IS NULL OR length(description) <= 72),
  active          BOOLEAN NOT NULL DEFAULT true,
  action          TEXT NOT NULL CHECK (action IN ('submenu', 'text', 'ai', 'human')),
  target_menu_id  UUID,
  reply_text      TEXT,
  topic           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT assistant_menu_options_menu_fk
    FOREIGN KEY (menu_id, account_id)
    REFERENCES assistant_menus (id, account_id) ON DELETE CASCADE,
  CONSTRAINT assistant_menu_options_target_fk
    FOREIGN KEY (target_menu_id, account_id)
    REFERENCES assistant_menus (id, account_id) ON DELETE SET NULL (target_menu_id),
  CONSTRAINT assistant_menu_options_text_check
    CHECK (action <> 'text' OR length(btrim(coalesce(reply_text, ''))) > 0)
);

CREATE INDEX IF NOT EXISTS assistant_menu_options_menu
  ON assistant_menu_options (menu_id, position);

ALTER TABLE assistant_menu_options ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS assistant_menu_options_select ON assistant_menu_options;
CREATE POLICY assistant_menu_options_select ON assistant_menu_options FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS assistant_menu_options_insert ON assistant_menu_options;
CREATE POLICY assistant_menu_options_insert ON assistant_menu_options FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS assistant_menu_options_update ON assistant_menu_options;
CREATE POLICY assistant_menu_options_update ON assistant_menu_options FOR UPDATE
  USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS assistant_menu_options_delete ON assistant_menu_options;
CREATE POLICY assistant_menu_options_delete ON assistant_menu_options FOR DELETE
  USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON assistant_menu_options;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON assistant_menu_options
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 3) Building blocks for the assistant -------------------------------

ALTER TABLE assistant_configs
  ADD COLUMN IF NOT EXISTS enabled              BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS assistant_name       TEXT,
  ADD COLUMN IF NOT EXISTS tone                 TEXT,
  ADD COLUMN IF NOT EXISTS extra_rules          TEXT,
  ADD COLUMN IF NOT EXISTS faq                  JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS catalog_url          TEXT,
  ADD COLUMN IF NOT EXISTS max_transfer_eur     NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS rate_quote_template  TEXT,
  ADD COLUMN IF NOT EXISTS currency_quote_template TEXT,
  ADD COLUMN IF NOT EXISTS calc_note            TEXT,
  ADD COLUMN IF NOT EXISTS menu_repeat_limit    INTEGER NOT NULL DEFAULT 2;

DO $$ BEGIN
  ALTER TABLE assistant_configs ADD CONSTRAINT assistant_configs_faq_array
    CHECK (jsonb_typeof(faq) = 'array');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE assistant_configs ADD CONSTRAINT assistant_configs_max_transfer_check
    CHECK (max_transfer_eur IS NULL OR max_transfer_eur > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE assistant_configs ADD CONSTRAINT assistant_configs_menu_repeat_check
    CHECK (menu_repeat_limit BETWEEN 1 AND 10);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 4) Last menu sent, per conversation --------------------------------
--    last_menu = { "menu_id": uuid, "items": [{ "n": 1, "label": "…",
--    "option_id"?: uuid, "rate_id"?: uuid }] } — numbers resolve against
--    this snapshot, not against the current menu.

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS last_menu          JSONB,
  ADD COLUMN IF NOT EXISTS menu_repeat_count  INTEGER NOT NULL DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE conversations ADD CONSTRAINT conversations_last_menu_object
    CHECK (last_menu IS NULL OR jsonb_typeof(last_menu) = 'object');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 5) Atomic menu import ----------------------------------------------
--    Replaces every menu of the account in one transaction. Runs as the
--    caller (RLS applies) and requires an admin of that account. Option
--    targets are given by menu key.

CREATE OR REPLACE FUNCTION public.replace_assistant_menus(
  p_account_id UUID,
  p_menus JSONB
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  m JSONB;
  o JSONB;
  v_menu_id UUID;
  v_target UUID;
  v_pos INTEGER;
  v_count INTEGER := 0;
BEGIN
  IF NOT is_account_member(p_account_id, 'admin') THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_menus IS NULL OR jsonb_typeof(p_menus) <> 'array' THEN
    RAISE EXCEPTION 'menus must be an array' USING ERRCODE = '22023';
  END IF;

  DELETE FROM assistant_menus WHERE account_id = p_account_id;

  FOR m IN SELECT value FROM jsonb_array_elements(p_menus) LOOP
    INSERT INTO assistant_menus
      (account_id, key, name, is_main, intro, footer, button_label, rate_source)
    VALUES (
      p_account_id,
      m->>'key',
      m->>'name',
      COALESCE((m->>'is_main')::BOOLEAN, false),
      m->>'intro',
      NULLIF(btrim(COALESCE(m->>'footer', '')), ''),
      COALESCE(NULLIF(btrim(COALESCE(m->>'button_label', '')), ''), 'Ver opciones'),
      NULLIF(m->>'rate_source', '')
    );
    v_count := v_count + 1;
  END LOOP;

  FOR m IN SELECT value FROM jsonb_array_elements(p_menus) LOOP
    SELECT id INTO v_menu_id FROM assistant_menus
      WHERE account_id = p_account_id AND key = m->>'key';
    v_pos := 0;
    FOR o IN SELECT value FROM jsonb_array_elements(COALESCE(m->'options', '[]'::JSONB)) LOOP
      v_pos := v_pos + 1;
      v_target := NULL;
      IF NULLIF(o->>'target', '') IS NOT NULL THEN
        SELECT id INTO v_target FROM assistant_menus
          WHERE account_id = p_account_id AND key = o->>'target';
        IF v_target IS NULL THEN
          RAISE EXCEPTION 'Unknown target menu %', o->>'target' USING ERRCODE = '22023';
        END IF;
      END IF;
      INSERT INTO assistant_menu_options
        (account_id, menu_id, position, label, description, active, action,
         target_menu_id, reply_text, topic)
      VALUES (
        p_account_id,
        v_menu_id,
        v_pos,
        o->>'label',
        NULLIF(btrim(COALESCE(o->>'description', '')), ''),
        COALESCE((o->>'active')::BOOLEAN, true),
        o->>'action',
        v_target,
        NULLIF(btrim(COALESCE(o->>'reply_text', '')), ''),
        NULLIF(btrim(COALESCE(o->>'topic', '')), '')
      );
    END LOOP;
  END LOOP;

  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.replace_assistant_menus(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.replace_assistant_menus(UUID, JSONB) TO authenticated;

-- 6) redeem_invitation guards the new tables --------------------------
--    Body identical to migration 064 plus the two menu tables.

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
    UNION ALL SELECT 1 FROM assistant_menus WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM assistant_menu_options WHERE account_id = v_old_account_id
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
