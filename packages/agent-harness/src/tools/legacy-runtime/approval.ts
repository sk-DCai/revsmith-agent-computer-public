// Legacy tool approval shapes — agent-harness canonical home (Phase 16 M2-c).
//
// Inlined from `packages/tool-types/src/approval.ts` per
// `docs/contracts/deletion-inventory.md` row 20. `ApprovalDecision` /
// `NeedsApproval` describe the legacy per-tool approval contract the
// runtime-tool-adapter inspects.

import type { ToolCtx } from "./ctx.js";

export type ApprovalDecision =
  | { approve: true }
  | { approve: false; reason: string }
  | { prompt: string };

export type NeedsApproval<I> =
  | { kind: "never" }
  | { kind: "always" }
  | {
      kind: "dynamic";
      check: (input: I, ctx: ToolCtx) => ApprovalDecision | Promise<ApprovalDecision>;
    };
