-- P1 (message-persistence rebuild) — SQLite `messages` read model.
--
-- DP-05-d (LOCKED): forward-only numbered migrations. NEVER add DROP / ALTER to
-- 0001_init.sql; this is the additive follow-up migration. NEVER edit the
-- INITIAL_SCHEMA_SQL const that mirrors 0001.
--
-- This table is a SUBSET of the Convex `messages` shape (contract §6): the
-- message-relevant slice the desktop renders, holding sanitized `uiParts`. It is
-- insert-only / UPSERT-by-id — messages are immutable (contract §5), so there is
-- NO `rev` column and NO tombstone column (mutable entities get those in P3).
--
-- `commit_seq` is nullable here: P1 writes finalized parts at part boundaries
-- without a commit-boundary seq; P2 (outbox + commit projection) populates it.
-- Adding the column now avoids a second migration (forward-only, never ALTER).
--
-- NOTE: at runtime the migration runner applies the inline MESSAGES_SCHEMA_SQL
-- const in migrations/index.ts (the package ships TS source, not bundled .sql);
-- this file is the canonical, reviewable DDL and MUST be kept byte-identical to
-- that const (same convention 0001_init.sql follows vs INITIAL_SCHEMA_SQL).

CREATE TABLE messages (
  message_id          TEXT PRIMARY KEY,      -- stable id (Convex Id after sync, or local uuid pre-sync)
  conversation_id     TEXT    NOT NULL,
  org_id              TEXT    NOT NULL,
  employee_id         TEXT,
  task_id             TEXT,
  agent_run_id        TEXT,                  -- ties parts to the run that produced them
  role                TEXT    NOT NULL,      -- "user" | "assistant" | "system" (UIMessage roles)
  kind                TEXT    NOT NULL,      -- chat | tool | plan | approval | artifact | system | ...
  channel             TEXT    NOT NULL DEFAULT 'dashboard',
  content             TEXT    NOT NULL,      -- contentFromParts(uiParts)
  ui_parts_json       TEXT    NOT NULL,      -- sanitized UIMessage.parts (JSON array)
  request_id          TEXT,                  -- dashboard idempotency
  external_message_id TEXT,                  -- channel idempotency (set on synced rows)
  commit_seq          INTEGER,               -- commit-boundary seq within agent_run_id (P2 populates; nullable in P1)
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id, created_at);
CREATE UNIQUE INDEX idx_messages_conv_request ON messages(conversation_id, request_id)
  WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX idx_messages_conv_external ON messages(conversation_id, external_message_id)
  WHERE external_message_id IS NOT NULL;
CREATE INDEX idx_messages_run ON messages(agent_run_id, commit_seq);
