import { describe, expect, it } from "vitest";
import { createInMemoryMemoryStore } from "../../in-memory-memory-store.js";
import type { MemoryItemDraft } from "../../memory-store-port.js";
import { applySupersede, evaluateSupersede } from "../supersede-policy.js";
import { applyWrite } from "../write-policy.js";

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
    content: "Original content.",
    source: null,
    confidence: 0.8,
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

describe("evaluateSupersede / applySupersede — happy path", () => {
  it("supersedes when content shape changes", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");

    const result = await applySupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: agentDraft({ content: "Updated content." }),
        callerKind: "agent",
        now: NOW + 1,
      },
      store,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.superseded.id).toBe(seeded.value.id);
      expect(result.value.superseded.isActive).toBe(false);
      expect(result.value.superseded.supersededAt).not.toBeNull();
      expect(result.value.replacement.content).toBe("Updated content.");
      expect(result.value.replacement.id).not.toBe(seeded.value.id);
    }
  });

  it("supersedes when modality changes", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");

    const decision = await evaluateSupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: userDraft({ modality: "opinion" }),
        callerKind: "user",
        now: NOW + 1,
      },
      store,
    );
    expect(decision.ok).toBe(true);
    if (decision.ok) {
      expect(decision.value.kind).toBe("supersede");
    }
  });
});

describe("evaluateSupersede — not_found", () => {
  it("returns not_found when the id is missing", async () => {
    const store = createInMemoryMemoryStore();
    const result = await evaluateSupersede(
      {
        existingId: "does-not-exist",
        replacementDraft: userDraft({ content: "new" }),
        callerKind: "user",
        now: NOW,
      },
      store,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("not_found");
    }
  });
});

describe("evaluateSupersede — pin_protected", () => {
  it("rejects when existing is pinned and caller is agent", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");
    await store.setPinned(seeded.value.id, true, NOW + 1);

    const result = await evaluateSupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: agentDraft({ content: "Agent override attempt." }),
        callerKind: "agent",
        now: NOW + 2,
      },
      store,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("pin_protected");
      if (result.error.code === "pin_protected") {
        expect(result.error.existingId).toBe(seeded.value.id);
      }
    }
  });

  it("allows a user caller to supersede a pinned row", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");
    await store.setPinned(seeded.value.id, true, NOW + 1);

    const result = await applySupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: userDraft({ content: "User override." }),
        callerKind: "user",
        now: NOW + 2,
      },
      store,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.replacement.content).toBe("User override.");
    }
  });
});

describe("evaluateSupersede — noop_no_shape_change", () => {
  it("returns noop when content/type/modality match", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");

    const decision = await evaluateSupersede(
      {
        existingId: seeded.value.id,
        // Identical shape, only confidence drifts.
        replacementDraft: userDraft({ confidence: 0.5 }),
        callerKind: "user",
        now: NOW + 1,
      },
      store,
    );
    expect(decision.ok).toBe(true);
    if (decision.ok) {
      expect(decision.value.kind).toBe("noop");
    }

    const applied = await applySupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: userDraft({ confidence: 0.5 }),
        callerKind: "user",
        now: NOW + 1,
      },
      store,
    );
    expect(applied.ok).toBe(false);
    if (!applied.ok) {
      expect(applied.error.code).toBe("noop_no_shape_change");
    }
  });
});

describe("evaluateSupersede — cross_scope_rejected", () => {
  it("rejects when existing row is in a different org", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");

    const result = await evaluateSupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: userDraft({
          orgId: "other-org",
          content: "Tenant-A row mutated by tenant-B caller.",
        }),
        callerKind: "user",
        now: NOW + 1,
      },
      store,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("cross_scope_rejected");
    }
  });

  it("rejects when existing row is for a different employee", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");

    const result = await evaluateSupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: userDraft({
          employeeId: "other-emp",
          content: "Wrong employee.",
        }),
        callerKind: "user",
        now: NOW + 1,
      },
      store,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("cross_scope_rejected");
    }
  });
});

describe("evaluateSupersede — replacement runs through write-policy", () => {
  it("blocks supersession when replacement content is sensitive", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");

    const result = await evaluateSupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: userDraft({
          content: "rotate sk-abc123DEF456ghi789JKL012 please",
        }),
        callerKind: "user",
        now: NOW + 1,
      },
      store,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("sensitive_data_blocked");
    }
  });

  it("blocks supersession when agent caller omits sourceConversationId", async () => {
    const store = createInMemoryMemoryStore();
    const seeded = await applyWrite(
      { draft: userDraft(), callerKind: "user", now: NOW },
      store,
    );
    if (!seeded.ok) throw new Error("seed failed");

    const result = await evaluateSupersede(
      {
        existingId: seeded.value.id,
        replacementDraft: agentDraft({
          sourceConversationId: null,
          content: "Updated.",
        }),
        callerKind: "agent",
        now: NOW + 1,
      },
      store,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("provenance_invalid");
    }
  });
});
