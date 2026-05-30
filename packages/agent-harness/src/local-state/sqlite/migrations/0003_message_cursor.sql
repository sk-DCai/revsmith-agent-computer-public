-- Cutover C6 (v3 `message_cursor`) — the per-conversation message-pull cursor.
--
-- DP-05-d (LOCKED): forward-only numbered migrations. NEVER add DROP / ALTER to
-- 0001_init.sql or 0002_messages.sql; this is the additive follow-up migration.
--
-- This is the slim survivor of the deleted mutable-entity delta sync. The
-- insert-only message pull (the ONLY retained pull —
-- message-persistence-and-memory-changes.md §5) advances `last_seq` here so it
-- only fetches inserts it does not already have. `MessageCursorStore`
-- reads/writes this table.
--
-- `last_rev` is retained nullable for the row shape but is never set
-- post-cutover (the mutable families that used it are gone). The mutable-mirror
-- tables (`sync_tasks` / `sync_approvals` / `sync_schedules`) that formerly
-- shared this migration are deleted: tasks/approvals/schedules are read live
-- from Convex (C1) and written directly to Convex (C2/C3).
--
-- NOTE: at runtime the migration runner applies the inline
-- MESSAGE_CURSOR_SCHEMA_SQL const in migrations/index.ts (the package ships TS
-- source, not bundled .sql); this file is the canonical, reviewable DDL and
-- MUST be kept byte-identical to that const (same convention 0001_init.sql /
-- 0002_messages.sql follow).

CREATE TABLE sync_cursors (
  scope_key   TEXT PRIMARY KEY,   -- e.g. "msg:<conversationId>"
  last_rev    INTEGER,            -- retained nullable; never set post-cutover
  last_seq    INTEGER,            -- highest applied insert seq (messages)
  updated_at  TEXT    NOT NULL
);
