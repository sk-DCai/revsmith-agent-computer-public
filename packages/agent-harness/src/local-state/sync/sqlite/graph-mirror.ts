// Graph mirror writes (P7 — entity graph mirror).
//
// The `graph` family of the delta sync mirrors the ORG-shared entity graph into
// FOUR local tables (memory-and-tasks.md "Graph as the third RRF stream"):
//   - `graph_entities`  — entity nodes (name, normalizedName, aliases, metadata)
//   - `graph_links`     — memory ↔ entity links
//   - `graph_relations` — entity ↔ entity edges (stale flag, evidence)
//   - `graph_lookup`    — precomputed entityId → top-K memoryIds
//
// Unlike the MEMORY mirror (employee-scoped, three tables), the graph is
// org-shared (Scope model LOCKED), so the live-row scope axis is `org_id`. Each
// row kind goes to its own table, selected by `GraphSyncFields.kind`. The
// rev/echo/tombstone DECISION logic stays in `sqlite-sync-store.ts` (shared with
// the other families); this module owns only the per-kind SQLite write
// mechanics. All writes assume they run inside the caller's transaction.
//
// Derived-weight principle (LOCKED): `weight` is STORED here for offline
// ranking, but it is a server-DERIVED projection — the delta DTO omits it
// (capability-protocol GraphDeltaSchema is `.strict()` and `weight` is in
// DERIVED_COUNTER_FIELDS). The mirror writes whatever weight the payload carries
// (the server already computed it); it never treats weight as authoritative
// client state.

import type { GraphSyncFields } from "../local-sync-store.js";
import type { SqliteStore, Statement } from "../../sqlite/sqlite-store.js";

/** Raw graph row shape read back for the common sync-row mapping. */
export interface GraphDbRow {
  readonly entity_id: string;
  readonly org_id: string;
  readonly rev: number | null;
  readonly deleted_at: number | null;
  readonly request_id: string | null;
  readonly payload_json: string;
  readonly updated_at: string;
}

type GraphKind = GraphSyncFields["kind"];

// Per-kind table + id-column metadata.
const KIND_TABLE: Readonly<Record<GraphKind, { table: string; idColumn: string }>> = {
  entity: { table: "graph_entities", idColumn: "entity_id" },
  link: { table: "graph_links", idColumn: "link_id" },
  relation: { table: "graph_relations", idColumn: "relation_id" },
  lookup: { table: "graph_lookup", idColumn: "entity_id" },
};

export interface GraphMirror {
  /** Read the common sync columns of a graph row by id+kind (or undefined). */
  selectById(kind: GraphKind, rowId: string): GraphDbRow | undefined;
  /** Upsert the kind-specific row keyed off its id. */
  upsert(input: {
    rowId: string;
    orgId: string;
    rev: number | null;
    deletedAt: number | null;
    requestId: string | null;
    updatedAt: string;
    payload: Readonly<Record<string, unknown>>;
    graph: GraphSyncFields;
  }): void;
  /** Delete the row from its table (tombstone application). */
  delete(kind: GraphKind, rowId: string): void;
  /** Adopt a server rev on an echo WITHOUT rewriting the row payload. */
  adoptRev(
    kind: GraphKind,
    rowId: string,
    rev: number,
    deletedAt: number | null,
    updatedAt: string,
  ): void;
  /** Live (non-tombstoned) rows of a kind for an org. */
  listLiveByOrg(kind: GraphKind, orgId: string): readonly GraphDbRow[];
}

function jsonOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return JSON.stringify(value);
}

export function createGraphMirror(store: SqliteStore): GraphMirror {
  // Prepared SELECT-by-id per kind (normalises pk → entity_id alias).
  const selectByIdStmts: Record<GraphKind, Statement<[string], GraphDbRow>> = {
    entity: store.prepare<[string], GraphDbRow>(
      "SELECT entity_id AS entity_id, org_id, rev, deleted_at, request_id, payload_json, updated_at FROM graph_entities WHERE entity_id = ?",
    ),
    link: store.prepare<[string], GraphDbRow>(
      "SELECT link_id AS entity_id, org_id, rev, deleted_at, request_id, payload_json, updated_at FROM graph_links WHERE link_id = ?",
    ),
    relation: store.prepare<[string], GraphDbRow>(
      "SELECT relation_id AS entity_id, org_id, rev, deleted_at, request_id, payload_json, updated_at FROM graph_relations WHERE relation_id = ?",
    ),
    lookup: store.prepare<[string], GraphDbRow>(
      "SELECT entity_id AS entity_id, org_id, rev, deleted_at, request_id, payload_json, updated_at FROM graph_lookup WHERE entity_id = ?",
    ),
  };

  const listLiveStmts: Record<GraphKind, Statement<[string], GraphDbRow>> = {
    entity: store.prepare<[string], GraphDbRow>(
      "SELECT entity_id AS entity_id, org_id, rev, deleted_at, request_id, payload_json, updated_at FROM graph_entities WHERE org_id = ? AND deleted_at IS NULL ORDER BY updated_at ASC, entity_id ASC",
    ),
    link: store.prepare<[string], GraphDbRow>(
      "SELECT link_id AS entity_id, org_id, rev, deleted_at, request_id, payload_json, updated_at FROM graph_links WHERE org_id = ? AND deleted_at IS NULL ORDER BY updated_at ASC, link_id ASC",
    ),
    relation: store.prepare<[string], GraphDbRow>(
      "SELECT relation_id AS entity_id, org_id, rev, deleted_at, request_id, payload_json, updated_at FROM graph_relations WHERE org_id = ? AND deleted_at IS NULL ORDER BY updated_at ASC, relation_id ASC",
    ),
    lookup: store.prepare<[string], GraphDbRow>(
      "SELECT entity_id AS entity_id, org_id, rev, deleted_at, request_id, payload_json, updated_at FROM graph_lookup WHERE org_id = ? AND deleted_at IS NULL ORDER BY updated_at ASC, entity_id ASC",
    ),
  };

  const deleteStmts: Record<GraphKind, Statement<[string], unknown>> = {
    entity: store.prepare<[string], unknown>("DELETE FROM graph_entities WHERE entity_id = ?"),
    link: store.prepare<[string], unknown>("DELETE FROM graph_links WHERE link_id = ?"),
    relation: store.prepare<[string], unknown>("DELETE FROM graph_relations WHERE relation_id = ?"),
    lookup: store.prepare<[string], unknown>("DELETE FROM graph_lookup WHERE entity_id = ?"),
  };

  const adoptRevStmts: Record<
    GraphKind,
    Statement<[number, number | null, string, string], unknown>
  > = {
    entity: store.prepare<[number, number | null, string, string], unknown>(
      "UPDATE graph_entities SET rev = ?, deleted_at = ?, updated_at = ? WHERE entity_id = ?",
    ),
    link: store.prepare<[number, number | null, string, string], unknown>(
      "UPDATE graph_links SET rev = ?, deleted_at = ?, updated_at = ? WHERE link_id = ?",
    ),
    relation: store.prepare<[number, number | null, string, string], unknown>(
      "UPDATE graph_relations SET rev = ?, deleted_at = ?, updated_at = ? WHERE relation_id = ?",
    ),
    lookup: store.prepare<[number, number | null, string, string], unknown>(
      "UPDATE graph_lookup SET rev = ?, deleted_at = ?, updated_at = ? WHERE entity_id = ?",
    ),
  };

  const upsertEntityStmt = store.prepare<(string | number | null)[], unknown>(
    "INSERT INTO graph_entities (entity_id, org_id, type, name, normalized_name, aliases_json, metadata_json, rev, deleted_at, updated_at, payload_json, request_id) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(entity_id) DO UPDATE SET org_id=excluded.org_id, type=excluded.type, name=excluded.name, normalized_name=excluded.normalized_name, aliases_json=excluded.aliases_json, metadata_json=excluded.metadata_json, rev=excluded.rev, deleted_at=excluded.deleted_at, updated_at=excluded.updated_at, payload_json=excluded.payload_json, request_id=excluded.request_id",
  );
  const upsertLinkStmt = store.prepare<(string | number | null)[], unknown>(
    "INSERT INTO graph_links (link_id, org_id, memory_id, entity_id, relation, weight, rev, deleted_at, updated_at, payload_json, request_id) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(link_id) DO UPDATE SET org_id=excluded.org_id, memory_id=excluded.memory_id, entity_id=excluded.entity_id, relation=excluded.relation, weight=excluded.weight, rev=excluded.rev, deleted_at=excluded.deleted_at, updated_at=excluded.updated_at, payload_json=excluded.payload_json, request_id=excluded.request_id",
  );
  const upsertRelationStmt = store.prepare<(string | number | null)[], unknown>(
    "INSERT INTO graph_relations (relation_id, org_id, from_entity_id, to_entity_id, relation, weight, source_message_ids_json, stale, rev, deleted_at, updated_at, payload_json, request_id) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(relation_id) DO UPDATE SET org_id=excluded.org_id, from_entity_id=excluded.from_entity_id, to_entity_id=excluded.to_entity_id, relation=excluded.relation, weight=excluded.weight, source_message_ids_json=excluded.source_message_ids_json, stale=excluded.stale, rev=excluded.rev, deleted_at=excluded.deleted_at, updated_at=excluded.updated_at, payload_json=excluded.payload_json, request_id=excluded.request_id",
  );
  const upsertLookupStmt = store.prepare<(string | number | null)[], unknown>(
    "INSERT INTO graph_lookup (entity_id, org_id, entries_json, rev, deleted_at, updated_at, payload_json, request_id) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(entity_id) DO UPDATE SET org_id=excluded.org_id, entries_json=excluded.entries_json, rev=excluded.rev, deleted_at=excluded.deleted_at, updated_at=excluded.updated_at, payload_json=excluded.payload_json, request_id=excluded.request_id",
  );

  return {
    selectById(kind, rowId) {
      return selectByIdStmts[kind].get(rowId);
    },
    listLiveByOrg(kind, orgId) {
      return listLiveStmts[kind].all(orgId);
    },
    upsert(input) {
      const g = input.graph;
      const payloadJson = JSON.stringify(input.payload);
      if (g.kind === "entity") {
        upsertEntityStmt.run(
          input.rowId,
          input.orgId,
          g.type ?? "concept",
          g.name ?? "",
          g.normalizedName ?? "",
          jsonOrNull(g.aliases ?? []),
          jsonOrNull(g.metadata ?? null),
          input.rev,
          input.deletedAt,
          input.updatedAt,
          payloadJson,
          input.requestId,
        );
      } else if (g.kind === "link") {
        upsertLinkStmt.run(
          input.rowId,
          input.orgId,
          g.memoryId ?? "",
          g.entityId ?? "",
          g.relation ?? "about",
          g.weight ?? 0,
          input.rev,
          input.deletedAt,
          input.updatedAt,
          payloadJson,
          input.requestId,
        );
      } else if (g.kind === "relation") {
        upsertRelationStmt.run(
          input.rowId,
          input.orgId,
          g.fromEntityId ?? "",
          g.toEntityId ?? "",
          g.relation ?? "related_to",
          g.weight ?? 0,
          jsonOrNull(g.sourceMessageIds ?? []),
          g.stale ? 1 : 0,
          input.rev,
          input.deletedAt,
          input.updatedAt,
          payloadJson,
          input.requestId,
        );
      } else {
        upsertLookupStmt.run(
          input.rowId,
          input.orgId,
          jsonOrNull(g.entries ?? []),
          input.rev,
          input.deletedAt,
          input.updatedAt,
          payloadJson,
          input.requestId,
        );
      }
    },
    delete(kind, rowId) {
      deleteStmts[kind].run(rowId);
    },
    adoptRev(kind, rowId, rev, deletedAt, updatedAt) {
      adoptRevStmts[kind].run(rev, deletedAt, updatedAt, rowId);
    },
  };
}
