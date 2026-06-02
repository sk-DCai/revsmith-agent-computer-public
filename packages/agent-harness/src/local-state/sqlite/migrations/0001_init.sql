-- Phase 05 Chunk 1 — initial DDL for desktop-hot local state.
-- DP-05-d (LOCKED): forward-only numbered migrations. NEVER add DROP / ALTER
-- here after merge; create NNNN_<name>.sql and bump LOCAL_STATE_SCHEMA_VERSION.
-- DP-05-c: only `result_ref_bodies.bytes` and `preview_cache.bytes` are
-- encryption-eligible (wired in Chunk 7). Other tables stay plaintext so
-- post-crash diagnostics keep working.
--
-- NOTE: the `_schema_migrations` table itself is created lazily by the
-- migration runner (migrations/index.ts::ensureMigrationsTable) BEFORE any
-- migration runs, so it is intentionally NOT redefined here.

-- Stream / event ledger (Chunk 3 wires LocalEventLedger here).
CREATE TABLE agent_run_events (
  agent_run_id     TEXT    NOT NULL,
  seq              INTEGER NOT NULL,
  event_id         TEXT    NOT NULL,
  workflow_run_id  TEXT,
  type             TEXT    NOT NULL,
  source           TEXT    NOT NULL,
  created_at       TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  PRIMARY KEY (agent_run_id, seq)
);
CREATE UNIQUE INDEX idx_agent_run_events_event_id ON agent_run_events(event_id);
CREATE INDEX idx_agent_run_events_created_at ON agent_run_events(created_at);

-- Result-ref metadata (Chunk 4 wires ResultRefStore here).
CREATE TABLE result_refs (
  ref_id                TEXT PRIMARY KEY,
  agent_run_id          TEXT    NOT NULL,
  storage_kind          TEXT    NOT NULL,   -- local_state|convex_storage|cloud_blob|desktop_file
  storage_json          TEXT    NOT NULL,
  media_type            TEXT,
  byte_size             INTEGER,
  preview_text          TEXT,
  preview_kind          TEXT    NOT NULL,
  redaction_status      TEXT    NOT NULL,
  provenance_json       TEXT    NOT NULL,
  promotion_state       TEXT    NOT NULL,
  created_at            TEXT    NOT NULL,
  local_body_deleted_at TEXT
);
CREATE INDEX idx_result_refs_run ON result_refs(agent_run_id);

-- Result-ref local bodies (encrypted at rest when KeyProvider is configured).
CREATE TABLE result_ref_bodies (
  ref_id     TEXT PRIMARY KEY REFERENCES result_refs(ref_id) ON DELETE CASCADE,
  bytes      BLOB NOT NULL,
  media_type TEXT,
  written_at TEXT NOT NULL
);

-- Preview cache (Chunk 5; encrypted at rest when KeyProvider configured).
CREATE TABLE preview_cache (
  cache_key   TEXT PRIMARY KEY,
  bytes       BLOB NOT NULL,
  media_type  TEXT,
  expires_at  TEXT,
  accessed_at TEXT NOT NULL,
  byte_size   INTEGER NOT NULL
);
CREATE INDEX idx_preview_cache_expires_at ON preview_cache(expires_at);
CREATE INDEX idx_preview_cache_accessed_at ON preview_cache(accessed_at);

-- Replay snapshots (Chunk 5).
CREATE TABLE replay_snapshots (
  agent_run_id  TEXT    NOT NULL,
  seq           INTEGER NOT NULL,
  snapshot_json TEXT    NOT NULL,
  created_at    TEXT    NOT NULL,
  PRIMARY KEY (agent_run_id, seq)
);

-- Projection queue (Chunk 6).
CREATE TABLE projection_queue (
  item_id          TEXT PRIMARY KEY,
  item_kind        TEXT    NOT NULL,
  agent_run_id     TEXT    NOT NULL,
  seq              INTEGER NOT NULL,
  idempotency_key  TEXT    NOT NULL UNIQUE,
  payload_json     TEXT    NOT NULL,
  enqueued_at      TEXT    NOT NULL
);
CREATE INDEX idx_projection_queue_order ON projection_queue(agent_run_id, seq, enqueued_at);

-- Retention audit (Chunk 7).
CREATE TABLE audit_purge_log (
  purge_id    TEXT PRIMARY KEY,
  class_name  TEXT NOT NULL,            -- stream_ledger|shell_logs|result_ref_bodies|preview_cache|replay_snapshots|projection_queue_dead (P5)
  rows_purged INTEGER NOT NULL,
  purged_at   TEXT NOT NULL,
  reason      TEXT
);

-- Shell logs (Phase 06 wires the shell tool; column kept here for forward
-- compatibility per DP-05-e).
CREATE TABLE shell_logs (
  log_id       TEXT PRIMARY KEY,
  agent_run_id TEXT    NOT NULL,
  seq          INTEGER NOT NULL,
  created_at   TEXT    NOT NULL,
  payload_json TEXT    NOT NULL
);
CREATE INDEX idx_shell_logs_run ON shell_logs(agent_run_id, seq);
CREATE INDEX idx_shell_logs_created_at ON shell_logs(created_at);
