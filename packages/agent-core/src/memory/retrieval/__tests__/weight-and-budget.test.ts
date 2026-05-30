import { describe, expect, it } from "vitest";
import {
  CHANNEL_MATCH_WEIGHT,
  LAST_CONFIRMED_WEIGHT,
  SUPERSESSION_TERMINAL_WEIGHT,
  WORKSPACE_MATCH_WEIGHT,
  selectWeightedCandidates,
  weightCandidate,
  type FusedCandidate,
  type RecallContext,
} from "../weight-and-budget.js";
import { MEMORY_TYPE_WEIGHT } from "../retrieval-policy.js";

const NOW = 1_700_000_000_000;

function candidate(overrides: Partial<FusedCandidate> = {}): FusedCandidate {
  return {
    id: overrides.id ?? `m_${Math.random().toString(36).slice(2, 8)}`,
    content: overrides.content ?? "some memory content",
    type: overrides.type ?? "context",
    pinnedByUser: overrides.pinnedByUser ?? false,
    rrfScore: overrides.rrfScore ?? 1,
    workspaceId: overrides.workspaceId,
    channel: overrides.channel,
    appFacets: overrides.appFacets,
    sourceConversationId: overrides.sourceConversationId,
    // Default supersededAt = null so the terminal boost applies unless a test
    // explicitly marks a row superseded.
    supersededAt: overrides.supersededAt ?? null,
    lastConfirmedAt: overrides.lastConfirmedAt,
    lastAccessedAt: overrides.lastAccessedAt,
  };
}

const EMPTY_CONTEXT: RecallContext = { now: NOW };

describe("weightCandidate — locked weight table", () => {
  it("multiplies by MEMORY_TYPE_WEIGHT[type]", () => {
    const base = candidate({ rrfScore: 1, type: "context", supersededAt: null });
    // context = 2, terminal (not superseded) = ×1.5.
    const expected =
      1 * (MEMORY_TYPE_WEIGHT.context ?? 1) * SUPERSESSION_TERMINAL_WEIGHT;
    expect(weightCandidate(base, EMPTY_CONTEXT)).toBeCloseTo(expected);

    const rule = candidate({ rrfScore: 1, type: "rule", supersededAt: null });
    // rule = 3 → outranks context.
    expect(weightCandidate(rule, EMPTY_CONTEXT)).toBeGreaterThan(
      weightCandidate(base, EMPTY_CONTEXT),
    );
  });

  it("applies workspace and channel match boosts", () => {
    const ctx: RecallContext = { workspaceId: "ws_q3", channel: "slack", now: NOW };
    const matched = candidate({
      rrfScore: 1,
      type: "fact",
      workspaceId: "ws_q3",
      channel: "slack",
    });
    const unmatched = candidate({
      rrfScore: 1,
      type: "fact",
      workspaceId: "ws_other",
      channel: "gmail",
    });
    const ratio =
      weightCandidate(matched, ctx) / weightCandidate(unmatched, ctx);
    expect(ratio).toBeCloseTo(WORKSPACE_MATCH_WEIGHT * CHANNEL_MATCH_WEIGHT);
  });

  it("applies the supersession-terminal boost only to non-superseded rows", () => {
    const terminal = candidate({ rrfScore: 1, type: "fact", supersededAt: null });
    const superseded = candidate({
      rrfScore: 1,
      type: "fact",
      supersededAt: NOW - 1000,
    });
    const ratio =
      weightCandidate(terminal, EMPTY_CONTEXT) /
      weightCandidate(superseded, EMPTY_CONTEXT);
    expect(ratio).toBeCloseTo(SUPERSESSION_TERMINAL_WEIGHT);
  });

  it("applies the last-confirmed boost within 30 days, not beyond", () => {
    const fresh = candidate({
      rrfScore: 1,
      type: "fact",
      lastConfirmedAt: NOW - 10 * 24 * 60 * 60 * 1000,
    });
    const stale = candidate({
      rrfScore: 1,
      type: "fact",
      lastConfirmedAt: NOW - 60 * 24 * 60 * 60 * 1000,
    });
    expect(
      weightCandidate(fresh, EMPTY_CONTEXT) /
        weightCandidate(stale, EMPTY_CONTEXT),
    ).toBeCloseTo(LAST_CONFIRMED_WEIGHT);
  });

  it("no-ops the recency-of-access boost when lastAccessedAt is absent (P7 hook)", () => {
    const withAccess = candidate({
      rrfScore: 1,
      type: "fact",
      lastAccessedAt: NOW - 1000,
    });
    const withoutAccess = candidate({ rrfScore: 1, type: "fact" });
    // The hook fires when present, no-ops when absent — present should be higher.
    expect(weightCandidate(withAccess, EMPTY_CONTEXT)).toBeGreaterThan(
      weightCandidate(withoutAccess, EMPTY_CONTEXT),
    );
  });
});

describe("selectWeightedCandidates — pin floor", () => {
  it("always includes pinned rows, placed first, even with a low rrfScore", () => {
    const pinned = candidate({
      id: "pinned",
      rrfScore: 0.0001,
      type: "procedure",
      pinnedByUser: true,
    });
    const strong = candidate({ id: "strong", rrfScore: 10, type: "rule" });
    const selected = selectWeightedCandidates(
      [strong, pinned],
      EMPTY_CONTEXT,
    );
    expect(selected[0]?.id).toBe("pinned");
    expect(selected.map((c) => c.id)).toContain("strong");
  });

  it("includes a pinned row even when the item budget is exhausted by it", () => {
    const pinned = candidate({ id: "pinned", pinnedByUser: true });
    const others = Array.from({ length: 20 }, (_, i) =>
      candidate({ id: `o${i}`, rrfScore: 5 }),
    );
    const selected = selectWeightedCandidates([...others, pinned], EMPTY_CONTEXT, {
      maxItems: 3,
    });
    expect(selected.map((c) => c.id)).toContain("pinned");
    expect(selected.length).toBeLessThanOrEqual(3);
  });
});

describe("selectWeightedCandidates — diversify + budget caps", () => {
  it("caps at most 3 per source conversation (non-pinned)", () => {
    const items = Array.from({ length: 6 }, (_, i) =>
      candidate({ id: `c${i}`, rrfScore: 6 - i, sourceConversationId: "conv_1" }),
    );
    const selected = selectWeightedCandidates(items, EMPTY_CONTEXT, {
      maxItems: 12,
    });
    const fromConv = selected.filter((c) => c.sourceConversationId === "conv_1");
    expect(fromConv.length).toBe(3);
  });

  it("enforces the item budget (STRUCTURED_RETRIEVAL_MAX_ITEMS-equivalent)", () => {
    const items = Array.from({ length: 30 }, (_, i) =>
      candidate({ id: `i${i}`, rrfScore: 30 - i, sourceConversationId: `conv_${i}` }),
    );
    const selected = selectWeightedCandidates(items, EMPTY_CONTEXT, {
      maxItems: 12,
    });
    expect(selected.length).toBe(12);
  });

  it("enforces the char budget", () => {
    const items = [
      candidate({ id: "a", content: "x".repeat(3000), rrfScore: 3 }),
      candidate({ id: "b", content: "y".repeat(3000), rrfScore: 2 }),
      candidate({ id: "c", content: "z".repeat(3000), rrfScore: 1 }),
    ];
    const selected = selectWeightedCandidates(items, EMPTY_CONTEXT, {
      maxChars: 4096,
      maxItems: 12,
    });
    const totalChars = selected.reduce((acc, c) => acc + c.content.length, 0);
    expect(totalChars).toBeLessThanOrEqual(4096);
    // First (highest-scored) admitted; budget stops the rest.
    expect(selected[0]?.id).toBe("a");
    expect(selected.length).toBe(1);
  });

  it("admits at least one item even if it alone exceeds the char budget", () => {
    const huge = candidate({ id: "huge", content: "x".repeat(9000), rrfScore: 1 });
    const selected = selectWeightedCandidates([huge], EMPTY_CONTEXT, {
      maxChars: 4096,
    });
    expect(selected.map((c) => c.id)).toEqual(["huge"]);
  });
});

describe("selectWeightedCandidates — cold start", () => {
  it("returns [] for no candidates", () => {
    expect(selectWeightedCandidates([], EMPTY_CONTEXT)).toEqual([]);
  });
});
