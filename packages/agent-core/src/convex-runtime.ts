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
  buildIdempotencyKey,
  isIdempotencyKey,
  ProjectionContextSchema,
  type ConvexProjectionWriter,
  type IdempotencyKey,
  type ProjectionContext,
} from "./projection/projection-writer-port.js";

export {
  ProjectionErrorSchema,
  type ProjectionError,
} from "./projection/projection-error.js";

export {
  ApprovalOrInterruptInputSchema,
  ArtifactMetadataInputSchema,
  AuditEventInputSchema,
  DeliveryOutboxInputSchema,
  MemoryMutationInputSchema,
  MessageTimelineInputSchema,
  ResultRefMetadataInputSchema,
  TaskOrProjectInputSchema,
} from "./projection/event-mappers/family-inputs.js";

export { PromotedTaskDraftSchema } from "./task-promotion/promoted-task-draft.js";
export { ArtifactDraftSchema } from "./artifact-promotion/artifact-draft.js";

export {
  runAgentTurn,
  type RunAgentTurnOptions,
} from "./turn-loop/run-agent-turn.js";

// W1 — shared default prompt builder (rich fragment assembly).
export {
  createDefaultPromptBuilder,
  type CreateDefaultPromptBuilderOptions,
} from "./turn-loop/default-prompt-builder.js";

// W2 — tier-based model resolution.
export {
  resolveTurnModelId,
  requiredMediaKindsFromAttachments,
  type ResolveTurnModelInput,
} from "./turn-loop/resolve-turn-model.js";

// W6 — context-window compaction hooks.
export {
  createDefaultCompactionHooks,
  type CreateDefaultCompactionHooksOptions,
} from "./turn-loop/context-compaction.js";

// W7 — subagent runner + spawn tool.
export {
  createSubagentRunner,
  createSpawnSubagentTool,
  SPAWN_SUBAGENT_TOOL_NAME,
  type CreateSubagentRunnerOptions,
  type CreateSpawnSubagentToolOptions,
  type SpawnSubagentToolInput,
} from "./turn-loop/subagent-runner.js";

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
  MemoryItemSchema,
  MemorySearchParamsSchema,
  type MemoryItem,
  type MemorySearchParams,
} from "./memory/memory-store-port.js";

export {
  evidenceCaptureFailure,
  evidenceCaptureSuccess,
  evidenceInputToMutationArgs,
  type EvidenceCaptureError,
  type EvidenceCaptureInput,
  type EvidenceCapturePort,
} from "./memory/evidence-capture.js";

export {
  DEFAULT_RECALL_DEADLINE_MS,
  runRecall,
  type RunRecallInput,
  type RunRecallResult,
} from "./memory/retrieval/run-recall.js";

export {
  RecallResultSchema,
  type RecallPort,
  type RecallRequest,
  type RecallResult,
} from "./memory/retrieval/recall-port.js";
