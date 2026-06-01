// Tool descriptor schemas and typed builder.
//
// Per docs/contracts/tool-contract.md and DP-04-h (LOCKED), the harness ships a
// schema-only descriptor: model-facing `snake_case` name, description, approval
// policy handle, runtime location, display metadata, and result-ref policy.
// Zod input/output schemas are carried as TS-only fields on the typed
// `ToolDescriptor<TInput, TOutput>` because Zod schemas are not JSON-
// serializable. Concrete tools narrow `TInput`/`TOutput` at construction via
// `buildToolDescriptor`.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";

export const ToolRuntimeLocationSchema = z.enum([
  "workflow_step",
  "desktop_agent_host",
  "cloud_worker",
  "composio",
  "mcp",
  "local_helper",
]);

export type ToolRuntimeLocation = z.infer<typeof ToolRuntimeLocationSchema>;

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

export const ToolDisplayMetadataSchema = z.object({
  title: z.string().min(1).max(120),
  category: z.string().min(1).max(64),
  cardKind: z.string().min(1).max(64),
  icon: z.string().max(64).optional(),
});

export type ToolDisplayMetadata = z.infer<typeof ToolDisplayMetadataSchema>;

export const ToolResultPolicySchema = z.object({
  inlinePreferred: z.boolean(),
  offloadOverBytes: z.number().int().positive().optional(),
  redactionRules: z.array(z.string().max(64)).max(20).default([]),
});

export type ToolResultPolicy = z.infer<typeof ToolResultPolicySchema>;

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

export type ToolResultSummarizer<TInput = unknown, TOutput = unknown> = (
  input: TInput,
  output: TOutput,
) => ToolResultEvidenceSummary | null | undefined;

export const TOOL_RESULT_SUMMARIZER_PROPERTY = Symbol.for(
  "revsmith.tool.summarizeResult",
);

// Model-facing snake_case name. Bounded 2..63 chars; must start with a lower
// alpha; remaining chars are lower alphanumeric or underscore. Matches the
// naming convention in docs/contracts/naming-and-style-contract.md ("Tool names
// exposed to the model use short verb-first snake_case").
const ToolNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,62}$/, "tool name must be snake_case (2..63 chars)");

export const ToolDescriptorSchema = z.object({
  name: ToolNameSchema,
  description: z.string().min(1).max(2000),
  approvalRef: z.string().min(1).max(128),
  runtimeLocation: ToolRuntimeLocationSchema,
  // P6: promotion classification (see ToolClassSchema / ToolAccessModeSchema).
  // Required on EVERY descriptor — a missing classification silently
  // under-fires task promotion, so the capabilities registry-completeness test
  // asserts every registered tool carries both.
  toolClass: ToolClassSchema,
  accessMode: ToolAccessModeSchema,
  display: ToolDisplayMetadataSchema,
  resultPolicy: ToolResultPolicySchema,
});

export type ToolDescriptorMetadata = z.infer<typeof ToolDescriptorSchema>;

/**
 * Typed descriptor pairing serializable metadata with the (TS-only) Zod
 * input/output schemas. Zod schemas are not part of the metadata Zod schema
 * because they cannot round-trip through JSON; they live on the TS side and are
 * used by `executeTool` for input/output validation.
 */
export interface ToolDescriptor<TInput = unknown, TOutput = unknown> {
  readonly metadata: ToolDescriptorMetadata;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly summarizeResult?: ToolResultSummarizer<TInput, TOutput>;
}

export interface BuildToolDescriptorArgs<TInput, TOutput> {
  readonly name: string;
  readonly description: string;
  readonly approvalRef: string;
  readonly runtimeLocation: ToolRuntimeLocation;
  readonly toolClass: ToolClass;
  readonly accessMode: ToolAccessMode;
  readonly display: ToolDisplayMetadata;
  readonly resultPolicy: ToolResultPolicy;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly summarizeResult?: ToolResultSummarizer<TInput, TOutput>;
}

export interface ToolWithResultSummarizer<TInput = unknown, TOutput = unknown> {
  readonly [key: symbol]: ToolResultSummarizer<TInput, TOutput> | undefined;
}

function normalizePath(
  path: ReadonlyArray<PropertyKey>,
): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

/**
 * Builds a typed tool descriptor. Validates the serializable metadata via Zod
 * and returns a `Result`. Throwing is reserved for programmer errors (per
 * DP-04-i); descriptor authoring failures are expected and surface as
 * `validation_error` HarnessErrors.
 */
export function buildToolDescriptor<TInput, TOutput>(
  args: BuildToolDescriptorArgs<TInput, TOutput>,
): Result<ToolDescriptor<TInput, TOutput>, HarnessError> {
  const parsed = ToolDescriptorSchema.safeParse({
    name: args.name,
    description: args.description,
    approvalRef: args.approvalRef,
    runtimeLocation: args.runtimeLocation,
    toolClass: args.toolClass,
    accessMode: args.accessMode,
    display: args.display,
    resultPolicy: args.resultPolicy,
  });
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? normalizePath(first.path) : [],
      message: first ? first.message : "invalid tool descriptor",
    });
  }
  return ok({
    metadata: parsed.data,
    inputSchema: args.inputSchema,
    outputSchema: args.outputSchema,
    ...(args.summarizeResult !== undefined
      ? { summarizeResult: args.summarizeResult }
      : {}),
  });
}

export function attachToolResultSummarizer<
  TTool extends object,
  TInput = unknown,
  TOutput = unknown,
>(
  tool: TTool,
  summarizer: ToolResultSummarizer<TInput, TOutput> | undefined,
): TTool {
  if (summarizer === undefined) return tool;
  Object.defineProperty(tool, TOOL_RESULT_SUMMARIZER_PROPERTY, {
    value: summarizer,
    enumerable: false,
    configurable: false,
  });
  return tool;
}

export function getToolResultSummarizer(
  tool: unknown,
): ToolResultSummarizer | undefined {
  if (
    (typeof tool !== "object" && typeof tool !== "function") ||
    tool === null
  ) {
    return undefined;
  }
  const maybe = (tool as Record<symbol, unknown>)[
    TOOL_RESULT_SUMMARIZER_PROPERTY
  ];
  return typeof maybe === "function"
    ? (maybe as ToolResultSummarizer)
    : undefined;
}
