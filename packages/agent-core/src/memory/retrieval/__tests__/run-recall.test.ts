import { describe, expect, it } from "vitest";
import { runRecall } from "../run-recall.js";
import type {
  RecallPort,
  RecallRequest,
  RecallResult,
  RecalledCandidate,
  RecalledEvidence,
} from "../recall-port.js";

function fakePort(result: RecallResult): RecallPort & { lastRequest?: RecallRequest } {
  const port: RecallPort & { lastRequest?: RecallRequest } = {
    async recall(request: RecallRequest): Promise<RecallResult> {
      port.lastRequest = request;
      return result;
    },
  };
  return port;
}

function candidate(overrides: Partial<RecalledCandidate>): RecalledCandidate {
  return {
    id: overrides.id ?? "m1",
    content: overrides.content ?? "content",
    type: overrides.type ?? "fact",
    pinnedByUser: overrides.pinnedByUser ?? false,
    rrfScore: overrides.rrfScore ?? 1,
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
    entityMentions: overrides.entityMentions ?? [],
    paths: overrides.paths ?? [],
    apps: overrides.apps ?? [],
    externalIds: overrides.externalIds ?? [],
    sourceRefs: overrides.sourceRefs ?? [{ kind: "message", id: "msg_1" }],
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    expiresAt: overrides.expiresAt ?? 1_700_086_400_000,
    score: overrides.score ?? 1,
    conversationId: overrides.conversationId ?? "conv_1",
    taskId: overrides.taskId ?? null,
    workspaceId: overrides.workspaceId ?? null,
    channel: overrides.channel ?? null,
  };
}

describe("runRecall — composition", () => {
  it("calls the port with the recall deadline and applies weighting + budget", async () => {
    const port = fakePort({
      candidates: [
        candidate({ id: "rule", type: "rule", rrfScore: 1 }),
        candidate({ id: "ctx", type: "context", rrfScore: 1 }),
      ],
      evidence: [],
      vectorIncluded: false,
    });
    const result = await runRecall({
      port,
      employeeId: "emp_1",
      query: "how do we invoice Acme",
      now: 1_700_000_000_000,
    });
    // Deadline forwarded to the data plane.
    expect(port.lastRequest?.deadlineMs).toBeGreaterThan(0);
    // rule (type weight 3) outranks context (2).
    expect(result.items[0]?.id).toBe("rule");
    expect(result.vectorIncluded).toBe(false);
  });

  it("returns [] on cold start (no candidates)", async () => {
    const port = fakePort({ candidates: [], evidence: [], vectorIncluded: false });
    const result = await runRecall({ port, employeeId: "emp_1", query: "anything" });
    expect(result.items).toEqual([]);
    expect(result.evidence).toEqual([]);
  });

  it("propagates vectorIncluded when the vector stream folded in", async () => {
    const port = fakePort({
      candidates: [candidate({ id: "m1" })],
      evidence: [],
      vectorIncluded: true,
    });
    const result = await runRecall({ port, employeeId: "emp_1", query: "q" });
    expect(result.vectorIncluded).toBe(true);
  });

  it("guarantees pinned inclusion through the full pipeline", async () => {
    const port = fakePort({
      candidates: [
        candidate({ id: "strong", type: "rule", rrfScore: 99 }),
        candidate({ id: "pin", type: "procedure", rrfScore: 0.001, pinnedByUser: true }),
      ],
      evidence: [],
      vectorIncluded: false,
    });
    const result = await runRecall({ port, employeeId: "emp_1", query: "q" });
    expect(result.items[0]?.id).toBe("pin");
  });

  it("carries evidence alongside weighted durable memories", async () => {
    const recent = evidence({
      id: "ev_1",
      text: "Earlier today, user said Acme's budget lives in finance/acme/q3.xlsx.",
    });
    const port = fakePort({
      candidates: [candidate({ id: "m1" })],
      evidence: [recent],
      vectorIncluded: false,
    });

    const result = await runRecall({ port, employeeId: "emp_1", query: "q" });

    expect(result.items).toHaveLength(1);
    expect(result.evidence).toEqual([recent]);
  });
});
