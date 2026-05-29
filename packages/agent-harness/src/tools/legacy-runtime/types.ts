// Legacy runtime-adapter type surface — agent-harness canonical home
// (Phase 16 M2-c).
//
// Per `docs/contracts/deletion-inventory.md` rows 20 + 21, the legacy tool
// execution primitives moved to agent-harness. The `runtime-tool-adapter`,
// `runner`, and `stream` modules all live here; this module is the single
// agent-harness import surface for the legacy tool shapes they consume.
//
// M2-c deleted `@revsmith/tool-types`/`@revsmith/tool-runtime`. The type
// DEFINITIONS that surface used to forward are now INLINED into sibling
// modules in this directory (`result.ts`, `operations.ts`, `tool.ts`,
// `ctx.ts`, `approval.ts`, `events.ts`, `display.ts`). This module simply
// re-exports the subset the adapter + the two live registries consume from
// those local sources — one source of truth, zero dependency on the deleted
// packages.

export type {
  FileOperations,
  ProcessOperations,
} from "./operations.js";

export type { ToolCtx } from "./ctx.js";

export {
  err,
  ok,
} from "./result.js";
export type {
  ErrorCode,
  ResultRef,
  ResultRefStore,
  ResultShape,
  ToolError,
  TruncationInfo,
} from "./result.js";

export type { ApprovalDecision } from "./approval.js";

export type { AnyTool, Risk, Tool, ToolFamily } from "./tool.js";

export type { StreamEvent } from "./events.js";
