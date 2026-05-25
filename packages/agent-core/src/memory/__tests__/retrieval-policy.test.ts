import { describe, expect, it } from "vitest";
import { createInMemoryMemoryStore } from "../in-memory-memory-store.js";
import type {
  MemoryItem,
  MemoryItemDraft,
} from "../memory-store-port.js";
import {
  ALWAYS_LOADED_BUDGET_CHARS,
  STRUCTURED_RETRIEVAL_MAX_ITEMS,
  applyStructuredFilter,
  enforceAlwaysLoadedBudget,
  scoreMemory,
} from "../retrieval/retrieval-policy.js";
import { selectMemoriesForContext } from "../retrieval/select-memories.js";
import type { MemoryScope } from "../scope.js";

const ORG_ID = "acme";
const EMP_ID = "emp1";

const EMP_SCOPE: MemoryScope = {
  kind: "employee",
  orgId: ORG_ID,
  employeeId: EMP_ID,
};

function buildItem(overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id: "mem-x",
    orgId: ORG_ID,
    employeeId: EMP_ID,
    type: "fact",
    category: "business",
    content: "default content",
    source: null,
    confidence: 0.8,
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
    ...overrides,
  };
}

function buildDraft(
  overrides: Partial<MemoryItemDraft> = {},
): MemoryItemDraft {
  return {
    orgId: ORG_ID,
    employeeId: EMP_ID,
    type: "fact",
    category: "business",
    content: "default content",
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

describe("scoreMemory", () => {
  it("weights fact higher than procedure", () => {
    const now = 1_000;
    const fact = buildItem({ type: "fact", content: "alpha", updatedAt: now });
    const proc = buildItem({
      type: "procedure",
      content: "alpha",
      updatedAt: now,
    });
    const factScore = scoreMemory({ item: fact, query: "alpha", now });
    const procScore = scoreMemory({ item: proc, query: "alpha", now });
    expect(factScore).toBeGreaterThan(procScore);
  });

  it("rewards token hits in content/entity/source", () => {
    const now = 1_000;
    const hit = buildItem({
      content: "rate plan summary",
      entity: "Acme",
      updatedAt: now,
    });
    const miss = buildItem({
      content: "unrelated text",
      entity: null,
      updatedAt: now,
    });
    expect(
      scoreMemory({ item: hit, query: "rate acme", now }),
    ).toBeGreaterThan(scoreMemory({ item: miss, query: "rate acme", now }));
  });

  it("penalizes stale rows by age", () => {
    const now = 10 * 24 * 60 * 60 * 1000;
    const fresh = buildItem({ updatedAt: now });
    const stale = buildItem({ updatedAt: 0 });
    expect(scoreMemory({ item: fresh, query: "", now })).toBeGreaterThan(
      scoreMemory({ item: stale, query: "", now }),
    );
  });
});

describe("enforceAlwaysLoadedBudget", () => {
  it("truncates by char budget", () => {
    const items: MemoryItem[] = [
      buildItem({ id: "a", content: "x".repeat(50), type: "fact" }),
      buildItem({ id: "b", content: "x".repeat(50), type: "fact" }),
      buildItem({ id: "c", content: "x".repeat(50), type: "fact" }),
    ];
    const out = enforceAlwaysLoadedBudget(
      items,
      { maxChars: 120, maxItems: 10 },
      1_000,
    );
    expect(out).toHaveLength(2);
  });

  it("truncates by item budget", () => {
    const items: MemoryItem[] = [
      buildItem({ id: "a", content: "short", type: "fact" }),
      buildItem({ id: "b", content: "short", type: "fact" }),
      buildItem({ id: "c", content: "short", type: "fact" }),
    ];
    const out = enforceAlwaysLoadedBudget(
      items,
      { maxChars: 10_000, maxItems: 2 },
      1_000,
    );
    expect(out).toHaveLength(2);
  });

  it("returns a frozen array and does not mutate input", () => {
    const input: MemoryItem[] = [
      buildItem({ id: "a", content: "x" }),
      buildItem({ id: "b", content: "y" }),
    ];
    const snapshot = input.map((row) => row.id);
    const out = enforceAlwaysLoadedBudget(
      input,
      { maxChars: ALWAYS_LOADED_BUDGET_CHARS, maxItems: 10 },
      1_000,
    );
    expect(Object.isFrozen(out)).toBe(true);
    expect(input.map((row) => row.id)).toEqual(snapshot);
  });

  it("prefers fresher items of equal type weight using shared now", () => {
    const now = 10 * 24 * 60 * 60 * 1000;
    const fresh = buildItem({
      id: "fresh",
      type: "fact",
      content: "fresh",
      updatedAt: now,
    });
    const stale = buildItem({
      id: "stale",
      type: "fact",
      content: "stale",
      updatedAt: 0,
    });
    const out = enforceAlwaysLoadedBudget(
      [stale, fresh],
      { maxChars: 1_000, maxItems: 1 },
      now,
    );
    expect(out[0]?.id).toBe("fresh");
  });
});

describe("applyStructuredFilter", () => {
  it("filters by entity", () => {
    const items: MemoryItem[] = [
      buildItem({ id: "a", entity: "Acme" }),
      buildItem({ id: "b", entity: "Globex" }),
    ];
    const out = applyStructuredFilter(items, {
      scope: EMP_SCOPE,
      entity: "Acme",
    });
    expect(out.map((r) => r.id)).toEqual(["a"]);
  });

  it("filters by modality", () => {
    const items: MemoryItem[] = [
      buildItem({ id: "a", modality: "decision" }),
      buildItem({ id: "b", modality: "fact" }),
    ];
    const out = applyStructuredFilter(items, {
      scope: EMP_SCOPE,
      modality: "decision",
    });
    expect(out.map((r) => r.id)).toEqual(["a"]);
  });

  it("applies limit after filtering", () => {
    const items: MemoryItem[] = [
      buildItem({ id: "a", entity: "Acme", updatedAt: 3 }),
      buildItem({ id: "b", entity: "Acme", updatedAt: 2 }),
      buildItem({ id: "c", entity: "Acme", updatedAt: 1 }),
    ];
    const out = applyStructuredFilter(items, {
      scope: EMP_SCOPE,
      entity: "Acme",
      limit: 2,
    });
    expect(out).toHaveLength(2);
  });
});

describe("selectMemoriesForContext", () => {
  it("orchestrates store search + filter + budget", async () => {
    let counter = 0;
    const store = createInMemoryMemoryStore(undefined, {
      now: () => 1_000_000,
      idFactory: () => {
        counter += 1;
        return `mem-${counter}`;
      },
    });
    await store.write(
      buildDraft({
        content: "Alpha closed Acme renewal",
        entity: "Acme",
        modality: "decision",
        type: "fact",
      }),
    );
    await store.write(
      buildDraft({
        content: "Alpha lost Globex deal",
        entity: "Globex",
        modality: "decision",
        type: "fact",
      }),
    );
    await store.write(
      buildDraft({
        content: "Bravo prefers email",
        entity: "Bravo",
        modality: "preference",
        type: "preference",
      }),
    );

    const out = await selectMemoriesForContext({
      store,
      request: {
        scope: EMP_SCOPE,
        query: "alpha",
        entity: "Acme",
        modality: "decision",
      },
      budget: { maxChars: 1_000, maxItems: 5 },
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.entity).toBe("Acme");
  });

  it("respects the structured retrieval cap when pulling from the store", async () => {
    const store = createInMemoryMemoryStore();
    for (let i = 0; i < STRUCTURED_RETRIEVAL_MAX_ITEMS + 5; i += 1) {
      await store.write(buildDraft({ content: `row ${i} alpha` }));
    }
    const out = await selectMemoriesForContext({
      store,
      request: { scope: EMP_SCOPE, query: "alpha" },
      budget: { maxChars: 100_000, maxItems: 100 },
    });
    expect(out.length).toBeLessThanOrEqual(STRUCTURED_RETRIEVAL_MAX_ITEMS);
  });

  it("queries the store with request.scope", async () => {
    const searchedScopes: MemoryScope[] = [];
    const store = {
      ...createInMemoryMemoryStore(),
      search: async (scope: MemoryScope) => {
        searchedScopes.push(scope);
        return [buildItem({ id: "scoped", content: "scoped memory" })];
      },
    };

    const out = await selectMemoriesForContext({
      store,
      request: { scope: EMP_SCOPE },
      budget: { maxChars: 1_000, maxItems: 5 },
      now: 1_000,
    });

    expect(out).toHaveLength(1);
    expect(searchedScopes).toEqual([EMP_SCOPE]);
  });
});
