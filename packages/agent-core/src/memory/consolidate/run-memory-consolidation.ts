// Memory consolidation entrypoint. Pure function: takes a ModelRoutingPort
// (Phase 08 owns the AI SDK implementation) and a MemoryStorePort
// (Phase 03 owns the Convex implementation) by injection. Builds a bounded
// candidate window, asks the model to propose write/supersede/confirm/noop
// operations, then applies them through the Chunk 5 write and supersede
// policies so provenance, pin guard, and sensitive-data checks run uniformly.
//
// `confirm` operations are recorded but not persisted in Phase 07; the store
// port has no `confirm` method yet. Phase 03 may add it. See the
// `confirm_skipped_unsupported` apply result.

import type {
  MemoryItem,
  MemoryItemDraft,
  MemoryStorePort,
} from "../memory-store-port.js";
import type { MemoryScope } from "../scope.js";
import { applySupersede } from "../write/supersede-policy.js";
import { applyWrite } from "../write/write-policy.js";
import {
  ConsolidationInputSchema,
  type ConsolidationInput,
} from "./consolidation-input-schema.js";
import {
  ConsolidationModelOutputSchema,
  type ConsolidationOp,
} from "./consolidation-output-schema.js";
import type { ModelRoutingPort } from "./model-routing-port.js";

const CONTENT_PROMPT_TRUNCATE_CHARS = 400;

export type ConsolidationApplyKind =
  | "applied_write"
  | "applied_supersede"
  | "confirm_skipped_unsupported"
  | "noop"
  | "skipped_policy_error";

export interface ConsolidationApplyResult {
  readonly kind: ConsolidationApplyKind;
  readonly op: ConsolidationOp;
  readonly itemId?: string;
  readonly error?: string;
}

export interface ConsolidationSummary {
  readonly considered: number;
  readonly operationsRequested: number;
  readonly appliedOps: readonly ConsolidationApplyResult[];
}

export interface ConsolidationDeps {
  readonly model: ModelRoutingPort;
  readonly store: MemoryStorePort;
}

export async function runMemoryConsolidation(
  rawInput: ConsolidationInput,
  deps: ConsolidationDeps,
): Promise<ConsolidationSummary> {
  const input = ConsolidationInputSchema.parse(rawInput);

  const cutoff = input.now - input.lookbackMs;
  const considered = await collectCandidates(deps.store, input.scopes, {
    activeOnly: true,
    limit: input.maxItemsToConsider,
    sinceUpdatedAt: cutoff,
    cap: input.maxItemsToConsider,
  });

  const prompt = buildPrompt(input, considered);

  const modelResult = await deps.model.generateObject({
    task: "memory_consolidation",
    schema: ConsolidationModelOutputSchema,
    prompt,
  });

  const ops = modelResult.object.operations;
  const appliedOps: ConsolidationApplyResult[] = [];
  const consideredIds = new Set(considered.map((item) => item.id));

  for (const op of ops) {
    appliedOps.push(await applyOp(op, input, deps.store, consideredIds));
  }

  return {
    considered: considered.length,
    operationsRequested: ops.length,
    appliedOps,
  };
}

interface CollectOptions {
  readonly activeOnly: boolean;
  readonly limit: number;
  readonly sinceUpdatedAt: number;
  readonly cap: number;
}

async function collectCandidates(
  store: MemoryStorePort,
  scopes: readonly MemoryScope[],
  opts: CollectOptions,
): Promise<readonly MemoryItem[]> {
  // Pre-limit is multiplied by scope count so the lookback filter can drop
  // out-of-window rows without starving valid in-window rows from other
  // scopes. Phase 03's Convex adapter should accept `sinceUpdatedAt` directly
  // and remove the over-fetch. `opts.limit` is pre-validated to ≤200 by
  // `ConsolidationInputSchema`, so the multiplier is bounded.
  const perScopeLimit = opts.limit * Math.max(1, scopes.length);
  const seen = new Map<string, MemoryItem>();
  for (const scope of scopes) {
    const rows = await store.listByScope(scope, {
      activeOnly: opts.activeOnly,
      limit: perScopeLimit,
    });
    for (const row of rows) {
      if (row.updatedAt < opts.sinceUpdatedAt) {
        continue;
      }
      if (!seen.has(row.id)) {
        seen.set(row.id, row);
      }
    }
  }
  const merged = Array.from(seen.values());
  merged.sort((a, b) => b.updatedAt - a.updatedAt);
  return merged.slice(0, opts.cap);
}

// Strip control characters and newlines so untrusted identifiers cannot smuggle
// prompt-injection sequences into the consolidation prompt. Reverse path
// (model output) is schema-validated; this is the input-side guard.
function sanitizeForPrompt(value: string): string {
  return value.replace(/[\u0000-\u001f]/gu, " ");
}

function buildPrompt(
  input: ConsolidationInput,
  candidates: readonly MemoryItem[],
): string {
  const lines: string[] = [];
  lines.push("Task: memory_consolidation");
  lines.push(`orgId: ${JSON.stringify(sanitizeForPrompt(input.orgId))}`);
  lines.push(
    `employeeId: ${JSON.stringify(sanitizeForPrompt(input.employeeId))}`,
  );
  lines.push(
    `sourceConversationId: ${JSON.stringify(sanitizeForPrompt(input.sourceConversationId))}`,
  );
  lines.push(`candidates: ${candidates.length}`);
  for (const item of candidates) {
    const excerpt = item.content.slice(0, CONTENT_PROMPT_TRUNCATE_CHARS);
    lines.push(
      `- id=${JSON.stringify(sanitizeForPrompt(item.id))} type=${item.type} modality=${item.modality} updatedAt=${item.updatedAt} content=${JSON.stringify(sanitizeForPrompt(excerpt))}`,
    );
  }
  return lines.join("\n");
}

async function applyOp(
  op: ConsolidationOp,
  input: ConsolidationInput,
  store: MemoryStorePort,
  consideredIds: ReadonlySet<string>,
): Promise<ConsolidationApplyResult> {
  switch (op.kind) {
    case "write": {
      // Tenancy guard: model output is untrusted. Reject drafts whose
      // orgId/employeeId do not match the caller's identity before any
      // policy or store call runs.
      if (
        op.draft.orgId !== input.orgId ||
        op.draft.employeeId !== input.employeeId
      ) {
        return {
          kind: "skipped_policy_error",
          op,
          error: "cross_scope_rejected",
        };
      }
      const draft = opDraftToMemoryItemDraft(op.draft, input);
      const result = await applyWrite(
        { draft, callerKind: "agent", now: input.now },
        store,
      );
      if (result.ok) {
        return { kind: "applied_write", op, itemId: result.value.id };
      }
      return {
        kind: "skipped_policy_error",
        op,
        error: result.error.code,
      };
    }
    case "supersede": {
      if (!consideredIds.has(op.existingId)) {
        return {
          kind: "skipped_policy_error",
          op,
          error: "target_not_considered",
        };
      }
      if (
        op.replacementDraft.orgId !== input.orgId ||
        op.replacementDraft.employeeId !== input.employeeId
      ) {
        return {
          kind: "skipped_policy_error",
          op,
          error: "cross_scope_rejected",
        };
      }
      const replacementDraft = opDraftToMemoryItemDraft(
        op.replacementDraft,
        input,
      );
      const result = await applySupersede(
        {
          existingId: op.existingId,
          replacementDraft,
          callerKind: "agent",
          now: input.now,
        },
        store,
      );
      if (result.ok) {
        return {
          kind: "applied_supersede",
          op,
          itemId: result.value.replacement.id,
        };
      }
      if (result.error.code === "noop_no_shape_change") {
        return { kind: "noop", op, error: result.error.code };
      }
      return {
        kind: "skipped_policy_error",
        op,
        error: result.error.code,
      };
    }
    case "confirm": {
      if (!consideredIds.has(op.existingId)) {
        return {
          kind: "skipped_policy_error",
          op,
          error: "target_not_considered",
        };
      }
      return {
        kind: "confirm_skipped_unsupported",
        op,
        itemId: op.existingId,
      };
    }
    case "noop": {
      return { kind: "noop", op };
    }
  }
}

function opDraftToMemoryItemDraft(
  draft: Extract<ConsolidationOp, { kind: "write" }>["draft"],
  input: ConsolidationInput,
): MemoryItemDraft {
  return {
    orgId: draft.orgId,
    employeeId: draft.employeeId,
    type: draft.type,
    category: draft.category,
    content: draft.content,
    source: draft.source,
    isActive: draft.isActive,
    pinnedByUser: draft.pinnedByUser,
    pinnedAt: draft.pinnedAt,
    sourceConversationId: input.sourceConversationId,
    writtenBy: draft.writtenBy,
    entity: draft.entity,
    modality: draft.modality,
    confidence: draft.confidence,
  };
}
