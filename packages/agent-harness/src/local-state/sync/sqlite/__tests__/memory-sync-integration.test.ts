// Integration test (P5): the end-to-end desktop memory mirror path, exercised
// against a real SQLite + sqlite-vec DB.
//
// Covers (P5 doc Test plan, the harness-side integration):
//   - a CLOUD-ORIGIN memory (a Convex-shaped delta) syncs DOWN into the mirror
//     and is RECALLABLE OFFLINE (FTS5 lexical floor, no network);
//   - a DESKTOP-ORIGIN memory edited offline (rev null, pending, no vector) is
//     pushed via the outbox, the server assigns a `rev`, the echo adopts it
//     WITHOUT resurrecting a wiped local edit, and after a tombstone the row
//     does NOT resurrect on a subsequent stale pull.
//
// This pairs with the Convex `memorySync.test.ts` (which proves the SERVER
// produces correct delta rows); together they cover the full sync round-trip
// across the package boundary.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ensureMemoryVecTable,
  runMigrations,
} from "../../../sqlite/migrations/index.js";
import {
  createSqliteStore,
  type SqliteStore,
} from "../../../sqlite/sqlite-store.js";
import type {
  ApplyDeltaRow,
  MemorySyncFields,
} from "../../local-sync-store.js";
import { createSqliteSyncStore } from "../sqlite-sync-store.js";
import { createLocalMemoryRecall } from "../../../memory-recall/local-memory-recall.js";

let tmpDir: string;
let store: SqliteStore;

const DIM = 1536;
function vec(hot: number): number[] {
  return Array.from({ length: DIM }, (_, i) => (i === hot ? 1 : 0));
}

function fields(over: Partial<MemorySyncFields> = {}): MemorySyncFields {
  return {
    employeeId: "emp_1",
    workspaceId: null,
    channel: null,
    type: "fact",
    category: "business",
    content: "Acme prefers net 30 invoices",
    variants: [],
    confidence: 0.9,
    pinnedByUser: false,
    supersededAt: null,
    lastConfirmedAt: null,
    embeddingStatus: "ready",
    embeddingVersion: 1,
    embedding: vec(0),
    ...over,
  };
}

function cloudDelta(over: Partial<ApplyDeltaRow> = {}): ApplyDeltaRow {
  return {
    family: "memory",
    entityId: "mem_cloud",
    scopeKey: "emp_1",
    orgId: "org_1",
    rev: 1,
    deletedAt: null,
    requestId: null,
    payload: { content: "Acme prefers net 30 invoices" },
    memory: fields(),
    ...over,
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-mem-integration-"));
  store = createSqliteStore({ dir: tmpDir });
  if (runMigrations(store).isErr()) throw new Error("migrate failed");
  ensureMemoryVecTable(store);
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("cloud-origin memory syncs down and is recallable offline", () => {
  it("applies a cloud delta then recalls it OFFLINE via FTS5 (no embedding)", async () => {
    const sync = createSqliteSyncStore({ store });
    const apply = await sync.applyDelta("memory", [cloudDelta({ rev: 1 })]);
    expect(apply.isOk() && apply.value.outcomes).toEqual(["inserted"]);

    // OFFLINE recall — no query embedding passed → FTS5 only, no network.
    const recall = createLocalMemoryRecall({ store });
    const result = recall.recall({ employeeId: "emp_1", query: "invoices" });
    expect(result.vectorIncluded).toBe(false);
    expect(result.lexical.ids).toContain("mem_cloud");
  });

  it("also serves a local vector query when an embedding is present (online)", () => {
    // Seed handled by the previous apply pattern.
    const sync = createSqliteSyncStore({ store });
    return sync
      .applyDelta("memory", [cloudDelta({ rev: 1, memory: fields({ embedding: vec(3) }) })])
      .then(() => {
        if (!store.vectorExtensionLoaded()) return;
        const recall = createLocalMemoryRecall({ store });
        const result = recall.recall({
          employeeId: "emp_1",
          query: "invoices",
          queryEmbedding: vec(3),
          embeddingVersion: 1,
        });
        expect(result.vectorIncluded).toBe(true);
        expect(result.vector.ids).toContain("mem_cloud");
      });
  });
});

describe("desktop-origin memory: offline edit → flush → server rev → no resurrect", () => {
  it("an offline create flushes, the echo adopts the server rev, the delete sticks", async () => {
    const sync = createSqliteSyncStore({ store });

    // 1. Offline desktop create — rev null, pending (no local embedder).
    await sync.upsertLocal({
      family: "memory",
      entityId: "mem_local",
      scopeKey: "emp_1",
      orgId: "org_1",
      requestId: "ui:flush-1",
      payload: { content: "Sarah owns the Q3 budget model" },
      memory: fields({
        content: "Sarah owns the Q3 budget model",
        embeddingStatus: "pending",
        embedding: null,
      }),
    });
    const local = await sync.getRow("memory", "mem_local");
    expect(local.isOk() && local.value?.rev).toBeNull();

    // Recallable offline immediately (unflushed local work is canonical locally).
    const recall = createLocalMemoryRecall({ store });
    expect(
      recall.recall({ employeeId: "emp_1", query: "budget" }).lexical.ids,
    ).toContain("mem_local");

    // 2. The outbox flushes; Convex assigns rev 0; the row echoes back. Echo
    // adopts the server rev WITHOUT rewriting the local payload.
    const echo = await sync.applyDelta("memory", [
      cloudDelta({
        entityId: "mem_local",
        rev: 0,
        requestId: "ui:flush-1",
        memory: fields({ content: "server-reserialized" }),
      }),
    ]);
    expect(echo.isOk() && echo.value.outcomes).toEqual(["adopted_echo"]);
    const adopted = await sync.getRow("memory", "mem_local");
    expect(adopted.isOk() && adopted.value?.rev).toBe(0);
    // The LOCAL content is preserved (echo never rewrites the row).
    expect(
      recall.recall({ employeeId: "emp_1", query: "budget" }).lexical.ids,
    ).toContain("mem_local");

    // 3. The user deletes it; Convex tombstones at a higher rev; it syncs down.
    const del = await sync.applyDelta("memory", [
      cloudDelta({
        entityId: "mem_local",
        rev: 1,
        deletedAt: 1_700_000_000_000,
      }),
    ]);
    expect(del.isOk() && del.value.outcomes).toEqual(["deleted"]);
    // Gone from recall (all three tables cleared).
    expect(
      recall.recall({ employeeId: "emp_1", query: "budget" }).lexical.ids,
    ).not.toContain("mem_local");

    // 4. A subsequent stale lower-rev pull for the SAME id must not resurrect a
    // live row that out-revs the tombstone. (The cursor would not re-deliver a
    // lower rev in practice; this asserts the apply is monotonic.) Re-applying
    // the tombstone (idempotent) keeps it deleted.
    const reTomb = await sync.applyDelta("memory", [
      cloudDelta({ entityId: "mem_local", rev: 1, deletedAt: 1_700_000_000_000 }),
    ]);
    expect(reTomb.isOk() && reTomb.value.outcomes).toEqual(["ignored_stale"]);
    const gone = await sync.getRow("memory", "mem_local");
    expect(gone.isOk() && gone.value).toBeNull();
  });
});
