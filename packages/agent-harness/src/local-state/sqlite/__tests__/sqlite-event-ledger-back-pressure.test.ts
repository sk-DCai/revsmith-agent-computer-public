// Back-pressure regression test for the SQLite event ledger (Phase 05 Chunk 3,
// DP-05-m).
//
// Verdict on DP-05-m (recorded for the orchestrator): the existing
// `stream/writable-bridge.ts` already enforces back-pressure via the
// WritableStream contract. Inspection of `writable-bridge.ts`:
//   - L107-145: `recordLedger(chunk)` awaits each `appendRunEvent(...)` call
//     serially inside a `for (... of adapted.value)` loop.
//   - L147-154: the `writable.write(chunk)` handler does
//     `await recordLedger(chunk)` BEFORE forwarding to downstream.
// There is no `ledgerPromises` array, no parallel queue, and no unbounded
// accumulation. The WritableStream spec ([WHATWG Streams]) guarantees the next
// `writer.write(chunk2)` call does not invoke the underlying sink's `write`
// handler until the previous returned Promise settles, so back-pressure is
// load-bearing without any bounded `pSettleQueue`. Therefore Phase 05 Chunk 3
// does NOT edit `writable-bridge.ts`; R6 is resolved-by-design.
//
// This test exists as a regression guard: it feeds N=200 chunks through the
// pipeline against the SQLite ledger and asserts strict in-order forwarding
// plus a complete ledger.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UIMessageChunk } from "ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySeqAllocator } from "../../../events/event-seq.js";
import type { AgentRunEvent } from "../../../events/event-envelope.js";
import { AgentRunIdSchema } from "../../../runtime/run-config.js";
import { pipeDurableAgentStreamToLedger } from "../../../stream/writable-bridge.js";
import { runMigrations } from "../migrations/index.js";
import { createSqliteEventLedger } from "../sqlite-event-ledger.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

const RUN = AgentRunIdSchema.parse("run_bp");

let tmpDir: string;
let store: SqliteStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-bp-"));
  store = createSqliteStore({ dir: tmpDir });
  const m = runMigrations(store);
  if (m.isErr()) {
    throw new Error(`runMigrations failed: ${JSON.stringify(m.error)}`);
  }
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("writable-bridge back-pressure (already serial per WritableStream contract)", () => {
  it("forwards 200 chunks in order and lands every one in the SQLite ledger", async () => {
    const N = 200;
    const seen: UIMessageChunk[] = [];
    const downstream = new WritableStream<UIMessageChunk>({
      write(chunk: UIMessageChunk): void {
        seen.push(chunk);
      },
    });
    const ledger = createSqliteEventLedger({ store });
    const allocator = createInMemorySeqAllocator();

    const { writable, done } = pipeDurableAgentStreamToLedger({
      agentRunId: RUN,
      source: "harness",
      ledger,
      allocator,
      downstream,
    });

    const writer = writable.getWriter();
    for (let i = 0; i < N; i += 1) {
      // Each text-delta chunk turns into one `model.chunk` event in the ledger.
      // Use an incrementing delta so ordering bugs would be visible.
      await writer.write({ type: "text-delta", id: "m1", delta: `d${i}` });
    }
    await writer.close();

    const finalResult = await done;
    expect(finalResult.isOk()).toBe(true);

    // 1) Downstream saw every chunk, in order.
    expect(seen).toHaveLength(N);
    for (let i = 0; i < N; i += 1) {
      const chunk = seen[i];
      expect(chunk?.type).toBe("text-delta");
      // text-delta carries `.delta`; cast through unknown for the narrow read.
      const delta = (chunk as { delta?: string }).delta;
      expect(delta).toBe(`d${i}`);
    }

    // 2) The ledger persisted N model.chunk events with monotonic seq.
    const events: AgentRunEvent[] = [];
    for await (const ev of ledger.read({ agentRunId: RUN })) {
      events.push(ev);
    }
    expect(events).toHaveLength(N);
    expect(events.every((e) => e.type === "model.chunk")).toBe(true);
    expect(events.map((e) => e.seq)).toEqual(
      Array.from({ length: N }, (_, i) => i + 1),
    );
  });
});
