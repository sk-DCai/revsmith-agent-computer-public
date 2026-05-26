// Vitest suite for the SQLite-backed `LocalEventLedger` (Phase 05 Chunk 3).
// Mirrors `events/events.test.ts::createInMemoryEventLedger` behaviors against
// a real SQLite file under `os.tmpdir()` per DP-05-h.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AgentRunEvent,
  AgentRunEventSchema,
} from "../../../events/event-envelope.js";
import { AgentRunIdSchema } from "../../../runtime/run-config.js";
import { runMigrations } from "../migrations/index.js";
import { createSqliteEventLedger } from "../sqlite-event-ledger.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

const RUN_A = AgentRunIdSchema.parse("run_a");
const RUN_B = AgentRunIdSchema.parse("run_b");
const FIXED_DATE = "2026-05-25T00:00:00.000Z";

let tmpDir: string;
let store: SqliteStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-evt-"));
  store = createSqliteStore({ dir: tmpDir });
  const migrated = runMigrations(store);
  if (migrated.isErr()) {
    throw new Error(`runMigrations failed: ${JSON.stringify(migrated.error)}`);
  }
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeMessageCreatedEvent(
  seq: number,
  runId = RUN_A,
  overrides: { eventId?: string } = {},
): AgentRunEvent {
  return AgentRunEventSchema.parse({
    eventId: overrides.eventId ?? `evt_${runId}_${seq}`,
    agentRunId: runId,
    seq,
    createdAt: FIXED_DATE,
    source: "harness",
    type: "message.created",
    payload: { messageId: `m_${seq}`, role: "assistant", createdAt: FIXED_DATE },
  });
}

function makeToolCompletedEvent(
  seq: number,
  runId = RUN_A,
  overrides: { eventId?: string } = {},
): AgentRunEvent {
  return AgentRunEventSchema.parse({
    eventId: overrides.eventId ?? `evt_${runId}_${seq}`,
    agentRunId: runId,
    seq,
    createdAt: FIXED_DATE,
    source: "harness",
    type: "tool.completed",
    payload: {
      toolCallId: `call_${seq}`,
      durationMs: 50,
      resultRefIds: [`ref_${seq}`],
    },
  });
}

async function collect(
  iter: AsyncIterable<AgentRunEvent>,
): Promise<AgentRunEvent[]> {
  const out: AgentRunEvent[] = [];
  for await (const ev of iter) {
    out.push(ev);
  }
  return out;
}

describe("createSqliteEventLedger - round-trip", () => {
  it("append + read returns the same envelope (deep-equal)", async () => {
    const ledger = createSqliteEventLedger({ store });
    const event = makeMessageCreatedEvent(1);
    const appended = await ledger.append(event);
    expect(appended.isOk()).toBe(true);
    const seen = await collect(ledger.read({ agentRunId: RUN_A }));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(event);
  });

  it("preserves a tool.completed payload (discriminator round-trip)", async () => {
    const ledger = createSqliteEventLedger({ store });
    const event = makeToolCompletedEvent(2);
    const appended = await ledger.append(event);
    expect(appended.isOk()).toBe(true);
    const seen = await collect(ledger.read({ agentRunId: RUN_A }));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.type).toBe("tool.completed");
    if (seen[0]?.type === "tool.completed") {
      expect(seen[0].payload.toolCallId).toBe("call_2");
      expect(seen[0].payload.resultRefIds).toEqual(["ref_2"]);
    }
  });

  it("preserves workflowRunId when present, and omits when absent", async () => {
    const ledger = createSqliteEventLedger({ store });
    const withWf = AgentRunEventSchema.parse({
      eventId: "evt_wf_1",
      agentRunId: RUN_A,
      workflowRunId: "wf_1",
      seq: 1,
      createdAt: FIXED_DATE,
      source: "harness",
      type: "message.created",
      payload: { messageId: "m1", role: "user", createdAt: FIXED_DATE },
    });
    const withoutWf = makeMessageCreatedEvent(2);
    expect((await ledger.append(withWf)).isOk()).toBe(true);
    expect((await ledger.append(withoutWf)).isOk()).toBe(true);
    const seen = await collect(ledger.read({ agentRunId: RUN_A }));
    expect(seen).toHaveLength(2);
    expect(seen[0]?.workflowRunId).toBe("wf_1");
    expect(seen[1]?.workflowRunId).toBeUndefined();
  });
});

describe("createSqliteEventLedger - isolation", () => {
  it("multiple runs are isolated by agent_run_id", async () => {
    const ledger = createSqliteEventLedger({ store });
    await ledger.append(makeMessageCreatedEvent(1, RUN_A));
    await ledger.append(makeMessageCreatedEvent(1, RUN_B));
    await ledger.append(makeMessageCreatedEvent(2, RUN_A));

    const aSeen = await collect(ledger.read({ agentRunId: RUN_A }));
    const bSeen = await collect(ledger.read({ agentRunId: RUN_B }));
    expect(aSeen.map((e) => e.seq)).toEqual([1, 2]);
    expect(bSeen.map((e) => e.seq)).toEqual([1]);
    expect((await ledger.head(RUN_A)).seq).toBe(2);
    expect((await ledger.head(RUN_B)).seq).toBe(1);
  });
});

describe("createSqliteEventLedger - constraint errors", () => {
  it("duplicate (agent_run_id, seq) returns validation_error[seq]", async () => {
    const ledger = createSqliteEventLedger({ store });
    const first = await ledger.append(makeMessageCreatedEvent(1));
    expect(first.isOk()).toBe(true);
    const dup = await ledger.append(
      makeMessageCreatedEvent(1, RUN_A, { eventId: "evt_a_1_dup" }),
    );
    expect(dup.isErr()).toBe(true);
    if (dup.isErr()) {
      expect(dup.error.kind).toBe("validation_error");
      if (dup.error.kind === "validation_error") {
        expect(dup.error.path).toEqual(["seq"]);
      }
    }
  });

  it("duplicate event_id (different seq) returns validation_error[eventId]", async () => {
    const ledger = createSqliteEventLedger({ store });
    const first = await ledger.append(
      makeMessageCreatedEvent(1, RUN_A, { eventId: "evt_shared" }),
    );
    expect(first.isOk()).toBe(true);
    const dup = await ledger.append(
      makeMessageCreatedEvent(2, RUN_A, { eventId: "evt_shared" }),
    );
    expect(dup.isErr()).toBe(true);
    if (dup.isErr()) {
      expect(dup.error.kind).toBe("validation_error");
      if (dup.error.kind === "validation_error") {
        expect(dup.error.path).toEqual(["eventId"]);
      }
    }
  });

  it("returns validation_error on a malformed envelope (Zod fails first)", async () => {
    const ledger = createSqliteEventLedger({ store });
    const bad = { eventId: "evt", seq: -1 } as unknown as AgentRunEvent;
    const result = await ledger.append(bad);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });
});

describe("createSqliteEventLedger - head()", () => {
  it("returns { seq: 0 } on empty run", async () => {
    const ledger = createSqliteEventLedger({ store });
    expect((await ledger.head(RUN_A)).seq).toBe(0);
  });

  it("returns the max seq after appends", async () => {
    const ledger = createSqliteEventLedger({ store });
    await ledger.append(makeMessageCreatedEvent(2));
    await ledger.append(makeMessageCreatedEvent(5));
    await ledger.append(makeMessageCreatedEvent(3));
    expect((await ledger.head(RUN_A)).seq).toBe(5);
  });
});

describe("createSqliteEventLedger - read range/limit/order", () => {
  it("honors fromSeq, toSeq, limit and orders ASC", async () => {
    const ledger = createSqliteEventLedger({ store });
    // Append out of order to prove ORDER BY seq ASC wins.
    for (const s of [3, 1, 5, 2, 4]) {
      await ledger.append(makeMessageCreatedEvent(s));
    }
    expect(
      (await collect(ledger.read({ agentRunId: RUN_A }))).map((e) => e.seq),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(
      (
        await collect(ledger.read({ agentRunId: RUN_A, fromSeq: 3 }))
      ).map((e) => e.seq),
    ).toEqual([3, 4, 5]);
    expect(
      (
        await collect(ledger.read({ agentRunId: RUN_A, toSeq: 2 }))
      ).map((e) => e.seq),
    ).toEqual([1, 2]);
    expect(
      (
        await collect(
          ledger.read({ agentRunId: RUN_A, fromSeq: 2, toSeq: 4 }),
        )
      ).map((e) => e.seq),
    ).toEqual([2, 3, 4]);
    expect(
      (
        await collect(ledger.read({ agentRunId: RUN_A, limit: 2 }))
      ).map((e) => e.seq),
    ).toEqual([1, 2]);
  });
});

describe("createSqliteEventLedger - snapshot semantics", () => {
  it("an already-started iterator does not observe later appends", async () => {
    const ledger = createSqliteEventLedger({ store });
    for (const s of [1, 2, 3]) {
      await ledger.append(makeMessageCreatedEvent(s));
    }
    const iter = ledger.read({ agentRunId: RUN_A })[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.done).toBe(false);
    expect(first.value?.seq).toBe(1);
    // Append while the iterator is mid-flight; the snapshot from the cursor
    // must continue to yield only [2, 3].
    await ledger.append(makeMessageCreatedEvent(4));
    await ledger.append(makeMessageCreatedEvent(5));
    const rest: number[] = [];
    let n = await iter.next();
    while (!n.done) {
      rest.push(n.value.seq);
      n = await iter.next();
    }
    expect(rest).toEqual([2, 3]);
  });
});

describe("createSqliteEventLedger - corrupt rows", () => {
  it("throws when a row has invalid payload_json", async () => {
    const ledger = createSqliteEventLedger({ store });
    await ledger.append(makeMessageCreatedEvent(1));
    // Inject a row with non-JSON payload via raw SQL. Replay must fail visibly
    // rather than pretending the timeline is complete.
    store
      .prepare<
        [string, number, string, string, string, string, string],
        unknown
      >(
        "INSERT INTO agent_run_events " +
          "(agent_run_id, seq, event_id, type, source, created_at, payload_json) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(RUN_A, 2, "evt_corrupt", "message.created", "harness", FIXED_DATE, "not-json");
    await ledger.append(makeMessageCreatedEvent(3));
    await expect(collect(ledger.read({ agentRunId: RUN_A }))).rejects.toMatchObject({
      kind: "programmer_error",
      message: expect.stringContaining("corrupt agent_run_events payload"),
    });
  });

  it("throws when a row envelope fails AgentRunEventSchema", async () => {
    const ledger = createSqliteEventLedger({ store });
    await ledger.append(makeMessageCreatedEvent(1));
    // Insert a structurally valid JSON payload but unknown type.
    store
      .prepare<
        [string, number, string, string, string, string, string],
        unknown
      >(
        "INSERT INTO agent_run_events " +
          "(agent_run_id, seq, event_id, type, source, created_at, payload_json) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        RUN_A,
        2,
        "evt_bad_type",
        "tool.result",
        "harness",
        FIXED_DATE,
        JSON.stringify({}),
      );
    await expect(collect(ledger.read({ agentRunId: RUN_A }))).rejects.toMatchObject({
      kind: "validation_error",
      message: expect.stringContaining("corrupt agent_run_events row"),
    });
  });
});

describe("createSqliteEventLedger - restart prelude (Chunk 7 owns full suite)", () => {
  it("rebuilds across close()/createSqliteStore()/createSqliteEventLedger() and reads back", async () => {
    const ledger = createSqliteEventLedger({ store });
    await ledger.append(makeMessageCreatedEvent(1));
    await ledger.append(makeMessageCreatedEvent(2));
    store.close();

    const reopened = createSqliteStore({ dir: tmpDir });
    // Replace the suite-scoped store so afterEach cleans up the live handle.
    store = reopened;
    const ledger2 = createSqliteEventLedger({ store: reopened });
    const seen = await collect(ledger2.read({ agentRunId: RUN_A }));
    expect(seen.map((e) => e.seq)).toEqual([1, 2]);
    expect((await ledger2.head(RUN_A)).seq).toBe(2);
  });
});

describe("createSqliteEventLedger - iterator finalization", () => {
  it("breaking out early releases the prepared statement; later appends still work", async () => {
    const ledger = createSqliteEventLedger({ store });
    for (const s of [1, 2, 3, 4, 5]) {
      await ledger.append(makeMessageCreatedEvent(s));
    }
    let firstSeq: number | undefined;
    for await (const ev of ledger.read({ agentRunId: RUN_A })) {
      firstSeq = ev.seq;
      break; // triggers iterator `finally`/`return`
    }
    expect(firstSeq).toBe(1);

    // Append after early-break must succeed (no held prepared-statement lock).
    const after = await ledger.append(makeMessageCreatedEvent(6));
    expect(after.isOk()).toBe(true);
    const all = await collect(ledger.read({ agentRunId: RUN_A }));
    expect(all.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
