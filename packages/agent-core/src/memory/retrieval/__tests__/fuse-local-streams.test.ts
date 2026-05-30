// P5 — fuse-local-streams + local-recall-port unit tests.
//
// Asserts that local recall reuses the SAME P4 RRF fuser (a row in BOTH streams
// scores higher than a row in one), that the cold-start case is safe, and that
// the local `RecallPort` adapter threads the fused result so `runRecall` can
// weight it — i.e. the policy half is shared, only the source differs.

import { describe, expect, it } from "vitest";
import {
  fuseLocalStreams,
  type LocalCandidateSignals,
} from "../fuse-local-streams.js";
import { createLocalRecallPort } from "../local-recall-port.js";
import { runRecall } from "../run-recall.js";

function signals(
  id: string,
  over: Partial<LocalCandidateSignals> = {},
): LocalCandidateSignals {
  return {
    id,
    content: `content for ${id}`,
    type: "fact",
    pinnedByUser: false,
    workspaceId: null,
    channel: null,
    sourceConversationId: null,
    supersededAt: null,
    lastConfirmedAt: null,
    ...over,
  };
}

describe("fuseLocalStreams", () => {
  it("reuses the shared RRF fuser: a row in both streams outranks single-stream rows", () => {
    const byId = new Map<string, LocalCandidateSignals>([
      ["a", signals("a")],
      ["b", signals("b")],
      ["c", signals("c")],
    ]);
    const result = fuseLocalStreams({
      // a appears in BOTH lexical + vector; b only lexical; c only vector.
      streams: [{ ids: ["a", "b"] }, { ids: ["a", "c"] }],
      candidatesById: byId,
      vectorIncluded: true,
    });
    expect(result.candidates[0]?.id).toBe("a");
    // a's score = 1/60 + 1/60; b and c each = 1/60.
    const a = result.candidates.find((x) => x.id === "a");
    const b = result.candidates.find((x) => x.id === "b");
    expect(a && b && a.rrfScore).toBeGreaterThan(b ? b.rrfScore : 0);
    expect(result.vectorIncluded).toBe(true);
  });

  it("cold start (empty streams) returns no candidates, never throws", () => {
    const result = fuseLocalStreams({
      streams: [{ ids: [] }, { ids: [] }],
      candidatesById: new Map(),
      vectorIncluded: false,
    });
    expect(result.candidates).toEqual([]);
  });

  it("drops a signal row with an unknown memory type (never mis-weights)", () => {
    const byId = new Map<string, LocalCandidateSignals>([
      ["good", signals("good")],
      ["bad", signals("bad", { type: "not-a-real-type" })],
    ]);
    const result = fuseLocalStreams({
      streams: [{ ids: ["good", "bad"] }],
      candidatesById: byId,
      vectorIncluded: false,
    });
    expect(result.candidates.map((c) => c.id)).toEqual(["good"]);
  });
});

describe("createLocalRecallPort + runRecall (local-first, shared weight table)", () => {
  it("fuses local streams and applies the P4 weight table downstream", async () => {
    const port = createLocalRecallPort({
      runLocalStreams: () => ({
        streams: [{ ids: ["rule_row", "ctx_row"] }],
        candidatesById: new Map<string, LocalCandidateSignals>([
          // a rule outranks a context row via the type weight (rule=3, ctx=2)
          ["rule_row", signals("rule_row", { type: "rule" })],
          ["ctx_row", signals("ctx_row", { type: "context" })],
        ]),
        vectorIncluded: false,
      }),
    });
    const result = await runRecall({
      port,
      employeeId: "emp_1",
      query: "anything",
    });
    expect(result.items[0]?.id).toBe("rule_row");
    expect(result.vectorIncluded).toBe(false);
  });

  it("an empty mirror (pre-hydration) returns no items, never throws", async () => {
    const port = createLocalRecallPort({
      runLocalStreams: () => ({
        streams: [{ ids: [] }],
        candidatesById: new Map(),
        vectorIncluded: false,
      }),
    });
    const result = await runRecall({ port, employeeId: "emp_1", query: "x" });
    expect(result.items).toEqual([]);
  });
});
