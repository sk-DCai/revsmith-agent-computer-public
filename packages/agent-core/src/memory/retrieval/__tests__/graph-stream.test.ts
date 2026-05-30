// P7 — graph as the THIRD RRF stream (agent-core policy side).
//
// The Convex recall action returns RRF-fused candidates over THREE streams
// (lexical + vector + graph); the local-recall path fuses the SAME three streams
// with the SAME fuser via `fuseLocalStreams`. This test exercises the policy
// seam: query entities matched → graph lookup contributed a candidate the
// lexical stream missed → it fuses through RRF and survives the weight+budget
// selection. It also asserts a STALE-edge candidate (one the data plane skipped,
// so it never appears in the graph stream) is absent from the fused result.

import { describe, expect, it } from "vitest";
import {
  fuseLocalStreams,
  type LocalCandidateSignals,
} from "../fuse-local-streams.js";
import type { RankedStream } from "../rrf.js";
import { selectWeightedCandidates } from "../weight-and-budget.js";

function signals(
  id: string,
  content: string,
  type: LocalCandidateSignals["type"] = "fact",
): LocalCandidateSignals {
  return {
    id,
    content,
    type,
    pinnedByUser: false,
    workspaceId: null,
    channel: null,
    sourceConversationId: null,
    supersededAt: null,
    lastConfirmedAt: null,
  };
}

describe("graph stream — third RRF stream fuses via the shared fuser", () => {
  it("a graph-only candidate (missed by lexical) fuses in and survives selection", () => {
    // Lexical found `a`; vector found `a`,`b`; the GRAPH stream (entity-anchored)
    // surfaces `g` that neither lexical nor vector returned.
    const lexical: RankedStream = { ids: ["a"] };
    const vector: RankedStream = { ids: ["a", "b"] };
    const graph: RankedStream = { ids: ["g", "b"] };

    const byId = new Map<string, LocalCandidateSignals>([
      ["a", signals("a", "acme net-30 terms")],
      ["b", signals("b", "acme uses hubspot")],
      ["g", signals("g", "alice chen is the acme contact")],
    ]);

    const result = fuseLocalStreams({
      streams: [lexical, vector, graph],
      candidatesById: byId,
      vectorIncluded: true,
    });
    const ids = result.candidates.map((c) => c.id);
    // The graph-only candidate is present in the fused set.
    expect(ids).toContain("g");
    expect(ids).toContain("a");
    expect(ids).toContain("b");

    // It survives the weight+budget selection (no pin, default context).
    const selected = selectWeightedCandidates(result.candidates, {});
    expect(selected.map((c) => c.id)).toContain("g");
  });

  it("adaptive RRF: with only the graph stream populated, it still returns its candidates", () => {
    const result = fuseLocalStreams({
      streams: [{ ids: [] }, { ids: [] }, { ids: ["g1", "g2"] }],
      candidatesById: new Map<string, LocalCandidateSignals>([
        ["g1", signals("g1", "graph fact one")],
        ["g2", signals("g2", "graph fact two")],
      ]),
      vectorIncluded: false,
    });
    expect(result.candidates.map((c) => c.id)).toEqual(["g1", "g2"]);
  });

  it("a STALE-edge candidate (omitted from the graph stream by the data plane) is absent", () => {
    // The data plane (Convex `internalGraphRecall`) skips memories whose graph
    // evidence sits on a stale edge — so `stale1` never appears in any stream.
    const lexical: RankedStream = { ids: ["a"] };
    const graph: RankedStream = { ids: ["g"] }; // `stale1` intentionally absent
    const byId = new Map<string, LocalCandidateSignals>([
      ["a", signals("a", "acme net-30")],
      ["g", signals("g", "acme contact alice")],
    ]);
    const result = fuseLocalStreams({
      streams: [lexical, { ids: [] }, graph],
      candidatesById: byId,
      vectorIncluded: false,
    });
    expect(result.candidates.map((c) => c.id)).not.toContain("stale1");
    expect(result.candidates.map((c) => c.id).sort()).toEqual(["a", "g"]);
  });
});
