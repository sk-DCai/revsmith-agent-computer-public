// Convex-safe import surface for @revsmith/agent-core.
//
// Convex actions must not import the package top-level barrel: it re-exports
// product modules whose transitive graph includes harness main-barrel imports,
// which can drag native/runtime-only surfaces into the V8 bundle. W4's cloud
// action needs only the turn loop and Convex projection writer port.

export {
  createConvexProjectionWriter,
  type CreateConvexProjectionWriterOptions,
  type ProjectionMutationRefs,
  type ProjectionRunMutation,
} from "./projection/convex-projection-writer.js";

export {
  runAgentTurn,
  type RunAgentTurnOptions,
} from "./turn-loop/run-agent-turn.js";

export {
  RunAgentTurnInputSchema,
  type AgentStreamInput,
  type AgentStreamResult,
  type ArtifactPromotionPort as TurnLoopArtifactPromotionPort,
  type BillingMeter as TurnLoopBillingMeter,
  type Cancellation as TurnLoopCancellation,
  type DesignSystemProvider,
  type EmployeeProvider,
  type EmployeeRuntimeSnapshot,
  type HistoryProvider,
  type Logger,
  type DurableMemorySnippet,
  type EvidenceMemorySnippet,
  type MemoryReadPort,
  type MemoryRecallSnippet,
  type MemorySourceRef,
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
} from "./turn-loop/types.js";

export {
  DURABLE_MEMORY_PROMPT_HEADER,
  RECENT_EVIDENCE_PROMPT_HEADER,
  RECENT_EVIDENCE_PROMPT_POLICY,
  renderMemoryContextPrompt,
  renderRecentEvidenceBlock,
  type RenderMemoryContextPromptInput,
  type RenderMemoryContextPromptOptions,
} from "./prompts/memory-context-prompt.js";

export {
  evidenceCaptureFailure,
  evidenceCaptureSuccess,
  evidenceInputToMutationArgs,
  type EvidenceCaptureError,
  type EvidenceCaptureInput,
  type EvidenceCapturePort,
} from "./memory/evidence-capture.js";
