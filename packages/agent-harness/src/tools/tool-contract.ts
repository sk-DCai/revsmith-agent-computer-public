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
}

export interface BuildToolDescriptorArgs<TInput, TOutput> {
  readonly name: string;
  readonly description: string;
  readonly approvalRef: string;
  readonly runtimeLocation: ToolRuntimeLocation;
  readonly display: ToolDisplayMetadata;
  readonly resultPolicy: ToolResultPolicy;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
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
  });
}
