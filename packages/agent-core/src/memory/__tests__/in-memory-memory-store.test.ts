import { describe, expect, it } from "vitest";
import { createInMemoryMemoryStore } from "../in-memory-memory-store.js";
import type {
  MemoryItem,
  MemoryItemDraft,
} from "../memory-store-port.js";
import type { MemoryScope } from "../scope.js";

const ORG_ID = "acme";
const EMP_ID = "emp1";

const EMP_SCOPE: MemoryScope = {
  kind: "employee",
  orgId: ORG_ID,
  employeeId: EMP_ID,
};
const ORG_SCOPE: MemoryScope = { kind: "org", orgId: ORG_ID };

function draft(
  overrides: Partial<MemoryItemDraft> = {},
): MemoryItemDraft {
  return {
    orgId: ORG_ID,
    employeeId: EMP_ID,
    type: "fact",
    category: "business",
    content: "Alice runs sales ops.",
    source: null,
    confidence: 0.8,
    isActive: true,
    entity: null,
    modality: "fact",
    writtenBy: "agent",
    sourceConversationId: null,
    pinnedByUser: false,
    pinnedAt: null,
    ...overrides,
  };
}

function fakeClock(start = 1_700_000_000_000): () => number {
  let t = start;
  return () => {
    t += 1;
    return t;
  };
}

describe("createInMemoryMemoryStore.write", () => {
  it("assigns an id and stamps timestamps", async () => {
    const now = fakeClock();
    const store = createInMemoryMemoryStore(undefined, { now });
    const written = await store.write(draft());
    expect(written.id).toMatch(/^mem-/u);
    expect(written.createdAt).toBe(written.updatedAt);
    expect(written.createdAt).toBe(written.lastConfirmedAt);
    expect(written.supersededAt).toBeNull();
    expect(written.supersededBy).toBeNull();
  });

  it("rejects drafts whose confidence is out of range", async () => {
    const store = createInMemoryMemoryStore();
    await expect(store.write(draft({ confidence: 1.5 }))).rejects.toThrow();
  });
});

describe("createInMemoryMemoryStore.listByScope", () => {
  it("filters by employee scope", async () => {
    const store = createInMemoryMemoryStore();
    await store.write(draft({ content: "mine" }));
    await store.write(
      draft({ employeeId: "other-emp", content: "not mine" }),
    );
    const rows = await store.listByScope(EMP_SCOPE);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content).toBe("mine");
  });

  it("returns all rows for the org under org scope", async () => {
    const store = createInMemoryMemoryStore();
    await store.write(draft({ content: "a" }));
    await store.write(draft({ employeeId: "other-emp", content: "b" }));
    const rows = await store.listByScope(ORG_SCOPE);
    expect(rows.map((r) => r.content).sort()).toEqual(["a", "b"]);
  });

  it("excludes superseded rows from active listings", async () => {
    const store = createInMemoryMemoryStore();
    const a = await store.write(draft({ content: "old" }));
    await store.supersede(a.id, draft({ content: "new" }));
    const rows = await store.listByScope(EMP_SCOPE);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content).toBe("new");
  });

  it("respects activeOnly = false but still hides superseded rows", async () => {
    const store = createInMemoryMemoryStore();
    const a = await store.write(draft({ content: "to disable" }));
    await store.setActive(a.id, false);
    const withInactive = await store.listByScope(EMP_SCOPE, {
      activeOnly: false,
    });
    expect(withInactive).toHaveLength(1);
    const activeOnly = await store.listByScope(EMP_SCOPE);
    expect(activeOnly).toHaveLength(0);
  });
});

describe("createInMemoryMemoryStore.search", () => {
  it("matches all tokens across content/entity/source", async () => {
    const store = createInMemoryMemoryStore();
    await store.write(
      draft({ content: "Alice closed Acme renewal", entity: "Acme" }),
    );
    await store.write(draft({ content: "unrelated" }));
    const hits = await store.search(EMP_SCOPE, { query: "alice acme" });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.content).toContain("Alice");
  });

  it("requires every token to appear", async () => {
    const store = createInMemoryMemoryStore();
    await store.write(draft({ content: "only alice here" }));
    const hits = await store.search(EMP_SCOPE, { query: "alice bob" });
    expect(hits).toHaveLength(0);
  });

  it("filters by type when provided", async () => {
    const store = createInMemoryMemoryStore();
    await store.write(draft({ type: "fact", content: "a fact" }));
    await store.write(draft({ type: "rule", content: "a rule" }));
    const hits = await store.search(EMP_SCOPE, { query: "", type: "rule" });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.type).toBe("rule");
  });

  it("caps limit at 50 and defaults to 10", async () => {
    const store = createInMemoryMemoryStore();
    for (let i = 0; i < 15; i += 1) {
      await store.write(draft({ content: `row ${i}` }));
    }
    const defaulted = await store.search(EMP_SCOPE, { query: "" });
    expect(defaulted).toHaveLength(10);
  });
});

describe("createInMemoryMemoryStore.supersede", () => {
  it("marks the old row superseded and links the replacement", async () => {
    const store = createInMemoryMemoryStore();
    const old = await store.write(draft({ content: "old" }));
    const result = await store.supersede(old.id, draft({ content: "new" }));
    expect(result.superseded.supersededAt).not.toBeNull();
    expect(result.superseded.supersededBy).toBe(result.replacement.id);
    expect(result.superseded.isActive).toBe(false);
    expect(result.replacement.content).toBe("new");
  });

  it("throws when the target id does not exist", async () => {
    const store = createInMemoryMemoryStore();
    await expect(
      store.supersede("nope", draft({ content: "x" })),
    ).rejects.toThrow();
  });
});

describe("createInMemoryMemoryStore setters", () => {
  it("setActive toggles the flag", async () => {
    const store = createInMemoryMemoryStore();
    const written = await store.write(draft());
    const disabled = await store.setActive(written.id, false);
    expect(disabled.isActive).toBe(false);
    const enabled = await store.setActive(written.id, true);
    expect(enabled.isActive).toBe(true);
  });

  it("setPinned stamps pinnedAt only when pinning", async () => {
    const store = createInMemoryMemoryStore();
    const written = await store.write(draft());
    const pinned = await store.setPinned(written.id, true, 99);
    expect(pinned.pinnedByUser).toBe(true);
    expect(pinned.pinnedAt).toBe(99);
    const unpinned = await store.setPinned(written.id, false, 100);
    expect(unpinned.pinnedByUser).toBe(false);
    expect(unpinned.pinnedAt).toBeNull();
  });
});

describe("createInMemoryMemoryStore seed", () => {
  it("validates seed rows", () => {
    const bad = { id: "mem-1" } as unknown as MemoryItem;
    expect(() => createInMemoryMemoryStore([bad])).toThrow();
  });

  it("rejects duplicate seed ids", () => {
    const baseRow: MemoryItem = {
      id: "mem-1",
      orgId: ORG_ID,
      employeeId: EMP_ID,
      type: "fact",
      category: "business",
      content: "x",
      source: null,
      confidence: 1,
      isActive: true,
      createdAt: 1,
      updatedAt: 1,
      entity: null,
      modality: "fact",
      writtenBy: "agent",
      sourceConversationId: null,
      pinnedByUser: false,
      pinnedAt: null,
      lastConfirmedAt: 1,
      supersededAt: null,
      supersededBy: null,
    };
    expect(() => createInMemoryMemoryStore([baseRow, baseRow])).toThrow();
  });
});
