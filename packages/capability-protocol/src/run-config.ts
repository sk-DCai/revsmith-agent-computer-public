// Run-config value schemas (pure zod, zero runtime deps).
//
// W1b-L5 (Package Boundary Review, WAVE-0 step 1): re-homed DOWN from
// `@revsmith/agent-harness` (`runtime/run-config.ts`) into the zod-only
// `capability-protocol` leaf because the `AgentRunEvent` union (moved here in
// the same slice) references `AgentRunConfigSchema` (via `RunStartedPayload`)
// and `WorkflowRunIdSchema` (the envelope). These are pure zod with no harness
// runtime coupling, so they belong in the leaf alongside `AgentRunIdSchema`.
// The harness `runtime/run-config.ts` re-exports them so its ~36 importers
// (and the harness barrel) keep their existing paths unchanged.
//
// `AgentRunIdSchema` already lives here (W1-L3) and is imported below so the
// branded run-id keeps a single canonical brand identity across the graph.

import { z } from "zod";
import { AgentRunIdSchema } from "./projection-family.js";

export const AgentThreadIdSchema = z.string().min(1).brand<"AgentThreadId">();
export type AgentThreadId = z.infer<typeof AgentThreadIdSchema>;

export const WorkflowRunIdSchema = z.string().min(1).brand<"WorkflowRunId">();
export type WorkflowRunId = z.infer<typeof WorkflowRunIdSchema>;

const ActorSchema = z.object({
  kind: z.enum(["user", "service"]),
  id: z.string().min(1),
  orgId: z.string().min(1).optional(),
});

const ModelMetadataSchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
});

const RuntimeLocationSchema = z.enum([
  "workflow_step",
  "desktop_agent_host",
  "cloud_worker",
]);

export const AgentRunConfigSchema = z.object({
  agentRunId: AgentRunIdSchema,
  agentThreadId: AgentThreadIdSchema,
  workflowRunId: WorkflowRunIdSchema.optional(),
  actor: ActorSchema,
  model: ModelMetadataSchema,
  runtimeLocation: RuntimeLocationSchema,
  createdAt: z.string().datetime(),
});

export type AgentRunConfig = z.infer<typeof AgentRunConfigSchema>;
export type AgentRunActor = z.infer<typeof ActorSchema>;
export type AgentRunModelMetadata = z.infer<typeof ModelMetadataSchema>;
export type AgentRuntimeLocation = z.infer<typeof RuntimeLocationSchema>;
