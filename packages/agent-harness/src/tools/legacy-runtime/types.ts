// Legacy runtime-adapter type surface — agent-harness canonical home
// (Phase 16 M1, re-home only).
//
// Per `docs/contracts/deletion-inventory.md` rows 20 + 21, the legacy
// tool execution primitives move to agent-harness. The `runtime-tool-adapter`,
// `runner`, and `stream` modules all live here now; this module is the single
// agent-harness import surface for the `@revsmith/tool-types` shapes they
// consume.
//
// Why re-export (not copy) the type DEFINITIONS:
//
//   The live `@revsmith/tool-types` package is NOT deleted in M1 — its `Tool<>`
//   shape is still produced by every `@revsmith/tools-bootstrap` tool the two
//   live registries register (`createReadTool()`, `createEditTool()`, …). If
//   agent-harness re-declared its own `Tool`/`ToolCtx`/`ResultShape`, the
//   bootstrap-produced tools (typed by tool-types) would become a structural
//   fork of the harness-local copy. To keep ONE type identity — one source of
//   truth — agent-harness re-exports these shapes from `@revsmith/tool-types`,
//   an edge `.dependency-cruiser.cjs` already permits for agent-harness
//   (line: `agent-harness` allowed `["capability-protocol", "shared",
//   "tool-runtime", "tool-types"]`). M2 deletes tool-types and folds these
//   definitions in directly; until then this forwarding surface avoids a fork.

export type {
  ApprovalDecision,
  AnyTool,
  ErrorCode,
  FileOperations,
  ProcessOperations,
  ResultRef,
  ResultRefStore,
  ResultShape,
  Risk,
  StreamEvent,
  Tool,
  ToolCtx,
  ToolError,
  ToolFamily,
  TruncationInfo,
} from "@revsmith/tool-types";

export { err, ok } from "@revsmith/tool-types";
