-- ============================================================
-- 061_ai_reply_limits
--
-- Widens the per-conversation auto-reply cap from 1–20 to 1–500.
--
-- 029 capped `ai_configs.auto_reply_max_per_conversation` at 20, which
-- suits a bot that answers a couple of FAQs and then hands off. A
-- business assistant that walks the customer through menus, rates and
-- data collection needs dozens of turns per conversation, and hitting
-- the cap silently stops the bot mid-conversation.
--
-- The cap stays mandatory (it bounds token spend on the account's own
-- key); only its upper limit changes. Existing values are untouched.
--
-- Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE ai_configs
  DROP CONSTRAINT IF EXISTS ai_configs_auto_reply_max_per_conversation_check;

ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_auto_reply_max_per_conversation_check
  CHECK (auto_reply_max_per_conversation BETWEEN 1 AND 500);
