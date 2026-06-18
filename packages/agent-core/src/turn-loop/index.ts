// Public surface for the shared turn loop. Runtime wrappers in
// `apps/server-host` and `apps/desktop/electron/agent-host` consume these
// symbols only.

export {
  runAgentTurn,
  type RunAgentTurnOptions,
} from "./run-agent-turn.js";

export {
  RunAgentTurnInputSchema,
  type AgentStreamInput,
  type AgentStreamResult,
  type ArtifactPromotionPort,
  type BillingMeter,
  type Cancellation,
  type DesignSystemProvider,
  type EmployeeProvider,
  type EmployeeRuntimeSnapshot,
  type EvidenceCaptureInput,
  type EvidenceCapturePort,
  type EvidenceToolCallFinishEvent,
  type HistoryProvider,
  type Logger,
  type DurableMemorySnippet,
  type EvidenceMemorySnippet,
  type MemoryReadPort,
  type MemoryRecallSnippet,
  type MemorySourceRef,
  type MemoryWritePort,
  type OnToolCallFinishCallback,
  type OnStepFinishCallback,
  type PrepareStepCallback,
  type ProjectionWriter,
  type PromptBuilder,
  type PromptBuilderInput,
  type RunAgentTurnCancelled,
  type RunAgentTurnError,
  type RunAgentTurnErrorKind,
  type RunAgentTurnInput,
  type RunAgentTurnPorts,
  type RunAgentTurnResult,
  type RunAgentTurnSuccess,
  type RunAgentTurnSuspended,
  type RuntimeMetadata,
  type SkillContextProvider,
  type StreamWriter,
  type Suspension,
  type SuspensionInfo,
  type ToolRegistry,
} from "./types.js";

export {
  assembleUserContent,
  type AssembleUserContentCtx,
  type AssembleUserContentInput,
  type AssembledPart,
  type InboundAttachment,
} from "./attachment-parts.js";

export {
  loadedToolNamesFromSteps,
  prepareStepMessages,
  selectTaskActiveToolNames,
} from "./prepare-task-step.js";

export {
  runtimeIdentityFromExperimentalContext,
} from "./runtime-identity.js";

// W1 — shared default prompt builder (rich fragment assembly).
export {
  createDefaultPromptBuilder,
  type CreateDefaultPromptBuilderOptions,
} from "./default-prompt-builder.js";

// W2 — tier-based model resolution.
export {
  resolveTurnModelId,
  requiredMediaKindsFromAttachments,
  type ResolveTurnModelInput,
} from "./resolve-turn-model.js";

// W6 — context-window compaction hooks.
export {
  createDefaultCompactionHooks,
  type CreateDefaultCompactionHooksOptions,
} from "./context-compaction.js";

// W7 — subagent runner + spawn tool.
export {
  createSubagentRunner,
  createSpawnSubagentTool,
  SPAWN_SUBAGENT_TOOL_NAME,
  type CreateSubagentRunnerOptions,
  type CreateSpawnSubagentToolOptions,
  type SpawnSubagentToolInput,
} from "./subagent-runner.js";
