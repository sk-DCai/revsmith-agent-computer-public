-- P5 (memory sync mirror) — SQLite mirror tables for the active org+employee's
-- memory: a base row table, an FTS5 lexical index, and a sqlite-vec vector
-- index. Together they make desktop recall local-first and offline-capable
-- (contract §3/§5; memory-and-tasks.md "Recall execution").
--
-- DP-05-d (LOCKED): forward-only numbered migrations. NEVER add DROP / ALTER to
-- an earlier migration; this is the additive v4 follow-up.
--
-- Memory is a MUTABLE synced entity on the same delta path as tasks/approvals/
-- schedules (memory-and-tasks.md "Sync class"). Like those it carries:
--   - `rev`        — server-assigned monotonic revision; last-write compares rev
--   - `deleted_at` — soft-delete tombstone (the server never hard-deletes)
-- and ADDITIONALLY the embedding lifecycle + facet columns recall needs.
--
-- The three tables are kept consistent by EXPLICIT writes in the sync-apply
-- code (a single `applyMemoryRow` helper writes all three in ONE transaction),
-- NOT by triggers — the apply path is then unit-testable and the consistency
-- rule lives in one reviewable place (P5 doc Risk 2b).
--
-- Consistency rule (LOCKED, P5 doc Net-new #2/#3):
--   - every live `memory_items` row has a matching `memory_fts` row;
--   - a `memory_vec` row exists ONLY when `embedding_status = 'ready'` AND a
--     vector is present — a `pending` row is in FTS5 but NOT in `memory_vec`;
--   - a tombstone (`deleted_at` set, winning rev) deletes from ALL THREE.
--
-- NOTE: at runtime the migration runner applies the inline MEMORY_MIRROR_SCHEMA_SQL
-- const in migrations/index.ts (the package ships TS source, not bundled .sql);
-- this file is the canonical, reviewable DDL and MUST be kept byte-identical to
-- that const (same convention 0001/0002/0003 follow). The `vec0`/`fts5` virtual
-- tables require the sqlite-vec extension + the FTS5-compiled SQLite build to be
-- loaded BEFORE this migration runs (see createSqliteStore).

CREATE TABLE memory_items (
  memory_id         TEXT PRIMARY KEY,      -- Convex Id after sync, or local uuid pre-sync
  org_id            TEXT    NOT NULL,
  employee_id       TEXT    NOT NULL,      -- AI-employee retrieval axis (with org_id)
  workspace_id      TEXT,                  -- facet (slug string, nullable)
  channel           TEXT,                  -- facet (nullable / explicit per facet rules)
  type              TEXT    NOT NULL,      -- fact | preference | procedure | rule | context
  category          TEXT,                  -- business | preferences | people (user grouping)
  content           TEXT    NOT NULL,
  variants_json     TEXT,                  -- JSON array of alternate phrasings (FTS5 indexed)
  confidence        REAL    NOT NULL,
  pinned_by_user    INTEGER NOT NULL DEFAULT 0,
  superseded_at     TEXT,                  -- ISO ms-string; non-null = superseded (filtered out)
  embedding_status  TEXT,                  -- pending | ready | failed
  embedding_version INTEGER,
  rev               INTEGER,               -- server-assigned monotonic rev; NULL = local unsynced edit
  deleted_at        INTEGER,               -- tombstone (server ms); NULL = live row
  updated_at        TEXT    NOT NULL,
  last_confirmed_at TEXT,
  payload_json      TEXT    NOT NULL,      -- full renderable product slice for the memory tab
  request_id        TEXT                   -- local-origin echo-dedupe key; NULL for cloud-origin
);
-- Hot path for offline recall + the memory tab: "active memories for this
-- employee, most recently updated first". `deleted_at` first so the index
-- seeks live rows.
CREATE INDEX idx_memory_emp_active ON memory_items(employee_id, deleted_at, updated_at);
CREATE UNIQUE INDEX idx_memory_emp_request ON memory_items(employee_id, request_id)
  WHERE request_id IS NOT NULL;

-- FTS5 lexical index over content + variants (the BM25 floor). `content=` makes
-- it an external-content table over `memory_items` (no duplicate storage); the
-- apply path writes `memory_fts` rows explicitly keyed on the base `rowid`. The
-- shared tokenizer (packages/shared memory-text) drives the *query* expansion so
-- local FTS5 matches Convex full-text; the unicode61 tokenizer here matches that
-- tokenize() behavior (lowercase, split on non-alphanumeric).
CREATE VIRTUAL TABLE memory_fts USING fts5(
  content, variants, content='memory_items', content_rowid='rowid'
);

-- The sqlite-vec vector index (`memory_vec`, vec0, 1536-dim gemini-embedding-2
-- Matryoshka-truncated) is created SEPARATELY by `ensureMemoryVecTable` in
-- migrations/index.ts, gated on the sqlite-vec extension actually loading. It is
-- intentionally NOT part of this always-run migration so a platform without the
-- native extension still gets the FTS5 lexical floor + base rows (P5 doc: gate
-- the vector path; the FTS5 path + apply-transaction must be real). The vec0 DDL:
--   CREATE VIRTUAL TABLE IF NOT EXISTS memory_vec USING vec0(
--     memory_id TEXT PRIMARY KEY, embedding float[1536]
--   );
-- KNN via `embedding MATCH ? ORDER BY distance`. Only `ready`-embedded rows of
-- the current `embedding_version` are inserted (the apply path enforces it);
-- a `pending`/stale-version row falls back to FTS5 until re-embedded.
