import { z } from "zod";

export const AgentRunIdSchema = z.string().min(1).brand<"AgentRunId">();
export type AgentRunId = z.infer<typeof AgentRunIdSchema>;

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
