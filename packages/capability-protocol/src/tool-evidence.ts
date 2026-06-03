// Tool-result evidence-summary contract (pure compile-time types, zero deps).
//
// W2-B2 (Package Boundary Review, WAVE-0 step 2): the `ToolResultEvidenceSummary`
// shape and its supporting type aliases (`ToolEvidenceSummaryKind`,
// `ToolEvidenceEntityTypeHint`, `ToolEvidenceEntityMention`) were re-homed DOWN
// from `@revsmith/agent-harness` (`tools/tool-contract.ts`) into the zod-only
// `capability-protocol` leaf. These are pure TS interfaces/aliases with no zod,
// neverthrow, `HarnessError`, or runtime coupling — the evidence summary is a
// data contract shared between the harness (which produces it via a tool's
// `summarizeResult`) and agent-core's memory evidence-capture (which consumes
// it). Promoting the TYPE here lets agent-core import the contract from the leaf
// instead of dragging it through the harness bare barrel.
//
// The RUNTIME mechanics stay in the harness: `ToolResultSummarizer` (the
// function type that returns this shape) and the
// `TOOL_RESULT_SUMMARIZER_PROPERTY` symbol remain in `tools/tool-contract.ts`,
// which re-exports the types below so harness-internal importers and the harness
// barrel keep their existing paths.

export type ToolEvidenceSummaryKind =
  | "message"
  | "tool_trace"
  | "file_event"
  | "artifact"
  | "command_run"
  | "saas_object";

export type ToolEvidenceEntityTypeHint =
  | "customer"
  | "person"
  | "deal"
  | "product"
  | "campaign"
  | "document"
  | "channel"
  | "app"
  | "concept"
  | "file";

export interface ToolEvidenceEntityMention {
  readonly text: string;
  readonly typeHint?: ToolEvidenceEntityTypeHint;
}

export interface ToolResultEvidenceSummary {
  readonly title: string;
  readonly text: string;
  readonly kind?: ToolEvidenceSummaryKind;
  readonly paths?: readonly string[];
  readonly apps?: readonly string[];
  readonly externalIds?: readonly string[];
  readonly entityMentions?: readonly ToolEvidenceEntityMention[];
}
