-- ============================================================
-- 062_multichannel
--
-- Facebook Messenger and Instagram Direct alongside WhatsApp.
--
--   1. conversations.channel ('whatsapp' | 'messenger' | 'instagram').
--      Every existing row is WhatsApp, which is the column default.
--      The one-conversation-per-contact guarantee from migration 036
--      becomes one per (contact, channel), so a person can hold a
--      WhatsApp thread and an Instagram thread at the same time.
--   2. merge_duplicate_conversations() (migration 036) is redefined to
--      group by channel too, so a re-run can never fold an Instagram
--      thread into a WhatsApp one.
--   3. contacts gain the Messenger page-scoped ID (PSID) and the
--      Instagram-scoped ID (IGSID) + username as identities, each
--      unique per account — same pattern migration 040 used for the
--      WhatsApp BSUID. These customers arrive without a phone number,
--      so `phone` holds '' for them, which migration 022's partial
--      unique index already tolerates.
--   4. channel_connections: the Facebook Page / Instagram professional
--      account wired to an account, with its Page access token
--      encrypted by the app (ENCRYPTION_KEY), like whatsapp_config.
--      A page or Instagram account can feed only one account, because
--      inbound webhooks are routed by those IDs.
--
-- Idempotent. Additive apart from swapping the conversations unique
-- index for a wider one, which every existing row already satisfies.
-- ============================================================

-- 1) conversations.channel ------------------------------------------------

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_channel_check'
  ) THEN
    ALTER TABLE conversations
      ADD CONSTRAINT conversations_channel_check
      CHECK (channel IN ('whatsapp', 'messenger', 'instagram'));
  END IF;
END $$;

COMMENT ON COLUMN conversations.channel IS
  'Messaging channel of this thread: whatsapp, messenger or instagram. One conversation per (account, contact, channel).';

CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_account_contact_channel
  ON conversations (account_id, contact_id, channel);
DROP INDEX IF EXISTS idx_conversations_account_contact;

-- Inbox channel filter.
CREATE INDEX IF NOT EXISTS idx_conversations_account_channel
  ON conversations (account_id, channel);

-- 2) merge_duplicate_conversations groups per channel ---------------------
--    Body identical to migration 036 except the GROUP BY.

CREATE OR REPLACE FUNCTION public.merge_duplicate_conversations()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_group    RECORD;
  v_survivor UUID;
  v_losers   UUID[];
  v_all      UUID[];
  v_merged   INTEGER := 0;
BEGIN
  FOR v_group IN
    SELECT account_id,
           contact_id,
           channel,
           array_agg(id ORDER BY created_at ASC, id ASC) AS ids,
           COALESCE(SUM(unread_count), 0)                AS total_unread
    FROM conversations
    GROUP BY account_id, contact_id, channel
    HAVING count(*) > 1
  LOOP
    v_all      := v_group.ids;
    v_survivor := v_all[1];
    v_losers   := v_all[2:array_length(v_all, 1)];

    UPDATE messages          SET conversation_id = v_survivor WHERE conversation_id = ANY(v_losers);
    UPDATE message_reactions SET conversation_id = v_survivor WHERE conversation_id = ANY(v_losers);
    UPDATE deals             SET conversation_id = v_survivor WHERE conversation_id = ANY(v_losers);
    UPDATE flow_runs         SET conversation_id = v_survivor WHERE conversation_id = ANY(v_losers);
    UPDATE notifications     SET conversation_id = v_survivor WHERE conversation_id = ANY(v_losers);
    UPDATE ai_usage_log      SET conversation_id = v_survivor WHERE conversation_id = ANY(v_losers);

    UPDATE conversations c
    SET unread_count      = v_group.total_unread,
        last_message_text = lm.content_text,
        last_message_at   = lm.created_at,
        updated_at        = NOW()
    FROM (
      SELECT content_text, created_at
      FROM messages
      WHERE conversation_id = v_survivor
      ORDER BY created_at DESC
      LIMIT 1
    ) lm
    WHERE c.id = v_survivor;

    UPDATE conversations
    SET unread_count = v_group.total_unread,
        updated_at   = NOW()
    WHERE id = v_survivor
      AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id = v_survivor);

    DELETE FROM conversations WHERE id = ANY(v_losers);

    v_merged := v_merged + COALESCE(array_length(v_losers, 1), 0);
  END LOOP;

  RETURN v_merged;
END;
$$;

ALTER FUNCTION public.merge_duplicate_conversations() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.merge_duplicate_conversations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_duplicate_conversations() TO service_role;

-- 3) contact identities for Messenger and Instagram -----------------------

ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS messenger_psid TEXT,
  ADD COLUMN IF NOT EXISTS instagram_igsid TEXT,
  ADD COLUMN IF NOT EXISTS instagram_username TEXT;

COMMENT ON COLUMN contacts.messenger_psid IS
  'Facebook Messenger page-scoped user ID (PSID). Inbound key for Messenger; unique per account.';
COMMENT ON COLUMN contacts.instagram_igsid IS
  'Instagram-scoped user ID (IGSID). Inbound key for Instagram Direct; unique per account.';
COMMENT ON COLUMN contacts.instagram_username IS
  'Instagram username without the @. Display only — users can change it, so it never keys a contact.';

CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_account_messenger_psid
  ON contacts (account_id, messenger_psid)
  WHERE messenger_psid IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_account_instagram_igsid
  ON contacts (account_id, instagram_igsid)
  WHERE instagram_igsid IS NOT NULL;

-- 4) channel_connections --------------------------------------------------

CREATE TABLE IF NOT EXISTS channel_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- Admin who connected it. Inbound contacts/conversations use it as
  -- their NOT NULL user_id, like whatsapp_config's owner.
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('messenger', 'instagram')),
  -- Facebook Page the channel runs through. Instagram messaging also
  -- goes through the Page the professional account is linked to.
  page_id TEXT NOT NULL,
  page_name TEXT,
  instagram_account_id TEXT,
  instagram_username TEXT,
  -- Page access token, AES-256-GCM encrypted by the app. Never plaintext.
  access_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected'
    CHECK (status IN ('connected', 'disconnected')),
  connected_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT channel_connections_instagram_account_check
    CHECK (channel <> 'instagram' OR instagram_account_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_channel_connections_account
  ON channel_connections (account_id);

-- Inbound routing keys: Messenger webhooks carry the Page ID,
-- Instagram webhooks the Instagram account ID.
CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_connections_messenger_page
  ON channel_connections (page_id)
  WHERE channel = 'messenger';
CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_connections_instagram_account
  ON channel_connections (instagram_account_id)
  WHERE channel = 'instagram';

ALTER TABLE channel_connections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS channel_connections_select ON channel_connections;
CREATE POLICY channel_connections_select ON channel_connections FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS channel_connections_insert ON channel_connections;
CREATE POLICY channel_connections_insert ON channel_connections FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS channel_connections_update ON channel_connections;
CREATE POLICY channel_connections_update ON channel_connections FOR UPDATE
  USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS channel_connections_delete ON channel_connections;
CREATE POLICY channel_connections_delete ON channel_connections FOR DELETE
  USING (is_account_member(account_id, 'admin'));

-- 5) redeem_invitation guards channel_connections ---------------------
--    Body identical to migration 047 plus one line: a personal account
--    that already has a connected Page / Instagram account is not
--    empty, so accepting an invite must not delete it.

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
