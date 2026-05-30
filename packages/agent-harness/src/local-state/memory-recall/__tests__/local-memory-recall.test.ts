// Vitest suite for the local memory recall mechanics (P5). Seeds the SQLite
// mirror via the sync store, then exercises the FTS5 + sqlite-vec streams.
//
// Covers (P5 doc Test plan):
//   - FTS5 lexical recall returns expected rows (shared-tokenizer-driven);
//   - sqlite-vec KNN returns the nearest row first;
//   - the OFFLINE path (no query embedding) uses FTS5 only — vector skipped,
//     no embedding, no network.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ensureMemoryVecTable,
  runMigrations,
} from "../../sqlite/migrations/index.js";
import {
  createSqliteStore,
  type SqliteStore,
} from "../../sqlite/sqlite-store.js";
import type { MemorySyncFields } from "../../sync/local-sync-store.js";
import { createSqliteSyncStore } from "../../sync/sqlite/sqlite-sync-store.js";
import {
  buildFtsMatchExpr,
  createLocalMemoryRecall,
} from "../local-memory-recall.js";

let tmpDir: string;
let store: SqliteStore;

const VECTOR_DIM = 1536;
function unitVector(index: number): number[] {
  // A one-hot vector — distinct hot index per memory so KNN ordering is
  // deterministic against a query vector hot on the same index.
  return Array.from({ length: VECTOR_DIM }, (_, i) => (i === index ? 1 : 0));
}

function fields(over: Partial<MemorySyncFields>): MemorySyncFields {
  return {
    employeeId: "emp_1",
    workspaceId: null,
    channel: null,
    type: "fact",
    category: "business",
    content: "",
    variants: [],
    confidence: 0.9,
    pinnedByUser: false,
    supersededAt: null,
    lastConfirmedAt: null,
    embeddingStatus: "ready",
    embeddingVersion: 1,
    embedding: null,
    ...over,
  };
}

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-local-recall-"));
  store = createSqliteStore({ dir: tmpDir });
  const migrated = runMigrations(store);
  if (migrated.isErr()) throw new Error("migrate failed");
  ensureMemoryVecTable(store);

  const sync = createSqliteSyncStore({ store });
  // Three rows for emp_1 with distinct content + one-hot vectors.
  await sync.applyDelta("memory", [
    {
      family: "memory",
      entityId: "m_invoice",
      scopeKey: "emp_1",
      orgId: "org_1",
      rev: 1,
      deletedAt: null,
      requestId: null,
      payload: {},
      memory: fields({
        content: "Acme prefers invoices on net 30 terms",
        embedding: unitVector(0),
      }),
    },
    {
      family: "memory",
      entityId: "m_deal",
      scopeKey: "emp_1",
      orgId: "org_1",
      rev: 1,
      deletedAt: null,
      requestId: null,
      payload: {},
      memory: fields({
        content: "Beacon Partners closed a six figure deal",
        embedding: unitVector(1),
      }),
    },
    {
      family: "memory",
      entityId: "m_pending",
      scopeKey: "emp_1",
      orgId: "org_1",
      rev: 1,
      deletedAt: null,
      requestId: null,
      payload: {},
      memory: fields({
        content: "Sarah scheduled the quarterly review meeting",
        embeddingStatus: "pending",
        embedding: null,
      }),
    },
  ]);
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("buildFtsMatchExpr", () => {
  it("quotes + prefix-matches the stemmed/expanded terms (shared tokenizer)", () => {
    // "invoices" → tokenize+stem+synonyms → invoice/bill/receipt; FTS5 indexes
    // raw tokens unstemmed, so each term is prefix-matched (`*`) to bridge the
    // stem→surface gap (e.g. `"invoice"*` matches the indexed `invoices`).
    const expr = buildFtsMatchExpr("invoices");
    expect(expr).toContain('"invoice"*');
    expect(expr).toContain(" OR ");
  });

  it("returns an empty expression for empty / punctuation-only input", () => {
    expect(buildFtsMatchExpr("")).toBe("");
    expect(buildFtsMatchExpr("!!! ???")).toBe("");
  });
});

describe("local memory recall — FTS5 lexical floor", () => {
  it("returns the lexically matching row (shared tokenizer)", () => {
    const recall = createLocalMemoryRecall({ store });
    const result = recall.recall({ employeeId: "emp_1", query: "invoices" });
    expect(result.lexical.ids).toContain("m_invoice");
    // The deal row should not match an invoice query.
    expect(result.lexical.ids).not.toContain("m_deal");
    expect(result.candidatesById.get("m_invoice")?.content).toContain("invoices");
  });

  it("matches a pending (un-embedded) row lexically — it is still findable", () => {
    const recall = createLocalMemoryRecall({ store });
    const result = recall.recall({ employeeId: "emp_1", query: "quarterly review" });
    expect(result.lexical.ids).toContain("m_pending");
  });

  it("OFFLINE: no query embedding → vector stream is empty, lexical-only", () => {
    const recall = createLocalMemoryRecall({ store });
    const result = recall.recall({ employeeId: "emp_1", query: "invoices" });
    // No embedding supplied → vector skipped entirely (no network, no embed).
    expect(result.vectorIncluded).toBe(false);
    expect(result.vector.ids).toEqual([]);
    expect(result.lexical.ids.length).toBeGreaterThan(0);
  });
});

describe("local memory recall — sqlite-vec KNN", () => {
  it("returns the nearest ready row first for a query embedding", () => {
    if (!store.vectorExtensionLoaded()) {
      // Gated: the vector stream is unavailable without the native extension.
      return;
    }
    const recall = createLocalMemoryRecall({ store });
    // Query hot on index 1 → nearest is m_deal (one-hot at index 1).
    const result = recall.recall({
      employeeId: "emp_1",
      query: "deal",
      queryEmbedding: unitVector(1),
      embeddingVersion: 1,
    });
    expect(result.vectorIncluded).toBe(true);
    expect(result.vector.ids[0]).toBe("m_deal");
    // The pending row has no vector → never in the vector stream.
    expect(result.vector.ids).not.toContain("m_pending");
  });

  it("filters the vector stream to the current embedding_version", () => {
    if (!store.vectorExtensionLoaded()) return;
    const recall = createLocalMemoryRecall({ store });
    // No ready rows at version 2 → empty vector stream even with an embedding.
    const result = recall.recall({
      employeeId: "emp_1",
      query: "deal",
      queryEmbedding: unitVector(1),
      embeddingVersion: 2,
    });
    expect(result.vectorIncluded).toBe(true);
    expect(result.vector.ids).toEqual([]);
  });

  it("ignores a wrong-dimension query embedding (no crash, vector skipped)", () => {
    const recall = createLocalMemoryRecall({ store });
    const result = recall.recall({
      employeeId: "emp_1",
      query: "deal",
      queryEmbedding: [1, 2, 3], // wrong dim
    });
    expect(result.vectorIncluded).toBe(false);
    expect(result.vector.ids).toEqual([]);
  });
});
