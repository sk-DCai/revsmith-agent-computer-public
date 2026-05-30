import { describe, expect, it } from "vitest";
import { runRecall } from "../run-recall.js";
import type {
  RecallPort,
  RecallRequest,
  RecallResult,
  RecalledCandidate,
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

describe("runRecall — composition", () => {
  it("calls the port with the recall deadline and applies weighting + budget", async () => {
    const port = fakePort({
      candidates: [
        candidate({ id: "rule", type: "rule", rrfScore: 1 }),
        candidate({ id: "ctx", type: "context", rrfScore: 1 }),
      ],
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
    const port = fakePort({ candidates: [], vectorIncluded: false });
    const result = await runRecall({ port, employeeId: "emp_1", query: "anything" });
    expect(result.items).toEqual([]);
  });

  it("propagates vectorIncluded when the vector stream folded in", async () => {
    const port = fakePort({
      candidates: [candidate({ id: "m1" })],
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
      vectorIncluded: false,
    });
    const result = await runRecall({ port, employeeId: "emp_1", query: "q" });
    expect(result.items[0]?.id).toBe("pin");
  });
});
