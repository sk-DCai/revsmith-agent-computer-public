import { describe, expect, it } from "vitest";
import { AgentRunIdSchema } from "../runtime/run-config.js";
import {
  appendRunEvent,
  appendRunEventWithTestOverrides,
} from "./append-run-event.js";
import {
  type AgentRunEvent,
  AgentRunEventSchema,
  AgentRunEventSourceSchema,
} from "./event-envelope.js";
import {
  createInMemorySeqAllocator,
  createLedgerSeededSeqAllocator,
  eventIdempotencyKey,
} from "./event-seq.js";
import type { LocalEventLedger } from "./local-event-ledger.js";
import {
  ApprovalRequestedPayloadSchema,
  ApprovalResolvedPayloadSchema,
  ArtifactCompletedPayloadSchema,
  ArtifactCreatedPayloadSchema,
  ArtifactUpdatedPayloadSchema,
  InterruptCreatedPayloadSchema,
  InterruptResumedPayloadSchema,
  MessageCreatedPayloadSchema,
  MessageUpdatedPayloadSchema,
  ModelChunkPayloadSchema,
  ModelCompletedPayloadSchema,
  ModelStartedPayloadSchema,
  ProjectionEnqueuedPayloadSchema,
  ProjectionFailedPayloadSchema,
  ProjectionFlushedPayloadSchema,
  ResultRefCreatedPayloadSchema,
  ResultRefPromotedPayloadSchema,
  RunCancelledPayloadSchema,
  RunCompletedPayloadSchema,
  RunFailedPayloadSchema,
  RunStartedPayloadSchema,
  SubagentFinishedPayloadSchema,
  SubagentStartedPayloadSchema,
  TodosUpdatedPayloadSchema,
  ToolCompletedPayloadSchema,
  ToolFailedPayloadSchema,
  ToolOutputPayloadSchema,
  ToolStartedPayloadSchema,
} from "./event-types.js";
import { createInMemoryEventLedger } from "./local-event-ledger.js";
import { replayRunEvents } from "./replay.js";

const RUN_A = AgentRunIdSchema.parse("run_a");
const RUN_B = AgentRunIdSchema.parse("run_b");
const FIXED_DATE = "2026-05-25T00:00:00.000Z";

function fixedNow(): Date {
  return new Date(FIXED_DATE);
}

describe("payload schemas - happy + sad fixtures", () => {
  it("RunStartedPayloadSchema", () => {
    const good = {
      config: {
        agentRunId: "run_1",
        agentThreadId: "thread_1",
        actor: { kind: "user", id: "user_1" },
        model: { provider: "anthropic", modelId: "claude-opus" },
        runtimeLocation: "workflow_step",
        createdAt: FIXED_DATE,
      },
    };
    expect(RunStartedPayloadSchema.safeParse(good).success).toBe(true);
    expect(RunStartedPayloadSchema.safeParse({}).success).toBe(false);
  });

  it("RunCompletedPayloadSchema", () => {
    expect(
      RunCompletedPayloadSchema.safeParse({ durationMs: 1, finalMessageCount: 2 })
        .success,
    ).toBe(true);
    expect(
      RunCompletedPayloadSchema.safeParse({ durationMs: -1, finalMessageCount: 0 })
        .success,
    ).toBe(false);
  });

  it("RunFailedPayloadSchema", () => {
    expect(
      RunFailedPayloadSchema.safeParse({
        error: { kind: "programmer_error", message: "x" },
      }).success,
    ).toBe(true);
    expect(
      RunFailedPayloadSchema.safeParse({ error: { kind: "nope" } }).success,
    ).toBe(false);
  });

  it("RunCancelledPayloadSchema", () => {
    expect(
      RunCancelledPayloadSchema.safeParse({ reason: "user_aborted" }).success,
    ).toBe(true);
    expect(
      RunCancelledPayloadSchema.safeParse({ reason: "unknown_reason" }).success,
    ).toBe(false);
  });

  it("MessageCreatedPayloadSchema", () => {
    expect(
      MessageCreatedPayloadSchema.safeParse({
        messageId: "m1",
        role: "user",
        createdAt: FIXED_DATE,
      }).success,
    ).toBe(true);
    expect(
      MessageCreatedPayloadSchema.safeParse({
        messageId: "m1",
        role: "robot",
        createdAt: FIXED_DATE,
      }).success,
    ).toBe(false);
  });

  it("MessageUpdatedPayloadSchema", () => {
    expect(
      MessageUpdatedPayloadSchema.safeParse({ messageId: "m1", revision: 0 })
        .success,
    ).toBe(true);
    expect(
      MessageUpdatedPayloadSchema.safeParse({ messageId: "m1", revision: -1 })
        .success,
    ).toBe(false);
  });

  it("ModelStartedPayloadSchema", () => {
    expect(
      ModelStartedPayloadSchema.safeParse({
        modelId: "claude-opus",
        provider: "anthropic",
      }).success,
    ).toBe(true);
    expect(ModelStartedPayloadSchema.safeParse({ modelId: "" }).success).toBe(false);
  });

  it("ModelChunkPayloadSchema bounds preview", () => {
    expect(
      ModelChunkPayloadSchema.safeParse({ kind: "text", preview: "hello" }).success,
    ).toBe(true);
    expect(
      ModelChunkPayloadSchema.safeParse({
        kind: "text",
        preview: "x".repeat(257),
      }).success,
    ).toBe(false);
  });

  it("ModelCompletedPayloadSchema", () => {
    expect(
      ModelCompletedPayloadSchema.safeParse({
        modelId: "claude",
        tokensIn: 10,
        tokensOut: 20,
        finishReason: "stop",
      }).success,
    ).toBe(true);
    expect(
      ModelCompletedPayloadSchema.safeParse({ modelId: "claude", tokensIn: -1 })
        .success,
    ).toBe(false);
  });

  it("ToolStartedPayloadSchema", () => {
    expect(
      ToolStartedPayloadSchema.safeParse({
        toolName: "read_file",
        toolCallId: "call_1",
        argsRedacted: { path: "/a" },
      }).success,
    ).toBe(true);
    expect(ToolStartedPayloadSchema.safeParse({ toolName: "" }).success).toBe(
      false,
    );
  });

  it("ToolOutputPayloadSchema", () => {
    expect(
      ToolOutputPayloadSchema.safeParse({
        toolCallId: "c1",
        previewKind: "text",
        preview: "ok",
      }).success,
    ).toBe(true);
    expect(
      ToolOutputPayloadSchema.safeParse({
        toolCallId: "c1",
        previewKind: "movie",
        preview: "ok",
      }).success,
    ).toBe(false);
  });

  it("ToolCompletedPayloadSchema", () => {
    expect(
      ToolCompletedPayloadSchema.safeParse({
        toolCallId: "c1",
        durationMs: 50,
        resultRefIds: ["r1"],
      }).success,
    ).toBe(true);
    expect(
      ToolCompletedPayloadSchema.safeParse({
        toolCallId: "c1",
        durationMs: 50,
      }).success,
    ).toBe(false);
  });

  it("ToolFailedPayloadSchema", () => {
    expect(
      ToolFailedPayloadSchema.safeParse({
        toolCallId: "c1",
        code: "internal",
        message: "boom",
      }).success,
    ).toBe(true);
    expect(
      ToolFailedPayloadSchema.safeParse({ toolCallId: "c1", code: "" }).success,
    ).toBe(false);
  });

  it("ApprovalRequestedPayloadSchema", () => {
    expect(
      ApprovalRequestedPayloadSchema.safeParse({
        interruptId: "i1",
        approvalRef: "shell.write",
        summary: "Run rm -rf",
      }).success,
    ).toBe(true);
    expect(ApprovalRequestedPayloadSchema.safeParse({}).success).toBe(false);
  });

  it("ApprovalResolvedPayloadSchema", () => {
    expect(
      ApprovalResolvedPayloadSchema.safeParse({
        interruptId: "i1",
        decision: "allow",
        actor: { id: "user_1" },
      }).success,
    ).toBe(true);
    expect(
      ApprovalResolvedPayloadSchema.safeParse({
        interruptId: "i1",
        decision: "maybe",
        actor: { id: "user_1" },
      }).success,
    ).toBe(false);
  });

  it("InterruptCreatedPayloadSchema", () => {
    expect(
      InterruptCreatedPayloadSchema.safeParse({
        interruptId: "i1",
        kind: "approval",
        hookToken: "tok_1",
        displaySafePayload: { summary: "do it?" },
      }).success,
    ).toBe(true);
    expect(
      InterruptCreatedPayloadSchema.safeParse({
        interruptId: "i1",
        kind: "telepathic",
        hookToken: "tok_1",
        displaySafePayload: {},
      }).success,
    ).toBe(false);
  });

  it("InterruptResumedPayloadSchema", () => {
    expect(
      InterruptResumedPayloadSchema.safeParse({
        interruptId: "i1",
        idempotencyKey: "k1",
      }).success,
    ).toBe(true);
    expect(
      InterruptResumedPayloadSchema.safeParse({ interruptId: "i1" }).success,
    ).toBe(false);
  });

  it("ArtifactCreatedPayloadSchema", () => {
    expect(
      ArtifactCreatedPayloadSchema.safeParse({
        artifactId: "a1",
        kind: "doc",
        preview: "intro",
      }).success,
    ).toBe(true);
    expect(
      ArtifactCreatedPayloadSchema.safeParse({ artifactId: "", kind: "doc" })
        .success,
    ).toBe(false);
  });

  it("ArtifactUpdatedPayloadSchema", () => {
    expect(
      ArtifactUpdatedPayloadSchema.safeParse({
        artifactId: "a1",
        revision: 1,
      }).success,
    ).toBe(true);
    expect(
      ArtifactUpdatedPayloadSchema.safeParse({
        artifactId: "a1",
        revision: 1.5,
      }).success,
    ).toBe(false);
  });

  it("ArtifactCompletedPayloadSchema", () => {
    expect(
      ArtifactCompletedPayloadSchema.safeParse({ artifactId: "a1" }).success,
    ).toBe(true);
    expect(ArtifactCompletedPayloadSchema.safeParse({}).success).toBe(false);
  });

  it("ResultRefCreatedPayloadSchema", () => {
    expect(
      ResultRefCreatedPayloadSchema.safeParse({
        refId: "r1",
        storage: { kind: "local_state" },
        previewBytes: 128,
      }).success,
    ).toBe(true);
    expect(
      ResultRefCreatedPayloadSchema.safeParse({
        refId: "r1",
        storage: { kind: "telepathic_blob" },
      }).success,
    ).toBe(false);
  });

  it("ResultRefPromotedPayloadSchema", () => {
    expect(
      ResultRefPromotedPayloadSchema.safeParse({
        refId: "r1",
        fromKind: "local_state",
        toKind: "convex_storage",
      }).success,
    ).toBe(true);
    expect(
      ResultRefPromotedPayloadSchema.safeParse({ refId: "r1" }).success,
    ).toBe(false);
  });

  it("ProjectionEnqueuedPayloadSchema", () => {
    expect(
      ProjectionEnqueuedPayloadSchema.safeParse({
        itemKind: "message_timeline",
        itemId: "x1",
      }).success,
    ).toBe(true);
    expect(
      ProjectionEnqueuedPayloadSchema.safeParse({
        itemKind: "messages",
        itemId: "x1",
      }).success,
    ).toBe(false);
  });

  it("ProjectionFlushedPayloadSchema", () => {
    expect(
      ProjectionFlushedPayloadSchema.safeParse({
        itemKind: "audit_event",
        itemId: "x1",
      }).success,
    ).toBe(true);
    expect(ProjectionFlushedPayloadSchema.safeParse({}).success).toBe(false);
  });

  it("ProjectionFailedPayloadSchema", () => {
    expect(
      ProjectionFailedPayloadSchema.safeParse({
        itemKind: "task_or_project",
        itemId: "x1",
        error: { kind: "programmer_error", message: "boom" },
      }).success,
    ).toBe(true);
    expect(
      ProjectionFailedPayloadSchema.safeParse({
        itemKind: "task_or_project",
        itemId: "x1",
        error: { kind: "??" },
      }).success,
    ).toBe(false);
  });

  it("SubagentStartedPayloadSchema", () => {
    expect(
      SubagentStartedPayloadSchema.safeParse({
        parentAgentRunId: "run_1",
        subagentRunId: "run_1.1",
        instructionsPreview: "research X",
      }).success,
    ).toBe(true);
    expect(
      SubagentStartedPayloadSchema.safeParse({
        parentAgentRunId: "",
        subagentRunId: "run_1.1",
        instructionsPreview: "x",
      }).success,
    ).toBe(false);
  });

  it("SubagentFinishedPayloadSchema", () => {
    expect(
      SubagentFinishedPayloadSchema.safeParse({
        subagentRunId: "run_1.1",
        summaryPreview: "done",
        resultRefIds: [],
      }).success,
    ).toBe(true);
    expect(
      SubagentFinishedPayloadSchema.safeParse({ subagentRunId: "run_1.1" })
        .success,
    ).toBe(false);
  });

  it("TodosUpdatedPayloadSchema", () => {
    expect(
      TodosUpdatedPayloadSchema.safeParse({
        todos: [
          { id: "t1", text: "step", status: "pending" },
          { id: "t2", text: "stop", status: "blocked", blockedReason: "x" },
        ],
      }).success,
    ).toBe(true);
    expect(
      TodosUpdatedPayloadSchema.safeParse({
        todos: [{ id: "t1", text: "step", status: "asleep" }],
      }).success,
    ).toBe(false);
  });
});

describe("AgentRunEventSourceSchema", () => {
  it("accepts every source", () => {
    for (const s of ["harness", "agent-host", "bridge", "cloud-worker"]) {
      expect(AgentRunEventSourceSchema.safeParse(s).success).toBe(true);
    }
  });

  it("rejects unknown sources", () => {
    expect(AgentRunEventSourceSchema.safeParse("desktop").success).toBe(false);
  });
});

describe("AgentRunEventSchema envelope", () => {
  const baseEnvelope = {
    eventId: "evt_1",
    agentRunId: RUN_A,
    seq: 1,
    createdAt: FIXED_DATE,
    source: "harness" as const,
  };

  it("accepts a valid model.completed envelope", () => {
    const parsed = AgentRunEventSchema.safeParse({
      ...baseEnvelope,
      type: "model.completed",
      payload: { modelId: "claude" },
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts a valid result-ref.created envelope (hyphen)", () => {
    const parsed = AgentRunEventSchema.safeParse({
      ...baseEnvelope,
      type: "result-ref.created",
      payload: { refId: "r1", storage: { kind: "local_state" } },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects when seq is missing", () => {
    const { seq, ...rest } = baseEnvelope;
    void seq;
    const parsed = AgentRunEventSchema.safeParse({
      ...rest,
      type: "model.started",
      payload: { modelId: "claude", provider: "anthropic" },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects when agentRunId is missing", () => {
    const { agentRunId, ...rest } = baseEnvelope;
    void agentRunId;
    const parsed = AgentRunEventSchema.safeParse({
      ...rest,
      type: "model.started",
      payload: { modelId: "claude", provider: "anthropic" },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects tool.completed with mismatched payload", () => {
    const parsed = AgentRunEventSchema.safeParse({
      ...baseEnvelope,
      type: "tool.completed",
      payload: { modelId: "claude" },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects an unknown event type", () => {
    const parsed = AgentRunEventSchema.safeParse({
      ...baseEnvelope,
      type: "tool.result",
      payload: {},
    });
    expect(parsed.success).toBe(false);
  });
});

describe("createInMemorySeqAllocator", () => {
  it("returns monotonic per-run sequence numbers", async () => {
    const alloc = createInMemorySeqAllocator();
    expect(await alloc.next(RUN_A)).toBe(1);
    expect(await alloc.next(RUN_A)).toBe(2);
    expect(await alloc.next(RUN_A)).toBe(3);
  });

  it("isolates runs", async () => {
    const alloc = createInMemorySeqAllocator();
    await alloc.next(RUN_A);
    expect(await alloc.next(RUN_B)).toBe(1);
    expect(await alloc.peek(RUN_A)).toBe(1);
    expect(await alloc.peek(RUN_B)).toBe(1);
  });

  it("peek without next returns 0", async () => {
    const alloc = createInMemorySeqAllocator();
    expect(await alloc.peek(RUN_A)).toBe(0);
  });
});

describe("createLedgerSeededSeqAllocator", () => {
  // A minimal ledger whose persisted head we control directly, so the test
  // pins the allocator's contract without constructing full event envelopes.
  function fakeLedger(headByRun: Map<string, number>): LocalEventLedger {
    return {
      async append() {
        throw new Error("not used in these tests");
      },
      read() {
        return {
          async *[Symbol.asyncIterator]() {
            // Empty: head()-driven tests never read the event stream.
          },
        };
      },
      async head(agentRunId) {
        return { seq: headByRun.get(agentRunId as string) ?? 0 };
      },
    };
  }

  it("starts from an empty ledger at seq 1", async () => {
    const alloc = createLedgerSeededSeqAllocator(fakeLedger(new Map()));
    expect(await alloc.next(RUN_A)).toBe(1);
    expect(await alloc.next(RUN_A)).toBe(2);
  });

  it("never returns a seq at or below the persisted ledger head", async () => {
    // This is the regression: a fresh allocator constructed AFTER rows exist
    // (e.g. the per-executeTool allocator, after `run.started` was persisted at
    // seq=1) must not restart at 1 and collide.
    const head = new Map<string, number>([[RUN_A as string, 5]]);
    const alloc = createLedgerSeededSeqAllocator(fakeLedger(head));
    expect(await alloc.next(RUN_A)).toBe(6);
    expect(await alloc.next(RUN_A)).toBe(7);
  });

  it("two independent allocators sharing one ledger never collide", async () => {
    // Models allocator A (run lifecycle) and allocator C (per-tool) writing to
    // the same persistent ledger under the same run id. Each `append` advances
    // the shared head; the next allocation off either allocator picks it up.
    const head = new Map<string, number>([[RUN_A as string, 0]]);
    const ledger = fakeLedger(head);
    const allocA = createLedgerSeededSeqAllocator(ledger);
    const allocC = createLedgerSeededSeqAllocator(ledger);

    const a1 = await allocA.next(RUN_A); // 1
    head.set(RUN_A as string, a1); // A persists seq 1
    const c1 = await allocC.next(RUN_A); // must be 2, not 1
    head.set(RUN_A as string, c1);
    const a2 = await allocA.next(RUN_A); // must be 3

    expect(new Set([a1, c1, a2]).size).toBe(3);
    expect(a1).toBe(1);
    expect(c1).toBe(2);
    expect(a2).toBe(3);
  });

  it("advances its own counter ahead of the ledger when next() out-races append", async () => {
    // If several next() calls happen before any append commits, the in-memory
    // counter still guarantees strictly increasing values.
    const alloc = createLedgerSeededSeqAllocator(fakeLedger(new Map()));
    const a = await alloc.next(RUN_A);
    const b = await alloc.next(RUN_A);
    const c = await alloc.next(RUN_A);
    expect([a, b, c]).toEqual([1, 2, 3]);
  });

  it("isolates runs", async () => {
    const head = new Map<string, number>([[RUN_A as string, 9]]);
    const alloc = createLedgerSeededSeqAllocator(fakeLedger(head));
    expect(await alloc.next(RUN_A)).toBe(10);
    expect(await alloc.next(RUN_B)).toBe(1);
  });
});

describe("eventIdempotencyKey", () => {
  it("is stable for identical inputs", () => {
    const a = eventIdempotencyKey({
      agentRunId: RUN_A,
      seq: 1,
      type: "tool.completed",
    });
    const b = eventIdempotencyKey({
      agentRunId: RUN_A,
      seq: 1,
      type: "tool.completed",
    });
    expect(a).toBe(b);
  });

  it("differs when any field differs", () => {
    const a = eventIdempotencyKey({
      agentRunId: RUN_A,
      seq: 1,
      type: "tool.completed",
    });
    expect(
      eventIdempotencyKey({ agentRunId: RUN_B, seq: 1, type: "tool.completed" }),
    ).not.toBe(a);
    expect(
      eventIdempotencyKey({ agentRunId: RUN_A, seq: 2, type: "tool.completed" }),
    ).not.toBe(a);
    expect(
      eventIdempotencyKey({ agentRunId: RUN_A, seq: 1, type: "tool.started" }),
    ).not.toBe(a);
  });
});

function makeMessageCreatedEvent(seq: number, runId = RUN_A): AgentRunEvent {
  return AgentRunEventSchema.parse({
    eventId: `evt_${seq}`,
    agentRunId: runId,
    seq,
    createdAt: FIXED_DATE,
    source: "harness",
    type: "message.created",
    payload: { messageId: `m_${seq}`, role: "assistant", createdAt: FIXED_DATE },
  });
}

describe("createInMemoryEventLedger", () => {
  it("append + read round-trips events in seq order", async () => {
    const ledger = createInMemoryEventLedger();
    await ledger.append(makeMessageCreatedEvent(2));
    await ledger.append(makeMessageCreatedEvent(1));
    await ledger.append(makeMessageCreatedEvent(3));
    const read: AgentRunEvent[] = [];
    for await (const ev of ledger.read({ agentRunId: RUN_A })) {
      read.push(ev);
    }
    expect(read.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("head returns the maximum seq for a run, 0 when empty", async () => {
    const ledger = createInMemoryEventLedger();
    expect((await ledger.head(RUN_A)).seq).toBe(0);
    await ledger.append(makeMessageCreatedEvent(5));
    await ledger.append(makeMessageCreatedEvent(1));
    expect((await ledger.head(RUN_A)).seq).toBe(5);
  });

  it("read supports fromSeq/toSeq/limit", async () => {
    const ledger = createInMemoryEventLedger();
    for (const s of [1, 2, 3, 4, 5]) {
      await ledger.append(makeMessageCreatedEvent(s));
    }
    const collect = async (range: {
      fromSeq?: number;
      toSeq?: number;
      limit?: number;
    }): Promise<number[]> => {
      const out: number[] = [];
      for await (const ev of ledger.read({ agentRunId: RUN_A, ...range })) {
        out.push(ev.seq);
      }
      return out;
    };
    expect(await collect({ fromSeq: 3 })).toEqual([3, 4, 5]);
    expect(await collect({ toSeq: 2 })).toEqual([1, 2]);
    expect(await collect({ fromSeq: 2, toSeq: 4 })).toEqual([2, 3, 4]);
    expect(await collect({ limit: 2 })).toEqual([1, 2]);
  });

  it("append returns validation_error on invalid event", async () => {
    const ledger = createInMemoryEventLedger();
    const bad = { eventId: "evt", seq: -1 } as unknown as AgentRunEvent;
    const result = await ledger.append(bad);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });

  it("isolates ledger reads by agentRunId", async () => {
    const ledger = createInMemoryEventLedger();
    await ledger.append(makeMessageCreatedEvent(1, RUN_A));
    await ledger.append(makeMessageCreatedEvent(1, RUN_B));
    const aSeqs: number[] = [];
    for await (const ev of ledger.read({ agentRunId: RUN_A })) {
      aSeqs.push(ev.seq);
    }
    const bSeqs: number[] = [];
    for await (const ev of ledger.read({ agentRunId: RUN_B })) {
      bSeqs.push(ev.seq);
    }
    expect(aSeqs).toEqual([1]);
    expect(bSeqs).toEqual([1]);
    expect((await ledger.head(RUN_A)).seq).toBe(1);
    expect((await ledger.head(RUN_B)).seq).toBe(1);
  });
});

describe("appendRunEvent", () => {
  it("allocates seq, fills timestamps + id + source, and round-trips via ledger", async () => {
    const ledger = createInMemoryEventLedger();
    const allocator = createInMemorySeqAllocator();
    let idCount = 0;
    const result = await appendRunEventWithTestOverrides(
      {
        ledger,
        allocator,
        source: "harness",
        partial: {
          agentRunId: RUN_A,
          data: {
            type: "model.started",
            payload: { modelId: "claude", provider: "anthropic" },
          },
        },
      },
      {
        now: fixedNow,
        idFactory: () => `evt_${++idCount}`,
      },
    );
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    expect(result.value.eventId).toBe("evt_1");
    expect(result.value.seq).toBe(1);
    expect(result.value.createdAt).toBe(FIXED_DATE);
    expect(result.value.source).toBe("harness");
    expect(result.value.type).toBe("model.started");

    const seen: AgentRunEvent[] = [];
    for await (const ev of ledger.read({ agentRunId: RUN_A })) {
      seen.push(ev);
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]?.eventId).toBe("evt_1");
  });

  it("monotonically allocates seq across multiple appends per run", async () => {
    const ledger = createInMemoryEventLedger();
    const allocator = createInMemorySeqAllocator();
    let idCount = 0;
    const append = async (modelId: string) =>
      appendRunEventWithTestOverrides(
        {
          ledger,
          allocator,
          source: "harness",
          partial: {
            agentRunId: RUN_A,
            data: {
              type: "model.started",
              payload: { modelId, provider: "anthropic" },
            },
          },
        },
        {
          now: fixedNow,
          idFactory: () => `evt_${++idCount}`,
        },
      );
    const r1 = await append("a");
    const r2 = await append("b");
    expect(r1.isOk() && r1.value.seq).toBe(1);
    expect(r2.isOk() && r2.value.seq).toBe(2);
  });

  it("with default appendRunEvent the eventId is server-generated", async () => {
    const ledger = createInMemoryEventLedger();
    const allocator = createInMemorySeqAllocator();
    const r = await appendRunEvent({
      ledger,
      allocator,
      source: "harness",
      partial: {
        agentRunId: RUN_A,
        data: {
          type: "model.started",
          payload: { modelId: "claude", provider: "anthropic" },
        },
      },
    });
    expect(r.isOk()).toBe(true);
    if (r.isErr()) return;
    // crypto.randomUUID() shape
    expect(r.value.eventId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(r.value.seq).toBe(1);
  });
});

describe("replayRunEvents", () => {
  it("returns initial state for an empty event list", () => {
    const state = replayRunEvents<{ count: number }>([], { count: 0 }, [
      (s) => s,
    ]);
    expect(state).toEqual({ count: 0 });
  });

  it("applies a single projector deterministically", () => {
    const events = [
      makeMessageCreatedEvent(1),
      makeMessageCreatedEvent(2),
      makeMessageCreatedEvent(3),
    ];
    // Projector counts tool.completed events; should remain zero here.
    const toolCompletedCounter = (state: { tools: number }, ev: AgentRunEvent) =>
      ev.type === "tool.completed" ? { tools: state.tools + 1 } : state;
    const out = replayRunEvents(events, { tools: 0 }, [toolCompletedCounter]);
    expect(out).toEqual({ tools: 0 });
  });

  it("composes multiple projectors in order", () => {
    const events: AgentRunEvent[] = [
      makeMessageCreatedEvent(1),
      makeMessageCreatedEvent(2),
    ];
    const countMessages = (
      state: { messages: number; tagged: boolean },
      ev: AgentRunEvent,
    ) =>
      ev.type === "message.created"
        ? { ...state, messages: state.messages + 1 }
        : state;
    const flagIfAny = (
      state: { messages: number; tagged: boolean },
      _ev: AgentRunEvent,
    ) => (state.messages > 0 ? { ...state, tagged: true } : state);
    const out = replayRunEvents(events, { messages: 0, tagged: false }, [
      countMessages,
      flagIfAny,
    ]);
    expect(out).toEqual({ messages: 2, tagged: true });
  });

  it("does not mutate the initial state object", () => {
    const initial = { messages: 0 };
    const events = [makeMessageCreatedEvent(1)];
    const incr = (s: { messages: number }, ev: AgentRunEvent) =>
      ev.type === "message.created" ? { messages: s.messages + 1 } : s;
    replayRunEvents(events, initial, [incr]);
    expect(initial).toEqual({ messages: 0 });
  });
});
