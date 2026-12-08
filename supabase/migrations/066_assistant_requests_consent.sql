-- ============================================================
-- 066: requests, promotions consent, opt-out and media for the
-- business assistant.
--
--   1. Texts the assistant sends by itself, configurable per account
--      (empty = the built-in default in src/lib/assistant/texts.ts).
--   2. A new request (assistant_requests) notifies the team: one
--      notification per owner / admin / agent of the account, shown in
--      the bell. High priority requests use their own type.
--   3. Index to find the open requests of a conversation (the bot
--      does not open a second request for the same thing).
--
-- No new tables. Safe to re-run.
-- ============================================================

-- 1) Configurable texts ------------------------------------------------

ALTER TABLE assistant_configs
  ADD COLUMN IF NOT EXISTS promo_question TEXT,
  ADD COLUMN IF NOT EXISTS optout_reply   TEXT,
  ADD COLUMN IF NOT EXISTS audio_reply    TEXT,
  ADD COLUMN IF NOT EXISTS media_reply    TEXT,
  ADD COLUMN IF NOT EXISTS ongoing_reply  TEXT;

DO $$ BEGIN
  ALTER TABLE assistant_configs ADD CONSTRAINT assistant_configs_texts_length_check
    CHECK (
      coalesce(length(promo_question), 0) <= 1000
      AND coalesce(length(optout_reply), 0) <= 1000
      AND coalesce(length(audio_reply), 0) <= 1000
      AND coalesce(length(media_reply), 0) <= 1000
      AND coalesce(length(ongoing_reply), 0) <= 1000
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2) Team notification for new requests -------------------------------

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'assistant_request', 'assistant_request_urgent'));

CREATE OR REPLACE FUNCTION public.notify_assistant_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_contact_name TEXT;
BEGIN
  IF NEW.contact_id IS NOT NULL THEN
    SELECT COALESCE(NULLIF(name, ''), phone) INTO v_contact_name
    FROM contacts WHERE id = NEW.contact_id AND account_id = NEW.account_id;
  END IF;

  -- Title carries the data (reference and service); the UI translates
  -- the words around it. Body: who and what, as the bot summarised it.
  INSERT INTO notifications (
    account_id, user_id, type, conversation_id, contact_id,
    actor_user_id, title, body
  )
  SELECT
    NEW.account_id,
    p.user_id,
    CASE WHEN NEW.priority = 'high' THEN 'assistant_request_urgent' ELSE 'assistant_request' END,
    NEW.conversation_id,
    NEW.contact_id,
    NULL,
    '#' || NEW.number || ' · ' || NEW.service,
    NULLIF(left(
      COALESCE(v_contact_name, '') ||
      CASE WHEN v_contact_name IS NOT NULL AND NEW.summary IS NOT NULL THEN ': ' ELSE '' END ||
      COALESCE(NEW.summary, ''),
      500
    ), '')
  FROM profiles p
  WHERE p.account_id = NEW.account_id
    AND p.account_role IN ('owner', 'admin', 'agent');

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never let a notification failure lose the request itself.
  RAISE WARNING 'Failed to notify request %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.notify_assistant_request() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.notify_assistant_request() FROM PUBLIC;

DROP TRIGGER IF EXISTS on_assistant_request_created ON assistant_requests;
CREATE TRIGGER on_assistant_request_created
  AFTER INSERT ON assistant_requests
  FOR EACH ROW EXECUTE FUNCTION public.notify_assistant_request();

-- 3) Open requests of a conversation ----------------------------------

CREATE INDEX IF NOT EXISTS idx_assistant_requests_conversation_open
  ON assistant_requests(conversation_id, service)
  WHERE status <> 'done';
