import { describe, expect, it } from "vitest";
import {
  recallResultToDigest,
  type RecallDigest,
} from "../recall-digest.js";
import type { RunRecallResult } from "../run-recall.js";
import type { WeightedCandidate } from "../weight-and-budget.js";
import type { RecalledEvidence } from "../recall-port.js";
import type {
  DurableMemorySnippet,
  EvidenceMemorySnippet,
} from "../../../turn-loop/types.js";

function weighted(overrides: Partial<WeightedCandidate>): WeightedCandidate {
  return {
    id: overrides.id ?? "m1",
    content: overrides.content ?? "content",
    type: overrides.type ?? "fact",
    pinnedByUser: overrides.pinnedByUser ?? false,
    rrfScore: overrides.rrfScore ?? 0.01,
    weightedScore: overrides.weightedScore ?? 1,
    supersededAt: overrides.supersededAt ?? null,
    ...overrides,
  };
}

function evidence(overrides: Partial<RecalledEvidence> = {}): RecalledEvidence {
  return {
    id: overrides.id ?? "e1",
    kind: overrides.kind ?? "message",
    title: overrides.title ?? "Recent Acme detail",
    text: overrides.text ?? "Earlier today, user mentioned Acme.",
    entityMentions: overrides.entityMentions ?? [{ text: "Acme", typeHint: "customer" }],
    paths: overrides.paths ?? ["finance/acme/q3.xlsx"],
    apps: overrides.apps ?? ["gmail"],
    externalIds: overrides.externalIds ?? ["ext_1"],
    sourceRefs: overrides.sourceRefs ?? [{ kind: "message", id: "msg_1" }],
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    expiresAt: overrides.expiresAt ?? 1_700_086_400_000,
    score: overrides.score ?? 0.7,
    conversationId: overrides.conversationId ?? "conv_1",
    taskId: overrides.taskId ?? null,
    workspaceId: overrides.workspaceId ?? null,
    channel: overrides.channel ?? null,
  };
}

function result(overrides: Partial<RunRecallResult> = {}): RunRecallResult {
  return {
    items: overrides.items ?? [],
    evidence: overrides.evidence ?? [],
    vectorIncluded: overrides.vectorIncluded ?? false,
  };
}

describe("recallResultToDigest", () => {
  it("maps durable items to snippets carrying weightedScore (NOT rrfScore)", () => {
    const item = weighted({
      id: "rule_1",
      content: "Invoice Acme via NET-30.",
      rrfScore: 0.01,
      weightedScore: 4.5,
    });
    const digest = recallResultToDigest(result({ items: [item] }));

    const durable = digest.snippets[0] as DurableMemorySnippet;
    expect(durable.kind).toBe("durable");
    expect(durable.text).toBe("Invoice Acme via NET-30.");
    // The whole point of the fix: the snippet score is the post-fusion
    // weightedScore, not the raw RRF score.
    expect(durable.score).toBe(4.5);
    expect(durable.score).not.toBe(item.rrfScore);
  });

  it("preserves policy order of durable items", () => {
    const a = weighted({ id: "a", weightedScore: 9 });
    const b = weighted({ id: "b", weightedScore: 8 });
    const c = weighted({ id: "c", weightedScore: 7 });
    // `items` arrive already in policy order from selectWeightedCandidates.
    const digest = recallResultToDigest(result({ items: [a, b, c] }));

    expect(
      digest.snippets
        .filter((s): s is DurableMemorySnippet => s.kind === "durable")
        .map((s) => s.score),
    ).toEqual([9, 8, 7]);
  });

  it("returns surfacedMemoryIds matching the durable item ids in order", () => {
    const items = [
      weighted({ id: "pin", weightedScore: 12 }),
      weighted({ id: "rule", weightedScore: 6 }),
    ];
    const digest = recallResultToDigest(result({ items }));

    expect(digest.surfacedMemoryIds).toEqual(["pin", "rule"]);
  });

  it("maps evidence through to evidence snippets with all fields", () => {
    const ev = evidence({ id: "ev_1", text: "Acme budget lives in finance." });
    const digest = recallResultToDigest(result({ evidence: [ev] }));

    const snippet = digest.snippets[0] as EvidenceMemorySnippet;
    expect(snippet.kind).toBe("evidence");
    expect(snippet.text).toBe("Acme budget lives in finance.");
    expect(snippet.title).toBe(ev.title);
    expect(snippet.score).toBe(ev.score);
    expect(snippet.evidenceKind).toBe(ev.kind);
    expect(snippet.entityMentions).toEqual(ev.entityMentions);
    expect(snippet.paths).toEqual(ev.paths);
    expect(snippet.apps).toEqual(ev.apps);
    expect(snippet.externalIds).toEqual(ev.externalIds);
    expect(snippet.sourceRefs).toEqual(ev.sourceRefs);
    expect(snippet.createdAt).toBe(ev.createdAt);
    expect(snippet.conversationId).toBe(ev.conversationId);
    expect(snippet.taskId).toBe(null);
    // Evidence ids are NOT surfaced memory ids (those are durable rows only).
    expect(digest.surfacedMemoryIds).toEqual([]);
  });

  it("places durable snippets before evidence snippets", () => {
    const digest: RecallDigest = recallResultToDigest(
      result({
        items: [weighted({ id: "m1", weightedScore: 3 })],
        evidence: [evidence({ id: "ev_1" })],
      }),
    );

    expect(digest.snippets.map((s) => s.kind)).toEqual(["durable", "evidence"]);
  });

  it("returns an empty digest on cold start (no items, no evidence)", () => {
    const digest = recallResultToDigest(result());
    expect(digest.snippets).toEqual([]);
    expect(digest.surfacedMemoryIds).toEqual([]);
  });
});
