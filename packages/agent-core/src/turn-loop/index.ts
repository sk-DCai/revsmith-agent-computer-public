// Public surface for the shared turn loop. Runtime wrappers in
// `apps/agent-worker` and `apps/desktop/electron/agent-host` consume these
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
  type HistoryProvider,
  type Logger,
  type MemoryReadPort,
  type MemoryWritePort,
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
  type RuntimeMetadata,
  type SkillContextProvider,
  type StreamWriter,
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
