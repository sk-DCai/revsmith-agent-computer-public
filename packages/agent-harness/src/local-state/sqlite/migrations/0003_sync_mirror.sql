-- P3 (mutable-entity delta sync) — SQLite mirror tables + per-scope cursors.
--
-- DP-05-d (LOCKED): forward-only numbered migrations. NEVER add DROP / ALTER to
-- 0001_init.sql or 0002_messages.sql; this is the additive follow-up migration.
--
-- These tables mirror the user's OWN conversations' mutable entities (tasks,
-- approvals, schedules) pulled down from Convex (contract §5 "the desktop
-- mirrors only the user's own conversations ... plus those conversations' tasks,
-- approvals, and schedules"). Unlike the insert-only `messages` table, mutable
-- entities carry the sync fields the delta protocol needs:
--   - `rev`        — server-assigned monotonic revision; last-write compares rev
--   - `deleted_at` — soft-delete tombstone (never hard-deleted on the server)
-- The apply rule (sqlite-sync-store.ts) overwrites a local row ONLY when the
-- incoming rev is strictly greater; a local unsynced edit (rev IS NULL) survives
-- a stale pull and is pushed via the outbox, where the server assigns its rev.
--
-- Derived counters (approvalCount / pendingApprovalCount / subTaskCount) are
-- NOT columns here — they are server-recomputed projections and never synced
-- (contract §5). They render from `payload_json` (which excludes them) when the
-- UI needs an optimistic value.
--
-- `request_id` is the local-origin idempotency key: a desktop-created row pushed
-- up then echoed back through Convex is matched on `request_id` so it lands
-- once (contract §5 dedupe / P3 Risk 3).
--
-- NOTE: at runtime the migration runner applies the inline SYNC_MIRROR_SCHEMA_SQL
-- const in migrations/index.ts (the package ships TS source, not bundled .sql);
-- this file is the canonical, reviewable DDL and MUST be kept byte-identical to
-- that const (same convention 0001_init.sql / 0002_messages.sql follow).

CREATE TABLE sync_tasks (
  task_id         TEXT PRIMARY KEY,      -- Convex Id after sync, or local uuid pre-sync
  conversation_id TEXT    NOT NULL,      -- pull scope key for tasks
  org_id          TEXT    NOT NULL,
  status          TEXT    NOT NULL,
  title           TEXT,
  description     TEXT,
  rev             INTEGER,               -- server-assigned monotonic rev; NULL = local unsynced edit
  deleted_at      INTEGER,              -- tombstone (server ms); NULL = live row
  payload_json    TEXT    NOT NULL,      -- full renderable product slice (no derived counters)
  request_id      TEXT,                  -- local-origin idempotency for echo dedupe
  updated_at      TEXT    NOT NULL       -- local write time (ISO)
);
CREATE INDEX idx_sync_tasks_conv ON sync_tasks(conversation_id, updated_at);
CREATE UNIQUE INDEX idx_sync_tasks_conv_request ON sync_tasks(conversation_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE TABLE sync_approvals (
  approval_id     TEXT PRIMARY KEY,
  conversation_id TEXT    NOT NULL,      -- resolved from the approval's task; pull scope key
  task_id         TEXT,                  -- nullable: taskless approvals exist by design
  org_id          TEXT    NOT NULL,
  status          TEXT    NOT NULL,
  rev             INTEGER,
  deleted_at      INTEGER,
  payload_json    TEXT    NOT NULL,
  request_id      TEXT,
  updated_at      TEXT    NOT NULL
);
CREATE INDEX idx_sync_approvals_conv ON sync_approvals(conversation_id, updated_at);
CREATE UNIQUE INDEX idx_sync_approvals_conv_request ON sync_approvals(conversation_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE TABLE sync_schedules (
  schedule_id     TEXT PRIMARY KEY,
  employee_id     TEXT    NOT NULL,      -- pull scope key for schedules (no conversation)
  org_id          TEXT    NOT NULL,
  is_active       INTEGER NOT NULL,      -- 0 / 1
  rev             INTEGER,
  deleted_at      INTEGER,
  payload_json    TEXT    NOT NULL,
  request_id      TEXT,
  updated_at      TEXT    NOT NULL
);
CREATE INDEX idx_sync_schedules_emp ON sync_schedules(employee_id, updated_at);
CREATE UNIQUE INDEX idx_sync_schedules_emp_request ON sync_schedules(employee_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE TABLE sync_cursors (
  scope_key   TEXT PRIMARY KEY,   -- e.g. "task:<conversationId>" / "msg:<conversationId>"
  last_rev    INTEGER,            -- highest applied rev (mutable families); NULL for message scopes
  last_seq    INTEGER,            -- highest applied insert seq (messages); NULL for mutable scopes
  updated_at  TEXT    NOT NULL
);
