// Vitest crash/restart/replay suite for the SqliteLocalState aggregator
// (Phase 05 Chunk 7). Satisfies the Phase 05 exit-gate clause "agent-host
// restart can replay timeline state from SQLite".
//
// Scenarios:
// 1. Encrypted run: write ledger + queue + snapshots + preview cache + refs,
//    forcibly close mid-flow, reopen with a fresh `createSqliteLocalState`,
//    and assert every port surface restores its rows + bytes.
// 2. Cancel mid-flush: enqueue items, run flush with a handler that throws
//    on the 3rd item; reopen and assert all items are still present (handler
//    err leaves items in the queue per the projection contract).
// 3. Plaintext mode: the same scenario without an encryption adapter still
//    works end-to-end.
// 4. `convex_storage` refs have no local body but `preview()` still works
//    (DP-05-c body-only scope reminder).
//
// Implementation note: We re-use the same `dir` across `createSqliteLocalState`
// calls to simulate a process restart. The `close()` -> reopen pattern stands
// in for a real crash because better-sqlite3 / WAL guarantee durability up to
// the last committed transaction.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { err, ok } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AgentRunEvent,
  AgentRunEventSchema,
} from "../../events/event-envelope.js";
import {
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
} from "../../projection/projection-queue.js";
import { AgentRunIdSchema } from "../../runtime/run-config.js";
import {
  createAesGcmAdapter,
  createEnvKeyProvider,
} from "../encryption.js";
import {
  type SqliteLocalState,
  createSqliteLocalState,
} from "../local-state-port.js";

const ENV_VAR = "REVSMITH_CRASH_RESTART_KEK";

const RUN_A = AgentRunIdSchema.parse("run_crash_a");
const RUN_B = AgentRunIdSchema.parse("run_crash_b");
const RUN_C = AgentRunIdSchema.parse("run_crash_c");
const RUNS = [RUN_A, RUN_B, RUN_C] as const;
const FIXED_DATE = "2026-05-25T00:00:00.000Z";

let tmpDir: string;
let savedEnv: string | undefined;
const handles: SqliteLocalState[] = [];

function makeEvent(runId: string, seq: number): AgentRunEvent {
  return AgentRunEventSchema.parse({
    eventId: `evt_${runId}_${seq}`,
    agentRunId: runId,
    seq,
    createdAt: FIXED_DATE,
    source: "harness",
    type: "message.created",
    payload: {
      messageId: `m_${runId}_${seq}`,
      role: "assistant",
      createdAt: FIXED_DATE,
    },
  });
}

function makeQueueItem(seq: number, itemId = `q_${seq}`): ProjectionQueueItem {
  return ProjectionQueueItemSchema.parse({
    itemId,
    itemKind: "message_timeline",
    agentRunId: RUN_A,
    seq,
    payload: { id: itemId, payload: "p" },
    enqueuedAt: FIXED_DATE,
  });
}

function makeBase64Key(): string {
  // 32 random bytes for AES-256.
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) bytes[i] = (i * 7 + 13) & 0xff;
  return Buffer.from(bytes).toString("base64");
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-crash-"));
  savedEnv = process.env[ENV_VAR];
  process.env[ENV_VAR] = makeBase64Key();
  handles.length = 0;
});

afterEach(() => {
  for (const h of handles) {
    try {
      h.close();
    } catch {
      // ignore
    }
  }
  handles.length = 0;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env[ENV_VAR];
  else process.env[ENV_VAR] = savedEnv;
});

function openEncrypted(): SqliteLocalState {
  const port = createSqliteLocalState({
    dir: tmpDir,
    encryption: createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    }),
  });
  handles.push(port);
  return port;
}

function openPlain(): SqliteLocalState {
  const port = createSqliteLocalState({ dir: tmpDir });
  handles.push(port);
  return port;
}

describe("SqliteLocalState - crash/restart/replay (encrypted)", () => {
  it("ledger / queue / snapshots / preview / refs all survive a process restart", async () => {
    // ---- Phase 1: write under the first handle ----------------------------
    const first = openEncrypted();

    // 50 events across 3 runs
    let counter = 0;
    for (const runId of RUNS) {
      const runCount = runId === RUN_A ? 20 : runId === RUN_B ? 15 : 15;
      for (let i = 1; i <= runCount; i += 1) {
        counter += 1;
        const appended = await first.ledger.append(makeEvent(runId, i));
        expect(appended.isOk()).toBe(true);
      }
    }
    expect(counter).toBe(50);

    // 10 projection items
    for (let i = 1; i <= 10; i += 1) {
      const r = await first.projectionQueue.enqueue(makeQueueItem(i));
      expect(r.isOk()).toBe(true);
    }

    // 5 replay snapshots on RUN_A (seq 1..5)
    for (let i = 1; i <= 5; i += 1) {
      const s = await first.replaySnapshots.save({
        agentRunId: RUN_A,
        seq: i,
        snapshot: { runId: RUN_A, atSeq: i, marker: `snap_${i}` },
      });
      expect(s.isOk()).toBe(true);
    }

    // 5 preview cache rows
    const previewKeys: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const key = `pk_${i}`;
      previewKeys.push(key);
      const r = await first.previewCache.put({
        key,
        bytes: new TextEncoder().encode(`preview_${i}`),
      });
      expect(r.isOk()).toBe(true);
    }

    // 5 result refs: 3 local_state, 2 convex_storage
    const localRefIds: string[] = [];
    const convexRefIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const r = await first.refStore.create({
        kind: "local_state",
        bytes: `body_local_${i}`,
        previewText: `preview_local_${i}`,
        previewKind: "text",
        agentRunId: RUN_A,
      });
      if (!r.isOk()) throw new Error("create local ref failed");
      localRefIds.push(r.value.refId);
    }
    for (let i = 1; i <= 2; i += 1) {
      const r = await first.refStore.create({
        kind: "convex_storage",
        bytes: `body_convex_${i}`,
        previewText: `preview_convex_${i}`,
        previewKind: "text",
        agentRunId: RUN_A,
      });
      if (!r.isOk()) throw new Error("create convex ref failed");
      convexRefIds.push(r.value.refId);
    }

    // ---- Phase 2: "crash" - forcibly close mid-flow ----------------------
    first.close();

    // ---- Phase 3: reopen via a fresh aggregator --------------------------
    const second = openEncrypted();

    // Ledger heads match last appended seq per run.
    expect((await second.ledger.head(RUN_A)).seq).toBe(20);
    expect((await second.ledger.head(RUN_B)).seq).toBe(15);
    expect((await second.ledger.head(RUN_C)).seq).toBe(15);

    // Replay snapshot for RUN_A returns the most recent (seq=5).
    const snap = await second.replaySnapshots.load({ agentRunId: RUN_A });
    expect(snap.isOk()).toBe(true);
    if (snap.isOk() && snap.value !== null) {
      expect(snap.value.seq).toBe(5);
      expect(snap.value.snapshot).toEqual({
        runId: RUN_A,
        atSeq: 5,
        marker: "snap_5",
      });
    } else {
      throw new Error("snapshot missing after reopen");
    }

    // Projection queue still holds all 10 items.
    const seenIds: string[] = [];
    const flushed = await second.projectionQueue.flush(async (items) => {
      for (const it of items) seenIds.push(it.itemId);
      return ok(undefined);
    });
    expect(flushed.isOk()).toBe(true);
    expect(seenIds.length).toBe(10);

    // Preview cache rows decrypt correctly via the new handle.
    for (let i = 1; i <= 5; i += 1) {
      const got = await second.previewCache.get(`pk_${i}`);
      expect(got.isOk()).toBe(true);
      if (got.isOk() && got.value !== null) {
        expect(new TextDecoder().decode(got.value.bytes)).toBe(
          `preview_${i}`,
        );
      } else {
        throw new Error(`preview pk_${i} missing or err`);
      }
    }

    // Local-state refs decrypt and read back as plaintext.
    for (let i = 0; i < localRefIds.length; i += 1) {
      const refId = localRefIds[i];
      if (refId === undefined) throw new Error("missing refId");
      const r = await second.refStore.read(refId);
      expect(r.isOk()).toBe(true);
      if (r.isOk()) {
        expect(new TextDecoder().decode(r.value.bytes)).toBe(
          `body_local_${i + 1}`,
        );
      }
    }

    // Convex-storage refs: no local body (read should return not_found), but
    // preview() works.
    for (let i = 0; i < convexRefIds.length; i += 1) {
      const refId = convexRefIds[i];
      if (refId === undefined) throw new Error("missing refId");
      const readR = await second.refStore.read(refId);
      expect(readR.isErr()).toBe(true);
      if (readR.isErr()) {
        expect(readR.error.kind).toBe("tool_error");
      }
      const previewR = await second.refStore.preview(refId);
      expect(previewR.isOk()).toBe(true);
      if (previewR.isOk()) {
        expect(previewR.value.previewText).toBe(`preview_convex_${i + 1}`);
        expect(previewR.value.previewKind).toBe("text");
      }
    }
  });
});

describe("SqliteLocalState - cancel mid-flush", () => {
  it("handler error leaves all items in the queue (idempotent reopen)", async () => {
    const first = openEncrypted();

    // Enqueue 5 items.
    for (let i = 1; i <= 5; i += 1) {
      const r = await first.projectionQueue.enqueue(makeQueueItem(i));
      if (!r.isOk()) throw new Error("enqueue failed");
    }

    // Handler errors on the 3rd item -> the whole batch is reported failed.
    const flushR = await first.projectionQueue.flush(async (items) => {
      // Items must include all 5 (default maxBatch=100).
      expect(items.length).toBe(5);
      return err({
        kind: "tool_error",
        toolName: "projection",
        code: "internal",
        message: "simulated mid-flush failure",
      });
    });
    expect(flushR.isOk()).toBe(true);
    if (flushR.isOk()) expect(flushR.value.failed).toBe(5);

    // "Crash" + reopen.
    first.close();
    const second = openEncrypted();

    // All 5 items are still present.
    const seen: string[] = [];
    const flush2 = await second.projectionQueue.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(flush2.isOk()).toBe(true);
    expect(seen.length).toBe(5);
  });
});

describe("SqliteLocalState - crash/restart/replay (plaintext)", () => {
  it("works end-to-end with no encryption adapter", async () => {
    const first = openPlain();
    for (let i = 1; i <= 10; i += 1) {
      const appended = await first.ledger.append(makeEvent(RUN_A, i));
      if (!appended.isOk()) throw new Error("append failed");
    }
    const r = await first.refStore.create({
      kind: "local_state",
      bytes: "plain-body",
      agentRunId: RUN_A,
    });
    if (!r.isOk()) throw new Error("create failed");
    const refId = r.value.refId;
    await first.previewCache.put({
      key: "plain_pk",
      bytes: new TextEncoder().encode("plain-preview"),
    });
    first.close();

    const second = openPlain();
    expect((await second.ledger.head(RUN_A)).seq).toBe(10);
    const read = await second.refStore.read(refId);
    expect(read.isOk()).toBe(true);
    if (read.isOk()) {
      expect(new TextDecoder().decode(read.value.bytes)).toBe("plain-body");
    }
    const cached = await second.previewCache.get("plain_pk");
    expect(cached.isOk()).toBe(true);
    if (cached.isOk() && cached.value !== null) {
      expect(new TextDecoder().decode(cached.value.bytes)).toBe(
        "plain-preview",
      );
    }
  });
});
