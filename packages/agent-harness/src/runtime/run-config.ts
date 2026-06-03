// `AgentRunIdSchema` is canonically declared in the zod-only
// `@revsmith/capability-protocol` leaf (W1-L3 boundary move). The run-config
// value schemas (`AgentThreadIdSchema`, `WorkflowRunIdSchema`,
// `AgentRunConfigSchema` + its actor/model/runtime-location sub-shapes) were
// re-homed DOWN to the same leaf in W1b-L5 because the moved `AgentRunEvent`
// union references `AgentRunConfigSchema` (via `RunStartedPayload`) and
// `WorkflowRunIdSchema` (the envelope). All are pure zod with no harness
// runtime coupling. Re-exported here so the ~36 harness importers of
// `run-config.js` (and the harness barrel) keep their existing paths.
export {
  type AgentRunActor,
  type AgentRunConfig,
  AgentRunConfigSchema,
  type AgentRunId,
  AgentRunIdSchema,
  type AgentRunModelMetadata,
  type AgentRuntimeLocation,
  type AgentThreadId,
  AgentThreadIdSchema,
  type WorkflowRunId,
  WorkflowRunIdSchema,
} from "@revsmith/capability-protocol";
