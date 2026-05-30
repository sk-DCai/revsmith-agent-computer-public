-- P7 (entity graph mirror) — SQLite mirror tables for the org-shared entity
-- graph so OFFLINE recall has the graph floor (memory-and-tasks.md "Graph as the
-- third RRF stream" → "Mirror entities/links/relations/lookup to SQLite").
--
-- DP-05-d (LOCKED): forward-only numbered migrations. NEVER add DROP / ALTER to
-- an earlier migration; this is the additive v6 follow-up.
--
-- The graph is ORG-SHARED across AI employees (Scope model LOCKED), so the
-- mirror scope is `org_id` (NOT the employee axis memory uses). Like memory, the
-- graph rows are MUTABLE synced entities (`rev` + `deleted_at`).
--
-- Derived-weight principle (LOCKED, P3/P7): `weight` is server-DERIVED from
-- evidence and NEVER synced as last-write. We still STORE a `weight` column here
-- because offline recall ranks by it, but the value is recomputed locally from
-- the mirrored evidence (`source_message_ids_json`) on apply — it is not a
-- last-write field on the delta DTO (which omits it entirely).
--
-- The four graph tables are kept consistent by EXPLICIT writes in the sync-apply
-- code (`graph-mirror.ts`), in ONE transaction, NOT triggers — the apply path is
-- then unit-testable. A tombstone removes the row from its table.
--
-- NOTE: at runtime the migration runner applies the inline ENTITY_GRAPH_SCHEMA_SQL
-- const in migrations/index.ts (the package ships TS source, not bundled .sql);
-- this file is the canonical, reviewable DDL and MUST be kept byte-identical to
-- that const (same convention 0001-0005 follow).

CREATE TABLE graph_entities (
  entity_id        TEXT PRIMARY KEY,      -- Convex Id after sync, or local uuid pre-sync
  org_id           TEXT    NOT NULL,
  type             TEXT    NOT NULL,      -- customer | person | deal | ... | file
  name             TEXT    NOT NULL,
  normalized_name  TEXT    NOT NULL,      -- dedupe key
  aliases_json     TEXT,                  -- JSON array of alternate names
  metadata_json    TEXT,                  -- JSON object of tool-output fields
  rev              INTEGER,               -- server-assigned monotonic rev; NULL = local unsynced
  deleted_at       INTEGER,               -- tombstone (server ms); NULL = live row
  updated_at       TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  request_id       TEXT
);
CREATE INDEX idx_graph_entities_org ON graph_entities(org_id, deleted_at);
CREATE INDEX idx_graph_entities_dedupe ON graph_entities(org_id, type, normalized_name);

CREATE TABLE graph_links (
  link_id          TEXT PRIMARY KEY,
  org_id           TEXT    NOT NULL,
  memory_id        TEXT    NOT NULL,
  entity_id        TEXT    NOT NULL,
  relation         TEXT    NOT NULL,      -- about | applies_to | derived_from | supersedes
  weight           REAL    NOT NULL DEFAULT 0,  -- DERIVED (recomputed locally), not a last-write
  rev              INTEGER,
  deleted_at       INTEGER,
  updated_at       TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  request_id       TEXT
);
CREATE INDEX idx_graph_links_org ON graph_links(org_id, deleted_at);
CREATE INDEX idx_graph_links_entity ON graph_links(entity_id);
CREATE INDEX idx_graph_links_memory ON graph_links(memory_id);

CREATE TABLE graph_relations (
  relation_id          TEXT PRIMARY KEY,
  org_id               TEXT    NOT NULL,
  from_entity_id       TEXT    NOT NULL,
  to_entity_id         TEXT    NOT NULL,
  relation             TEXT    NOT NULL,  -- works_at | reports_to | ... | related_to
  weight               REAL    NOT NULL DEFAULT 0,  -- DERIVED (evidence count), not a last-write
  source_message_ids_json TEXT,           -- JSON array (evidence the weight derives from)
  stale                INTEGER NOT NULL DEFAULT 0,  -- 1 = invalidated by a supersession cascade
  rev                  INTEGER,
  deleted_at           INTEGER,
  updated_at           TEXT    NOT NULL,
  payload_json         TEXT    NOT NULL,
  request_id           TEXT
);
CREATE INDEX idx_graph_relations_org ON graph_relations(org_id, deleted_at);
CREATE INDEX idx_graph_relations_from ON graph_relations(from_entity_id);
CREATE INDEX idx_graph_relations_to ON graph_relations(to_entity_id);

CREATE TABLE graph_lookup (
  entity_id   TEXT PRIMARY KEY,           -- precomputed entityId -> top-K memoryIds
  org_id      TEXT    NOT NULL,
  entries_json TEXT   NOT NULL,           -- JSON [{memoryId, weight}], best-first
  rev         INTEGER,
  deleted_at  INTEGER,
  updated_at  TEXT    NOT NULL,
  payload_json TEXT   NOT NULL,
  request_id  TEXT
);
CREATE INDEX idx_graph_lookup_org ON graph_lookup(org_id, deleted_at);
