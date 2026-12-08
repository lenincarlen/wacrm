-- ============================================================
-- 063: remember which Messenger page / Instagram account a
-- conversation arrived through, so replies go out through the same
-- connection.
--
-- Messenger PSIDs and Instagram IGSIDs are scoped to one page / IG
-- account. An account with several pages must answer each thread from
-- the page the customer wrote to. WhatsApp conversations leave the
-- column NULL.
--
-- Safe to re-run.
-- ============================================================

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS channel_connection_id UUID
    REFERENCES channel_connections(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_channel_connection
  ON conversations(channel_connection_id)
  WHERE channel_connection_id IS NOT NULL;
