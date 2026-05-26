import { describe, expect, it } from "vitest";

import { createInMemoryMemoryStore } from "../../in-memory-memory-store.js";
import type { MemoryItem } from "../../memory-store-port.js";
import type { MemoryScope } from "../../scope.js";
import {
  ConsolidationInputSchema,
  type ConsolidationInput,
} from "../consolidation-input-schema.js";
import type {
  ConsolidationModelOutput,
  ConsolidationOp,
} from "../consolidation-output-schema.js";
import type {
  ModelRoutingPort,
  ModelRoutingRequest,
} from "../model-routing-port.js";
import { runMemoryConsolidation } from "../run-memory-consolidation.js";

const NOW = 1_750_000_000_000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ANCIENT_UPDATED_AT = NOW - 2 * SEVEN_DAYS_MS;

const ORG_ID = "org_test";
const EMPLOYEE_ID = "emp_test";
const CONV_ID = "conv_test";

const employeeScope: MemoryScope = {
  kind: "employee",
  orgId: ORG_ID,
  employeeId: EMPLOYEE_ID,
};

function recentItem(overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id: "mem-recent",
    orgId: ORG_ID,
    employeeId: EMPLOYEE_ID,
    type: "fact",
    category: null,
    content: "user prefers concise emails",
    source: null,
    confidence: 0.8,
    isActive: true,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    entity: null,
    modality: "fact",
    writtenBy: "agent",
    sourceConversationId: CONV_ID,
    pinnedByUser: false,
    pinnedAt: null,
    lastConfirmedAt: NOW - 60_000,
    supersededAt: null,
    supersededBy: null,
    ...overrides,
  };
}

function ancientItem(): MemoryItem {
  return recentItem({
    id: "mem-ancient",
    updatedAt: ANCIENT_UPDATED_AT,
    createdAt: ANCIENT_UPDATED_AT,
    lastConfirmedAt: ANCIENT_UPDATED_AT,
    content: "this should be excluded by lookback",
  });
}

function makeFakeModel(operations: ConsolidationOp[]): {
  port: ModelRoutingPort;
  calls: Array<ModelRoutingRequest<ConsolidationModelOutput>>;
} {
  const calls: Array<ModelRoutingRequest<ConsolidationModelOutput>> = [];
  const port: ModelRoutingPort = {
    async generateObject<TOutput>(
      request: ModelRoutingRequest<TOutput>,
    ): Promise<{ object: TOutput }> {
      calls.push(
        request as unknown as ModelRoutingRequest<ConsolidationModelOutput>,
      );
      const validated = request.schema.parse({ operations });
      return { object: validated };
    },
  };
  return { port, calls };
}

function baseInput(): ConsolidationInput {
  return ConsolidationInputSchema.parse({
    orgId: ORG_ID,
    employeeId: EMPLOYEE_ID,
    sourceConversationId: CONV_ID,
    scopes: [employeeScope],
    lookbackMs: SEVEN_DAYS_MS,
    maxItemsToConsider: 50,
    now: NOW,
  });
}

const writeDraft = {
  orgId: ORG_ID,
  employeeId: EMPLOYEE_ID,
  type: "fact" as const,
  category: null,
  content: "user signs off as 'best, sam'",
  source: null,
  isActive: true as const,
  pinnedByUser: false as const,
  pinnedAt: null,
  sourceConversationId: CONV_ID,
  writtenBy: "agent" as const,
  entity: null,
  modality: "fact" as const,
  confidence: 0.9,
};

const sensitiveDraft = {
  ...writeDraft,
  content: "key sk-1234567890abcdefghijABCDEFGHIJ leaked",
};

describe("runMemoryConsolidation", () => {
  it("considers only items inside the lookback window", async () => {
    const store = createInMemoryMemoryStore([recentItem(), ancientItem()]);
    const { port } = makeFakeModel([]);
    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });
    expect(summary.considered).toBe(1);
  });

  it("applies a write op and grows the store", async () => {
    const store = createInMemoryMemoryStore([recentItem()]);
    const { port } = makeFakeModel([{ kind: "write", draft: writeDraft }]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.operationsRequested).toBe(1);
    expect(summary.appliedOps).toHaveLength(1);
    expect(summary.appliedOps[0]?.kind).toBe("applied_write");
    expect(summary.appliedOps[0]?.itemId).toBeTruthy();

    const employeeRows = await store.listByScope(employeeScope);
    expect(employeeRows).toHaveLength(2);
  });

  it("uses the trusted input conversation id instead of model draft provenance", async () => {
    const store = createInMemoryMemoryStore([recentItem()]);
    const { port } = makeFakeModel([
      {
        kind: "write",
        draft: { ...writeDraft, sourceConversationId: "forged-conv" },
      },
    ]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("applied_write");
    const employeeRows = await store.listByScope(employeeScope);
    const written = employeeRows.find(
      (row) => row.content === writeDraft.content,
    );
    expect(written?.sourceConversationId).toBe(CONV_ID);
  });

  it("applies a supersede op via the supersede policy", async () => {
    const existing = recentItem();
    const store = createInMemoryMemoryStore([existing]);
    const { port } = makeFakeModel([
      {
        kind: "supersede",
        existingId: existing.id,
        replacementDraft: {
          ...writeDraft,
          content: "user prefers VERY concise emails",
        },
      },
    ]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("applied_supersede");
    expect(summary.appliedOps[0]?.itemId).toBeTruthy();

    const previous = await store.getById(existing.id);
    expect(previous?.supersededAt).not.toBeNull();
    expect(previous?.isActive).toBe(false);
  });

  it("records confirm ops as confirm_skipped_unsupported", async () => {
    const existing = recentItem();
    const store = createInMemoryMemoryStore([existing]);
    const { port } = makeFakeModel([
      { kind: "confirm", existingId: existing.id },
    ]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("confirm_skipped_unsupported");
    expect(summary.appliedOps[0]?.itemId).toBe(existing.id);
  });

  it("rejects confirm ops for ids outside the candidate set", async () => {
    const existing = recentItem();
    const store = createInMemoryMemoryStore([existing, ancientItem()]);
    const { port } = makeFakeModel([
      { kind: "confirm", existingId: "mem-ancient" },
    ]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("skipped_policy_error");
    expect(summary.appliedOps[0]?.error).toBe("target_not_considered");
  });

  it("records noop ops in the summary", async () => {
    const store = createInMemoryMemoryStore([recentItem()]);
    const { port } = makeFakeModel([{ kind: "noop", reason: "no signal" }]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("noop");
  });

  it("skips writes that trip the sensitive-data guard", async () => {
    const store = createInMemoryMemoryStore([recentItem()]);
    const { port } = makeFakeModel([{ kind: "write", draft: sensitiveDraft }]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("skipped_policy_error");
    expect(summary.appliedOps[0]?.error).toBe("sensitive_data_blocked");
  });

  it("marks supersede noop_no_shape_change as noop in the summary", async () => {
    const existing = recentItem();
    const store = createInMemoryMemoryStore([existing]);
    const { port } = makeFakeModel([
      {
        kind: "supersede",
        existingId: existing.id,
        replacementDraft: {
          ...writeDraft,
          type: existing.type,
          modality: existing.modality,
          content: existing.content,
        },
      },
    ]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("noop");
    expect(summary.appliedOps[0]?.error).toBe("noop_no_shape_change");
  });

  it("rejects write ops with a foreign orgId or employeeId", async () => {
    const store = createInMemoryMemoryStore([recentItem()]);
    const { port } = makeFakeModel([
      { kind: "write", draft: { ...writeDraft, orgId: "evil-org" } },
      { kind: "write", draft: { ...writeDraft, employeeId: "evil-emp" } },
    ]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps).toHaveLength(2);
    expect(summary.appliedOps[0]?.kind).toBe("skipped_policy_error");
    expect(summary.appliedOps[0]?.error).toBe("cross_scope_rejected");
    expect(summary.appliedOps[1]?.kind).toBe("skipped_policy_error");
    expect(summary.appliedOps[1]?.error).toBe("cross_scope_rejected");
  });

  it("rejects supersede ops whose replacementDraft scope does not match the caller", async () => {
    const existing = recentItem();
    const store = createInMemoryMemoryStore([existing]);
    const { port } = makeFakeModel([
      {
        kind: "supersede",
        existingId: existing.id,
        replacementDraft: { ...writeDraft, orgId: "evil-org" },
      },
    ]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("skipped_policy_error");
    expect(summary.appliedOps[0]?.error).toBe("cross_scope_rejected");
  });

  it("rejects supersede ops for ids outside the candidate set", async () => {
    const existing = recentItem();
    const ancient = ancientItem();
    const store = createInMemoryMemoryStore([existing, ancient]);
    const { port } = makeFakeModel([
      {
        kind: "supersede",
        existingId: ancient.id,
        replacementDraft: {
          ...writeDraft,
          content: "off-window row should not be changed",
        },
      },
    ]);

    const summary = await runMemoryConsolidation(baseInput(), {
      model: port,
      store,
    });

    expect(summary.appliedOps[0]?.kind).toBe("skipped_policy_error");
    expect(summary.appliedOps[0]?.error).toBe("target_not_considered");
    const unchanged = await store.getById(ancient.id);
    expect(unchanged?.supersededAt).toBeNull();
  });

  it("rejects empty scopes via Zod input validation", async () => {
    const { port } = makeFakeModel([]);
    const store = createInMemoryMemoryStore([]);
    await expect(
      runMemoryConsolidation(
        {
          ...baseInput(),
          scopes: [] as unknown as ConsolidationInput["scopes"],
        },
        { model: port, store },
      ),
    ).rejects.toThrow();
  });

  it("rejects scopes from a foreign org before reading memory", async () => {
    const { port, calls } = makeFakeModel([]);
    const store = createInMemoryMemoryStore([recentItem()]);
    await expect(
      runMemoryConsolidation(
        {
          ...baseInput(),
          scopes: [{ ...employeeScope, orgId: "foreign-org" }],
        },
        { model: port, store },
      ),
    ).rejects.toThrow(/scope orgId/u);
    expect(calls).toHaveLength(0);
  });

  it("rejects scope kinds the Phase 07 store cannot isolate precisely", async () => {
    const { port, calls } = makeFakeModel([]);
    const store = createInMemoryMemoryStore([recentItem()]);
    await expect(
      runMemoryConsolidation(
        {
          ...baseInput(),
          scopes: [
            {
              kind: "conversation",
              orgId: ORG_ID,
              conversationId: CONV_ID,
            },
          ],
        },
        { model: port, store },
      ),
    ).rejects.toThrow(/employee-isolated/u);
    expect(calls).toHaveLength(0);
  });
});
