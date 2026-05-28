// Memory write policy — guards the call to `MemoryStorePort.write`.
//
// Mirrors the semantics of `apps/web/convex/memory.ts` (provenance required,
// content trim, agent caller cannot omit `sourceConversationId`) but lives
// behind the durable port so the Convex extraction in Phase 03 inherits the
// same gates verbatim.
//
// Pin guard is enforced in `supersede-policy.ts` since pins only matter when
// mutating an EXISTING row; a brand-new write cannot collide with a pinned
// row (pins are per-id).

import {
  MEMORY_MODALITY_VALUES,
  type MemoryItem,
  type MemoryItemDraft,
  type MemoryStorePort,
} from "../memory-store-port.js";
import { containsSensitiveData } from "./redact-sensitive.js";
import { err, ok, type Result } from "../../shared/result.js";

export type WritePolicyError =
  | { code: "provenance_invalid"; detail: string }
  | { code: "sensitive_data_blocked"; matched: readonly string[] }
  | { code: "pin_protected"; existingId: string };

export interface WritePolicyInput {
  readonly draft: MemoryItemDraft;
  readonly callerKind: "user" | "agent";
  readonly now: number;
}

export interface WritePolicyDecision {
  readonly kind: "write";
  readonly draft: MemoryItemDraft;
}

const VALID_MODALITIES: ReadonlySet<string> = new Set(MEMORY_MODALITY_VALUES);

/**
 * Pure validation of a write request. Returns the normalized draft (content
 * trimmed) on success, or a structured error otherwise. The caller decides
 * whether to materialize the write via {@link applyWrite}.
 */
export function evaluateWrite(
  input: WritePolicyInput,
): Result<WritePolicyDecision, WritePolicyError> {
  const { draft, callerKind } = input;

  if (draft.writtenBy !== callerKind) {
    return err({
      code: "provenance_invalid",
      detail: `writtenBy (${draft.writtenBy}) does not match callerKind (${callerKind})`,
    });
  }

  // Pins are user-only. The supersede policy enforces this on EXISTING rows;
  // the write policy enforces it on FRESH rows so an agent cannot create a
  // pre-pinned row that would then be protected from its own future
  // supersession attempts.
  if (callerKind === "agent" && draft.pinnedByUser === true) {
    return err({
      code: "provenance_invalid",
      detail: "agent callers may not pin memory rows",
    });
  }

  if (!VALID_MODALITIES.has(draft.modality)) {
    return err({
      code: "provenance_invalid",
      detail: `modality is not a recognized value: ${String(draft.modality)}`,
    });
  }

  if (
    typeof draft.confidence !== "number" ||
    Number.isNaN(draft.confidence) ||
    draft.confidence < 0 ||
    draft.confidence > 1
  ) {
    return err({
      code: "provenance_invalid",
      detail: "confidence must be a number in [0, 1]",
    });
  }

  if (draft.sourceConversationId !== null) {
    if (
      typeof draft.sourceConversationId !== "string" ||
      draft.sourceConversationId.length === 0
    ) {
      return err({
        code: "provenance_invalid",
        detail: "sourceConversationId must be a non-empty string or null",
      });
    }
  } else if (callerKind === "agent") {
    return err({
      code: "provenance_invalid",
      detail: "agent writes require a non-empty sourceConversationId",
    });
  }

  const trimmedContent = draft.content.trim();
  if (trimmedContent.length === 0) {
    return err({
      code: "provenance_invalid",
      detail: "content must not be empty or whitespace-only",
    });
  }

  const sensitive = containsSensitiveData(trimmedContent);
  if (sensitive.hit) {
    return err({
      code: "sensitive_data_blocked",
      matched: sensitive.matched,
    });
  }

  const normalized: MemoryItemDraft = { ...draft, content: trimmedContent };
  return ok({ kind: "write", draft: normalized });
}

/**
 * Run {@link evaluateWrite} and, on success, persist the draft through the
 * provided store. The store performs its own Zod validation; this function
 * is the policy gate in front of it.
 */
export async function applyWrite(
  input: WritePolicyInput,
  store: MemoryStorePort,
): Promise<Result<MemoryItem, WritePolicyError>> {
  const decision = evaluateWrite(input);
  if (!decision.ok) {
    return decision;
  }
  const written = await store.write(decision.value.draft);
  return ok(written);
}
