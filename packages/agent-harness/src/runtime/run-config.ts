import { z } from "zod";
// `AgentRunIdSchema` is now canonically declared in the zod-only
// `@revsmith/capability-protocol` leaf (W1-L3 boundary move) so the branded
// run-id type and the projection-family schemas that reference it share a
// single brand identity. Re-exported here so the ~30 harness importers of
// `run-config.js` (and the harness barrel) keep their existing paths.
import { AgentRunIdSchema } from "@revsmith/capability-protocol";

export {
  type AgentRunId,
  AgentRunIdSchema,
} from "@revsmith/capability-protocol";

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
