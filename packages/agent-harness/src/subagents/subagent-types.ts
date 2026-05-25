// Subagent input/result schemas and the SubagentRunId brand.
//
// Per DP-04-g (LOCKED) and docs/contracts/agent-harness-contract.md, Phase 04
// ships only the named interface, the input/result schemas, and a
// `buildIsolatedContext` helper. The concrete child-run driver lands in a
// later phase. These schemas are the boundary contract every host
// implementation must honor.
//
// Bounds (relevantContext <= 20k chars, instructions <= 8k chars,
// allowedToolNames <= 100) are defensive upper-limits so a runaway parent
// cannot blow out a child's context window via the spawn input alone.

import { z } from "zod";
import { AgentRunIdSchema } from "../runtime/run-config.js";

export const SubagentRunIdSchema = z.string().min(1).brand<"SubagentRunId">();
export type SubagentRunId = z.infer<typeof SubagentRunIdSchema>;

const ModelMetadataSchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
});

// SECURITY: must match `ToolNameSchema` in tools/tool-contract.ts so an
// `allowedToolNames` entry can actually correspond to a registered descriptor.
// A typo like "read-file" or "ReadFile" used to silently grant nothing.
const SubagentAllowedToolNameSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{1,62}$/,
    "subagent allowed tool name must be snake_case (2..63 chars)",
  );

export const SubagentSpawnInputSchema = z.object({
  parentAgentRunId: AgentRunIdSchema,
  instructions: z.string().min(1).max(8000),
  // A compact summary curated by the parent. The full message history is
  // explicitly NOT crossed into the child by contract; see context-isolation.
  relevantContext: z.string().max(20000).optional(),
  expectedOutput: z.string().max(2000).optional(),
  allowedToolNames: z.array(SubagentAllowedToolNameSchema).max(100),
  inheritedRefIds: z.array(z.string().min(1)).max(100).default([]),
  // Defaults to the parent's model when omitted; the host runtime is
  // responsible for resolving the default.
  model: ModelMetadataSchema.optional(),
});

export type SubagentSpawnInput = z.infer<typeof SubagentSpawnInputSchema>;

export const SubagentResultSchema = z.object({
  subagentRunId: SubagentRunIdSchema,
  summary: z.string().max(8000),
  resultRefIds: z.array(z.string()).max(50).default([]),
  durationMs: z.number().int().nonnegative(),
  // false = the child ran to completion; true = it was cancelled or aborted
  // (typed-failure flavor; not an exception).
  terminated: z.boolean(),
});

export type SubagentResult = z.infer<typeof SubagentResultSchema>;
