// Tool promotion-classification enums (pure zod, zero runtime deps).
//
// Re-homed DOWN from `@revsmith/agent-harness` (`tools/tool-contract.ts`) into
// the zod-only `capability-protocol` leaf so that agent-core can import these
// VALUE schemas without dragging the harness bare barrel (which pulls
// `better-sqlite3` / `@workflow/ai`). The harness re-exports them so every
// harness-internal importer keeps working unchanged.
//
// P6 (signal-driven task promotion): the promotion class of a tool. The
// runtime promotes a candidate task on the FIRST tool call whose `toolClass`
// is `external` or `workspace` (read OR write — see memory-and-tasks.md
// "The read-only decision (LOCKED)"). `local_compute` is NEVER itself a
// promotion signal. This classification lives in the REGISTRY (set at
// descriptor construction in `packages/capabilities`), not at the call site —
// promotion must not reintroduce agent-style judgement on the hot path.
//
//   external      — a SaaS / remote surface (Composio, MCP).
//   workspace     — the user's workspace (file tools, shell, anything that
//                   touches the granted local workspace).
//   local_compute — pure in-process compute with no external/workspace reach
//                   (calculator-style, result-ref read-back, context compaction,
//                   meta tool_search/tool_load).

import { z } from "zod";

export const ToolClassSchema = z.enum(["external", "workspace", "local_compute"]);

export type ToolClass = z.infer<typeof ToolClassSchema>;

// P6: read vs write. Informed by the existing Convex `toolLabel`
// (`read | write_edit | destructive`): `read` maps to `read`; both
// `write_edit` and `destructive` map to `write`. We do NOT invent a second
// risk axis — `accessMode` is purely the read/write bit the promotion
// `promotionMetadata` records. Read and write both promote when the class is
// external/workspace.
export const ToolAccessModeSchema = z.enum(["read", "write"]);

export type ToolAccessMode = z.infer<typeof ToolAccessModeSchema>;
