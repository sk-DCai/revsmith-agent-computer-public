import { describe, expect, it } from "vitest";
import { createInMemoryMemoryStore } from "../../in-memory-memory-store.js";
import type { MemoryItemDraft } from "../../memory-store-port.js";
import { applyWrite, evaluateWrite } from "../write-policy.js";

const ORG_ID = "acme";
const EMP_ID = "emp1";
const CONV_ID = "conv-1";
const NOW = 1_700_000_000_000;

function userDraft(overrides: Partial<MemoryItemDraft> = {}): MemoryItemDraft {
  return {
    orgId: ORG_ID,
    employeeId: EMP_ID,
    type: "fact",
    category: "business",
    content: "Alice runs sales ops.",
    source: null,
    confidence: 0.9,
    isActive: true,
    entity: null,
    modality: "fact",
    writtenBy: "user",
    sourceConversationId: null,
    pinnedByUser: false,
    pinnedAt: null,
    ...overrides,
  };
}

function agentDraft(
  overrides: Partial<MemoryItemDraft> = {},
): MemoryItemDraft {
  return userDraft({
    writtenBy: "agent",
    sourceConversationId: CONV_ID,
    ...overrides,
  });
}

describe("evaluateWrite — happy paths", () => {
  it("accepts a user write with null sourceConversationId", () => {
    const result = evaluateWrite({
      draft: userDraft(),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("write");
      expect(result.value.draft.writtenBy).toBe("user");
    }
  });

  it("accepts an agent write with a sourceConversationId", () => {
    const result = evaluateWrite({
      draft: agentDraft(),
      callerKind: "agent",
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.draft.sourceConversationId).toBe(CONV_ID);
    }
  });

  it("trims whitespace from content on success", () => {
    const result = evaluateWrite({
      draft: userDraft({ content: "   padded fact   " }),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.draft.content).toBe("padded fact");
    }
  });
});

describe("evaluateWrite — provenance_invalid", () => {
  it("rejects when writtenBy does not match callerKind", () => {
    const result = evaluateWrite({
      draft: agentDraft(),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
    }
  });

  it("rejects an agent write with null sourceConversationId", () => {
    const result = evaluateWrite({
      draft: agentDraft({ sourceConversationId: null }),
      callerKind: "agent",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
    }
  });

  it("rejects an agent write with empty sourceConversationId", () => {
    const result = evaluateWrite({
      draft: agentDraft({ sourceConversationId: "" }),
      callerKind: "agent",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
    }
  });

  it("rejects whitespace-only content", () => {
    const result = evaluateWrite({
      draft: userDraft({ content: "   \n\t  " }),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
    }
  });

  it("rejects confidence below 0", () => {
    const result = evaluateWrite({
      draft: userDraft({ confidence: -0.01 }),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
    }
  });

  it("rejects confidence above 1", () => {
    const result = evaluateWrite({
      draft: userDraft({ confidence: 1.5 }),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
    }
  });

  it("rejects NaN confidence", () => {
    const result = evaluateWrite({
      draft: userDraft({ confidence: Number.NaN }),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
    }
  });
});

describe("evaluateWrite — agent pin guard", () => {
  it("rejects an agent caller that tries to write a pre-pinned row", () => {
    const result = evaluateWrite({
      draft: agentDraft({ pinnedByUser: true }),
      callerKind: "agent",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
      if (result.error.code === "provenance_invalid") {
        expect(result.error.detail).toMatch(/may not pin/iu);
      }
    }
  });

  it("allows a user caller to write a pre-pinned row", () => {
    const result = evaluateWrite({
      draft: userDraft({ pinnedByUser: true }),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(true);
  });
});

describe("evaluateWrite — sensitive_data_blocked", () => {
  it("blocks a write whose content contains a JWT", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" +
      ".eyJzdWIiOiIxMjM0NTY3ODkwIn0" +
      ".SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const result = evaluateWrite({
      draft: userDraft({ content: `token=${jwt}` }),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("sensitive_data_blocked");
      if (result.error.code === "sensitive_data_blocked") {
        expect(result.error.matched).toContain("jwt");
      }
    }
  });

  it("blocks a write with an OpenAI-shaped key", () => {
    const result = evaluateWrite({
      draft: userDraft({ content: "key: sk-abc123DEF456ghi789JKL012" }),
      callerKind: "user",
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("sensitive_data_blocked");
    }
  });

  it("blocks modern GitHub token formats before durable writes", () => {
    const tokens = [
      "github_pat_abcdefghijklmnopqrst_ABCDEFGHIJKLMNOPQRST",
      "gho_abcdefghijklmnopqrst",
      "ghu_abcdefghijklmnopqrst",
      "ghs_abcdefghijklmnopqrst",
      "ghr_abcdefghijklmnopqrst",
    ];

    for (const token of tokens) {
      const result = evaluateWrite({
        draft: userDraft({ content: `GitHub token: ${token}` }),
        callerKind: "user",
        now: NOW,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("sensitive_data_blocked");
        if (result.error.code === "sensitive_data_blocked") {
          expect(result.error.matched).toContain("github_pat");
        }
      }
    }
  });
});

describe("applyWrite", () => {
  it("persists the trimmed draft on success", async () => {
    const store = createInMemoryMemoryStore();
    const result = await applyWrite(
      {
        draft: userDraft({ content: "  trimmed me  " }),
        callerKind: "user",
        now: NOW,
      },
      store,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.content).toBe("trimmed me");
      const fetched = await store.getById(result.value.id);
      expect(fetched?.content).toBe("trimmed me");
    }
  });

  it("does not call store.write when policy rejects", async () => {
    let writes = 0;
    const baseStore = createInMemoryMemoryStore();
    const store = {
      ...baseStore,
      write: async (draft: MemoryItemDraft) => {
        writes += 1;
        return baseStore.write(draft);
      },
    };
    const result = await applyWrite(
      {
        draft: userDraft({ content: "   " }),
        callerKind: "user",
        now: NOW,
      },
      store,
    );
    expect(result.ok).toBe(false);
    expect(writes).toBe(0);
  });
});
