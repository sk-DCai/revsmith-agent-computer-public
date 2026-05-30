// Local memory recall mechanics (P5 — memory sync mirror).
//
// The DESKTOP recall data plane: it runs the two local search streams against
// the SQLite memory mirror and returns ranked id lists + raw per-row signals.
// The FUSION + weight + budget POLICY stays in agent-core (the P4 RRF fuser);
// this module never imports it and never duplicates it — it only produces the
// stream inputs the fuser consumes (P5 doc Net-new #5; "do not duplicate the
// fuser").
//
//   - Lexical (floor, ALWAYS): FTS5 over `memory_fts` (content + variants),
//     driven by the SAME shared tokenizer (`buildLexicalQuery`) the Convex
//     full-text floor uses, so local + cloud lexical agree. Top-20, ordered by
//     BM25 rank (FTS5 default `ORDER BY rank`).
//   - Vector (best-effort): sqlite-vec KNN over `memory_vec` when a query
//     embedding is available — ONLINE the caller embeds via the gateway; OFFLINE
//     the caller passes no embedding and this stream is skipped entirely (no
//     network, contract §3 / memory-and-tasks.md "Offline desktop recall =
//     FTS5/BM25 only"). Filtered to `ready` rows of the current
//     `embedding_version`. Top-20 by ascending distance (nearest first).
//
// Both streams join only live (non-tombstoned), non-superseded rows scoped to
// the active employee. Each candidate carries the raw signals agent-core's
// post-fusion weight table needs (type, pinned, facets, timestamps).

import { MEMORY_EMBEDDING_DIM } from "@revsmith/capability-protocol";
import { buildLexicalQuery } from "@revsmith/shared/memory-text";
import type { SqliteStore, Statement } from "../sqlite/sqlite-store.js";

/** Default per-stream cap (P4/P5: top-20 per stream before fusion). */
export const LOCAL_RECALL_STREAM_LIMIT = 20;

/**
 * Raw per-row signals + the stream membership for one recalled memory. Shape is
 * a structural superset of agent-core's `RecalledCandidate` so the caller can
 * hand it straight to the fuser/weight table without a remap. `lastAccessedAt`
 * is omitted (access tracking is a later phase) — the weight table no-ops on it.
 */
export interface LocalRecallCandidate {
  readonly id: string;
  readonly content: string;
  readonly type: string;
  readonly pinnedByUser: boolean;
  readonly workspaceId: string | null;
  readonly channel: string | null;
  readonly sourceConversationId: string | null;
  readonly supersededAt: number | null;
  readonly lastConfirmedAt: number | null;
}

/** A ranked stream: candidate ids best-first (index 0 = rank 0 = best). */
export interface LocalRankedStream {
  readonly ids: readonly string[];
}

export interface LocalRecallResult {
  /** Per-row raw signals, keyed by memory id (re-attach after fusion). */
  readonly candidatesById: ReadonlyMap<string, LocalRecallCandidate>;
  /** The lexical (FTS5) stream — always present (may be empty). */
  readonly lexical: LocalRankedStream;
  /** The vector (sqlite-vec) stream — empty when offline or no local vector. */
  readonly vector: LocalRankedStream;
  /** True when the vector stream actually ran (a query embedding was supplied). */
  readonly vectorIncluded: boolean;
}

export interface LocalRecallRequest {
  readonly employeeId: string;
  readonly query: string;
  /**
   * Optional query embedding (1536-dim). ONLINE the caller embeds via the
   * gateway and passes it; OFFLINE the caller omits it and the vector stream is
   * skipped — no network, no embed service (the LOCKED offline rule).
   */
  readonly queryEmbedding?: readonly number[] | null;
  /** Filter the vector stream to this embedding version (skip stale-version rows). */
  readonly embeddingVersion?: number | null;
  readonly limit?: number;
}

// Raw FTS5 hit: the base row columns joined through the external-content rowid.
interface LexicalDbRow {
  readonly memory_id: string;
  readonly content: string;
  readonly type: string;
  readonly pinned_by_user: number;
  readonly workspace_id: string | null;
  readonly channel: string | null;
  readonly superseded_at: string | null;
  readonly last_confirmed_at: string | null;
}

interface VectorDbRow {
  readonly memory_id: string;
  readonly distance: number;
}

interface BaseRow extends LexicalDbRow {}

function toCandidate(row: LexicalDbRow): LocalRecallCandidate {
  return {
    id: row.memory_id,
    content: row.content,
    type: row.type,
    pinnedByUser: row.pinned_by_user === 1,
    workspaceId: row.workspace_id,
    channel: row.channel,
    // The mirror's base table does not carry sourceConversationId as a column;
    // it lives in `payload_json`. Local recall does not need the per-conversation
    // diversify cap (that is a cloud-recall nicety over many conversations), so
    // we surface null here — the weight table's diversify step is a no-op when
    // sourceConversationId is null. (Kept explicit, not silently dropped.)
    sourceConversationId: null,
    supersededAt: row.superseded_at === null ? null : Date.parse(row.superseded_at),
    lastConfirmedAt:
      row.last_confirmed_at === null ? null : Date.parse(row.last_confirmed_at),
  };
}

/** Encode a JS number[] vector as the little-endian float32 blob sqlite-vec wants. */
function encodeVector(vector: readonly number[]): Buffer {
  const f32 = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) f32[i] = vector[i] ?? 0;
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

/**
 * Build the FTS5 MATCH expression from the shared tokenizer's expanded terms.
 *
 * Parity note (P5 doc Risk 2 / contract §10 spike): the shared tokenizer STEMS
 * the query (e.g. "invoices" → "invoice"), but FTS5's default `unicode61`
 * tokenizer indexes the RAW content tokens UNSTEMMED. So a stemmed query term
 * must PREFIX-match the indexed token to find it — we append `*` to each term
 * (`invoice*` matches the indexed `invoices`). This is the documented
 * reconciliation: one shared stemmer drives both surfaces, and FTS5 prefix
 * matching bridges the stem→surface gap. Terms are quoted so FTS5 special
 * characters never break the query, and ORed for any-term match. An empty
 * expansion (all stopwords/punctuation) yields no match → empty lexical stream.
 */
export function buildFtsMatchExpr(rawQuery: string): string {
  const expanded = buildLexicalQuery(rawQuery).split(" ").filter(Boolean);
  if (expanded.length === 0) return "";
  // Quote each term (literal) + prefix-match (`*`), join with OR.
  return expanded.map((t) => `"${t.replace(/"/g, "")}"*`).join(" OR ");
}

export interface LocalMemoryRecall {
  recall(request: LocalRecallRequest): LocalRecallResult;
  /** Whether the sqlite-vec vector stream is available on this store. */
  vectorAvailable(): boolean;
}

export interface CreateLocalMemoryRecallOptions {
  readonly store: SqliteStore;
}

export function createLocalMemoryRecall(
  options: CreateLocalMemoryRecallOptions,
): LocalMemoryRecall {
  const { store } = options;
  const vectorEnabled = store.vectorExtensionLoaded();

  // Lexical: FTS5 MATCH joined to the base table for raw signals, scoped to the
  // employee, live + non-superseded, ordered by BM25 rank. `rank` is FTS5's
  // built-in relevance score (lower = better); `ORDER BY rank` is best-first.
  const lexicalStmt: Statement<[string, string, number], LexicalDbRow> =
    store.prepare<[string, string, number], LexicalDbRow>(
      "SELECT m.memory_id, m.content, m.type, m.pinned_by_user, " +
        "  m.workspace_id, m.channel, m.superseded_at, m.last_confirmed_at " +
        "FROM memory_fts f " +
        "JOIN memory_items m ON m.rowid = f.rowid " +
        "WHERE memory_fts MATCH ? " +
        "  AND m.employee_id = ? AND m.deleted_at IS NULL AND m.superseded_at IS NULL " +
        "ORDER BY rank LIMIT ?",
    );

  // Vector: sqlite-vec KNN. The vec0 `MATCH` returns rows ordered by `distance`;
  // we over-fetch then re-join the base table to filter to live + ready + the
  // current embedding_version (the vec0 table itself has no such columns).
  const vectorStmt: Statement<[Buffer, number], VectorDbRow> | null =
    vectorEnabled
      ? store.prepare<[Buffer, number], VectorDbRow>(
          "SELECT memory_id, distance FROM memory_vec " +
            "WHERE embedding MATCH ? ORDER BY distance LIMIT ?",
        )
      : null;

  // Re-fetch base rows for a set of ids, applying the live/ready/version guards
  // the vec0 table cannot express. Built per-call (variable id count).
  function fetchVectorBaseRows(
    ids: readonly string[],
    employeeId: string,
    embeddingVersion: number | null | undefined,
  ): Map<string, BaseRow> {
    const out = new Map<string, BaseRow>();
    if (ids.length === 0) return out;
    const placeholders = ids.map(() => "?").join(", ");
    const versionClause =
      embeddingVersion === null || embeddingVersion === undefined
        ? ""
        : " AND m.embedding_version = ?";
    const sql =
      "SELECT m.memory_id, m.content, m.type, m.pinned_by_user, " +
      "  m.workspace_id, m.channel, m.superseded_at, m.last_confirmed_at " +
      "FROM memory_items m " +
      `WHERE m.memory_id IN (${placeholders}) ` +
      "  AND m.employee_id = ? AND m.deleted_at IS NULL " +
      "  AND m.superseded_at IS NULL AND m.embedding_status = 'ready'" +
      versionClause;
    const binds: (string | number)[] = [...ids, employeeId];
    if (versionClause) binds.push(embeddingVersion as number);
    const rows = store.prepare<(string | number)[], BaseRow>(sql).all(...binds);
    for (const row of rows) out.set(row.memory_id, row);
    return out;
  }

  return {
    vectorAvailable(): boolean {
      return vectorEnabled;
    },
    recall(request: LocalRecallRequest): LocalRecallResult {
      const limit = Math.max(1, Math.min(request.limit ?? LOCAL_RECALL_STREAM_LIMIT, 50));
      const byId = new Map<string, LocalRecallCandidate>();

      // --- Lexical floor (ALWAYS) ---
      const matchExpr = buildFtsMatchExpr(request.query);
      const lexicalIds: string[] = [];
      if (matchExpr) {
        const rows = lexicalStmt.all(matchExpr, request.employeeId, limit);
        for (const row of rows) {
          lexicalIds.push(row.memory_id);
          if (!byId.has(row.memory_id)) byId.set(row.memory_id, toCandidate(row));
        }
      }

      // --- Vector (best-effort) ---
      // Skipped entirely when offline (no query embedding) or the extension is
      // unavailable — the lexical floor stands alone. No network call here; the
      // caller already embedded (online) or chose not to (offline).
      const vectorIds: string[] = [];
      let vectorIncluded = false;
      const embedding = request.queryEmbedding ?? null;
      if (
        vectorStmt !== null &&
        embedding !== null &&
        embedding.length === MEMORY_EMBEDDING_DIM
      ) {
        vectorIncluded = true;
        const hits = vectorStmt.all(encodeVector(embedding), limit);
        const hitIds = hits.map((h) => h.memory_id);
        const baseRows = fetchVectorBaseRows(
          hitIds,
          request.employeeId,
          request.embeddingVersion,
        );
        // Preserve the vec0 distance order; drop ids filtered out by the guards.
        for (const id of hitIds) {
          const base = baseRows.get(id);
          if (!base) continue;
          vectorIds.push(id);
          if (!byId.has(id)) byId.set(id, toCandidate(base));
        }
      }

      return {
        candidatesById: byId,
        lexical: { ids: lexicalIds },
        vector: { ids: vectorIds },
        vectorIncluded,
      };
    },
  };
}
