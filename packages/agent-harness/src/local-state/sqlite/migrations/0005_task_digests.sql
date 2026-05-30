-- P6 (task system: signal-driven promotion + task digests): SQLite-local
-- two-phase digest flow. At task.endedAt the runtime writes a STRUCTURAL draft
-- (no LLM → immediate local record) and queues a digest job. The LLM fill +
-- gateway embed run Convex-side; on success ONE final `taskDigests` row is
-- projected to Convex. A failed fill leaves the draft + a `failed` job here and
-- NEVER writes a partial Convex digest (memory-and-tasks.md "Task digests
-- (LOCKED — final-only)").
--
-- DP-05-d (LOCKED): never DROP, never ALTER without a new NNNN_<name>.sql file.
-- This file is the byte-identical reviewable artifact for the v5 migration; the
-- runner applies the matching inline const in index.ts (same convention
-- 0001/0002/0003/0004 follow — the package ships TS source, not bundled .sql).

CREATE TABLE task_digest_drafts (
  task_id         TEXT PRIMARY KEY,   -- desktop-local task id (Convex Id after sync)
  conversation_id TEXT,
  trigger_type    TEXT,               -- chat | cron | webhook | parent_task | external_trigger
  started_at      TEXT,               -- ISO ms-string
  ended_at        TEXT,               -- ISO ms-string
  outcome         TEXT,               -- success | failure | partial
  apps_json       TEXT,               -- JSON array of app facet slugs
  entities_json   TEXT,               -- JSON array of entity names
  artifacts_json  TEXT,               -- JSON array of artifact refs
  created_at      TEXT NOT NULL
);

CREATE TABLE digest_jobs (
  job_id     TEXT PRIMARY KEY,
  task_id    TEXT    NOT NULL,
  status     TEXT    NOT NULL,        -- queued | running | failed | done
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TEXT    NOT NULL
);
CREATE INDEX idx_digest_jobs_status ON digest_jobs(status, updated_at);
CREATE INDEX idx_digest_jobs_task ON digest_jobs(task_id);
