// Memory mirror writes (P5 — memory sync mirror).
//
// The memory family of the delta sync mirrors into THREE local tables in ONE
// transaction (P5 doc Net-new #2/#3, Risk 2b):
//   - `memory_items`  — the base row (facets, lifecycle, rev, tombstone)
//   - `memory_fts`    — the FTS5 lexical floor over content + variants
//   - `memory_vec`    — the sqlite-vec vector index (ONLY for `ready` rows)
//
// Consistency rules (LOCKED):
//   - every live `memory_items` row has a matching `memory_fts` row;
//   - a `memory_vec` row exists ONLY when `embeddingStatus === "ready"` AND a
//     1536-dim vector is present — a `pending` row is in FTS5 but NOT in the
//     vector table (it is still findable lexically; vector search silently
//     skips it until embedded — memory-and-tasks.md "Embedding lifecycle");
//   - a delete (winning tombstone) removes the row from ALL THREE tables.
//
// This module owns only the SQLite write mechanics for memory; the rev/echo/
// tombstone DECISION logic stays in `sqlite-sync-store.ts` (shared with the
// other families). All writes assume they run inside the caller's transaction.
//
// The FTS5 table is external-content (`content='memory_items'`), so its rows are
// keyed by the base table `rowid`. We delete the old fts row by rowid and insert
// the fresh one on every upsert (the simplest correct external-content update;
// the "special insert" delete-then-insert pattern from the FTS5 docs).

import { MEMORY_EMBEDDING_DIM } from "@revsmith/capability-protocol";
import type { MemorySyncFields } from "../local-sync-store.js";
import type { SqliteStore, Statement } from "../../sqlite/sqlite-store.js";

/** Raw `memory_items` row shape read back for the common sync-row mapping. */
export interface MemoryDbRow {
  readonly memory_id: string;
  readonly org_id: string;
  readonly employee_id: string;
  readonly rev: number | null;
  readonly deleted_at: number | null;
  readonly request_id: string | null;
  readonly payload_json: string;
  readonly updated_at: string;
}

/** Encode a JS number[] vector as the little-endian float32 blob sqlite-vec wants. */
function encodeVector(vector: readonly number[]): Buffer {
  const f32 = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) {
    f32[i] = vector[i] ?? 0;
  }
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

export interface MemoryMirror {
  /** Read the common sync columns of a `memory_items` row by id (or undefined). */
  selectById(memoryId: string): MemoryDbRow | undefined;
  /**
   * Upsert the base row + refresh the FTS5 row + upsert/drop the vector row, all
   * keyed off `memoryId`. Caller supplies the resolved rev/tombstone/request_id.
   */
  upsert(input: {
    memoryId: string;
    orgId: string;
    rev: number | null;
    deletedAt: number | null;
    requestId: string | null;
    updatedAt: string;
    payload: Readonly<Record<string, unknown>>;
    memory: MemorySyncFields;
    /** Whether the sqlite-vec extension is available (gates `memory_vec` writes). */
    vectorEnabled: boolean;
  }): void;
  /** Delete the row from all three tables (tombstone application). */
  delete(memoryId: string, vectorEnabled: boolean): void;
  /** Adopt a server rev on an echo WITHOUT rewriting the row payload/content. */
  adoptRev(
    memoryId: string,
    rev: number,
    deletedAt: number | null,
    updatedAt: string,
  ): void;
  /** Live (non-tombstoned) rows for an employee, for rendering/listByScope. */
  listLiveByEmployee(employeeId: string): readonly MemoryDbRow[];
}

const COMMON_COLS =
  "memory_id, org_id, employee_id, rev, deleted_at, request_id, payload_json, updated_at";

export function createMemoryMirror(store: SqliteStore): MemoryMirror {
  const selectByIdStmt = store.prepare<[string], MemoryDbRow>(
    `SELECT ${COMMON_COLS} FROM memory_items WHERE memory_id = ?`,
  );
  // Read the base table rowid so we can key the external-content FTS5 row.
  const selectRowidStmt = store.prepare<[string], { rowid: number }>(
    "SELECT rowid FROM memory_items WHERE memory_id = ?",
  );
  const listLiveStmt = store.prepare<[string], MemoryDbRow>(
    `SELECT ${COMMON_COLS} FROM memory_items ` +
      "WHERE employee_id = ? AND deleted_at IS NULL " +
      "ORDER BY updated_at ASC, memory_id ASC",
  );

  const upsertItemStmt = store.prepare<
    (string | number | null)[],
    unknown
  >(
    "INSERT INTO memory_items (" +
      "memory_id, org_id, employee_id, workspace_id, channel, type, category, " +
      "content, variants_json, confidence, pinned_by_user, superseded_at, " +
      "embedding_status, embedding_version, rev, deleted_at, updated_at, " +
      "last_confirmed_at, payload_json, request_id" +
      ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(memory_id) DO UPDATE SET " +
      "  org_id = excluded.org_id, employee_id = excluded.employee_id, " +
      "  workspace_id = excluded.workspace_id, channel = excluded.channel, " +
      "  type = excluded.type, category = excluded.category, " +
      "  content = excluded.content, variants_json = excluded.variants_json, " +
      "  confidence = excluded.confidence, pinned_by_user = excluded.pinned_by_user, " +
      "  superseded_at = excluded.superseded_at, " +
      "  embedding_status = excluded.embedding_status, " +
      "  embedding_version = excluded.embedding_version, rev = excluded.rev, " +
      "  deleted_at = excluded.deleted_at, updated_at = excluded.updated_at, " +
      "  last_confirmed_at = excluded.last_confirmed_at, " +
      "  payload_json = excluded.payload_json, request_id = excluded.request_id",
  );
  const deleteItemStmt = store.prepare<[string], unknown>(
    "DELETE FROM memory_items WHERE memory_id = ?",
  );
  const adoptRevStmt = store.prepare<
    [number, number | null, string, string],
    unknown
  >(
    "UPDATE memory_items SET rev = ?, deleted_at = ?, updated_at = ? WHERE memory_id = ?",
  );

  // FTS5 external-content table: delete by rowid then insert. The special
  // 'delete' command form is `INSERT INTO memory_fts(memory_fts, rowid, ...)`,
  // but a plain delete-by-rowid + re-insert is simpler and correct here.
  const ftsDeleteStmt = store.prepare<[number, string, string], unknown>(
    "INSERT INTO memory_fts(memory_fts, rowid, content, variants) VALUES ('delete', ?, ?, ?)",
  );
  const ftsInsertStmt = store.prepare<[number, string, string], unknown>(
    "INSERT INTO memory_fts(rowid, content, variants) VALUES (?, ?, ?)",
  );

  // The `memory_vec` table exists only when the sqlite-vec extension loaded
  // (created by `ensureMemoryVecTable`). Prepare its statements LAZILY so a
  // store built without the extension (vector-disabled DBs, legacy tests that
  // only run `runMigrations`) never fails to construct — the vec statements are
  // only ever touched when `vectorEnabled` is true (the caller gates on it).
  const hasVecTable = (): boolean => {
    const row = store
      .prepare<[], { c: number }>(
        "SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='memory_vec'",
      )
      .get();
    return (row?.c ?? 0) > 0;
  };
  let vecDeleteStmtCache: Statement<[string], unknown> | null = null;
  let vecInsertStmtCache: Statement<[string, Buffer], unknown> | null = null;
  const vecDeleteStmt = (): Statement<[string], unknown> => {
    if (vecDeleteStmtCache === null) {
      vecDeleteStmtCache = store.prepare<[string], unknown>(
        "DELETE FROM memory_vec WHERE memory_id = ?",
      );
    }
    return vecDeleteStmtCache;
  };
  const vecInsertStmt = (): Statement<[string, Buffer], unknown> => {
    if (vecInsertStmtCache === null) {
      vecInsertStmtCache = store.prepare<[string, Buffer], unknown>(
        "INSERT INTO memory_vec(memory_id, embedding) VALUES (?, ?)",
      );
    }
    return vecInsertStmtCache;
  };

  // Track the (content, variants) we last wrote per rowid so the FTS5
  // external-content delete passes the matching values (FTS5 requires the OLD
  // column values to delete an external-content row correctly). We read them
  // back from `memory_items` instead of caching, to stay correct across process
  // restarts.
  const selectFtsValuesStmt = store.prepare<
    [string],
    { rowid: number; content: string; variants_json: string | null }
  >("SELECT rowid, content, variants_json FROM memory_items WHERE memory_id = ?");

  function variantsText(variants: readonly string[]): string {
    return variants.join(" ");
  }

  function refreshFts(
    rowid: number,
    content: string,
    variants: readonly string[],
    prior: { content: string; variants_json: string | null } | undefined,
  ): void {
    // If a prior row existed, delete it from the FTS index using its OLD values.
    if (prior) {
      const priorVariants = prior.variants_json
        ? variantsText(safeParseStringArray(prior.variants_json))
        : "";
      ftsDeleteStmt.run(rowid, prior.content, priorVariants);
    }
    ftsInsertStmt.run(rowid, content, variantsText(variants));
  }

  function upsertVector(
    memoryId: string,
    memory: MemorySyncFields,
    vectorEnabled: boolean,
  ): void {
    // The `memory_vec` table only exists when the extension loaded. When it is
    // unavailable the row still lives in `memory_items` + `memory_fts` (FTS5
    // floor); vector recall is simply off (memory-and-tasks.md: lexical floor is
    // always used, vector is additive).
    if (!vectorEnabled || !hasVecTable()) return;
    // A `memory_vec` row exists ONLY for a ready row with a present, correctly
    // sized vector. Any other state drops the vector (the row falls back to the
    // FTS5 floor). Always delete-then-maybe-insert so an upsert that flips a row
    // ready→pending removes its stale vector.
    vecDeleteStmt().run(memoryId);
    if (
      memory.embeddingStatus === "ready" &&
      memory.embedding !== null &&
      memory.embedding.length === MEMORY_EMBEDDING_DIM
    ) {
      vecInsertStmt().run(memoryId, encodeVector(memory.embedding));
    }
  }

  return {
    selectById(memoryId) {
      return selectByIdStmt.get(memoryId);
    },
    listLiveByEmployee(employeeId) {
      return listLiveStmt.all(employeeId);
    },
    upsert(input) {
      // Capture the prior FTS values (if the row already exists) BEFORE the base
      // upsert overwrites them, so the external-content FTS delete is correct.
      const prior = selectFtsValuesStmt.get(input.memoryId);
      const variantsJson = JSON.stringify([...input.memory.variants]);
      upsertItemStmt.run(
        input.memoryId,
        input.orgId,
        input.memory.employeeId,
        input.memory.workspaceId,
        input.memory.channel,
        input.memory.type,
        input.memory.category,
        input.memory.content,
        variantsJson,
        input.memory.confidence,
        input.memory.pinnedByUser ? 1 : 0,
        input.memory.supersededAt === null
          ? null
          : new Date(input.memory.supersededAt).toISOString(),
        input.memory.embeddingStatus,
        input.memory.embeddingVersion,
        input.rev,
        input.deletedAt,
        input.updatedAt,
        input.memory.lastConfirmedAt === null
          ? null
          : new Date(input.memory.lastConfirmedAt).toISOString(),
        JSON.stringify(input.payload),
        input.requestId,
      );
      const rowidRow = selectRowidStmt.get(input.memoryId);
      if (rowidRow) {
        refreshFts(
          rowidRow.rowid,
          input.memory.content,
          input.memory.variants,
          prior
            ? { content: prior.content, variants_json: prior.variants_json }
            : undefined,
        );
      }
      upsertVector(input.memoryId, input.memory, input.vectorEnabled);
    },
    delete(memoryId, vectorEnabled) {
      // Remove from FTS first (needs the base row's rowid + old values), then
      // the base row, then the vector row.
      const prior = selectFtsValuesStmt.get(memoryId);
      if (prior) {
        const priorVariants = prior.variants_json
          ? variantsText(safeParseStringArray(prior.variants_json))
          : "";
        ftsDeleteStmt.run(prior.rowid, prior.content, priorVariants);
      }
      deleteItemStmt.run(memoryId);
      if (vectorEnabled && hasVecTable()) vecDeleteStmt().run(memoryId);
    },
    adoptRev(memoryId, rev, deletedAt, updatedAt) {
      adoptRevStmt.run(rev, deletedAt, updatedAt, memoryId);
    },
  };
}

/** Parse a JSON string array defensively; return [] on any malformed input. */
function safeParseStringArray(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}
