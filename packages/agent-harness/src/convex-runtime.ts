// Convex-safe import surface for @revsmith/agent-harness (Phase W0.5).
//
// WHY THIS FILE EXISTS
// --------------------
// A Convex action that does `import { runAgentTurn } from "@revsmith/agent-core"`
// transitively pulls whatever agent-core imports from the harness top-level
// barrel (`./index.ts`). That barrel re-exports native + workflow surfaces:
//   - `createDurableAgentSession` / `durable-agent-session`  -> `@workflow/ai`
//   - `createWorkflowEntrypoint` / `workflow-entrypoint`     -> `workflow`
//   - `createSqliteLocalState` + all `local-state/sqlite/*`  -> `better-sqlite3`
// Convex's V8 isolate cannot bundle any of those, so the cloud runtime must
// import from THIS subpath (`@revsmith/agent-harness/convex-runtime`), never the
// main barrel.
//
// SAFETY RULE (enforced by the W0.5 grep gate + import tracing):
// every module re-exported below — and its full transitive local import graph —
// must NOT reach `better-sqlite3`, `@workflow/ai`, `workflow`, `dockerode`,
// `node:fs`, `node:child_process`, `node:process`, `electron`, or `next`. We
// re-export from the specific safe modules directly (NOT from `./index.js`) so
// the unsafe siblings in the barrel are never dragged into the isolate.
//
// EXCLUDED ON PURPOSE (these live ONLY in the main barrel):
//   - runtime/durable-agent-session.ts        (`@workflow/ai`)
//   - runtime/workflow-entrypoint.ts          (`workflow`)
//   - local-state/local-state-port.ts value surface (`createSqliteLocalState`,
//     `closeSqliteLocalState`, `createRetentionRunnerForSqliteLocalState`,
//     `SqliteLocalState*`) and all `local-state/sqlite/*` +
//     `local-state/sync/sqlite/*` stores (`better-sqlite3`)
//   - local-state/encryption.ts               (`node:crypto`/native key surface)
//   - the `LOCAL_STATE_SCHEMA_VERSION` re-export (sourced from sqlite migrations)
// The later cloud-runtime phase consuming this subpath does not need any of the
// above; cloud persistence is Convex, not SQLite.

// === Runtime (cloud-safe subset) ===========================================
export {
  type CancelReason,
  CancelReasonSchema,
  type CancellationToken,
  createCancellationToken,
} from "./runtime/cancellation.js";
export {
  type HarnessError,
  HarnessErrorSchema,
  toHarnessError,
} from "./runtime/errors.js";
export {
  type ResumeHandler,
  type ResumeOutcome,
  ResumeOutcomeSchema,
  type ResumeRequest,
  ResumeRequestSchema,
  resumeRunFromCheckpoint,
} from "./runtime/resume.js";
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
} from "./runtime/run-config.js";
// Tool-loop agent session — the Convex-safe runtime wrapper (wraps `ai`'s
// `ToolLoopAgent`, NOT `@workflow/ai`'s `DurableAgent`). This is the runtime the
// W4 cloud action constructs. `durable-agent-session` is deliberately EXCLUDED
// from this barrel (it pulls `@workflow/ai`); `tool-loop-agent-session` is its
// cloud-safe counterpart — pure `ai` + local safe modules, no native surface.
export {
  type CreateToolLoopAgentSessionConfig,
  createToolLoopAgentSession,
  type ToolLoopAgentSession,
} from "./runtime/tool-loop-agent-session.js";
// Cloud message-boundary persistence (W4). Splits a `toUIMessageStream()`
// readable into per-message segments and persists ONE commit.batch part per
// finalized assistant message via the injected sink — the StreamWriter-tee
// persistence path the cloud action wires to `internal.messages.
// internalPersistBatch`. The turn loop's own `writeMessageTimeline` path is
// the dead `message.created` one; THIS is where cloud persistence happens.
export {
  type CommitBatchPersistArgs,
  type CommitBatchPersistPart,
  type CommitBatchPersistSink,
  persistFinalizedAssistantMessages,
  type PersistFinalizedMessagesArgs,
  type PersistFinalizedMessagesResult,
} from "./runtime/cloud-message-persistence.js";

// === Events ================================================================
export {
  type AppendRunEventInput,
  type AppendRunEventPartial,
  appendRunEvent,
} from "./events/append-run-event.js";
export {
  type AgentRunEvent,
  type AgentRunEventSource,
  AgentRunEventSchema,
  AgentRunEventSourceSchema,
  type AgentRunEventType,
} from "./events/event-envelope.js";
export {
  type EventIdempotencyKeyInput,
  createInMemorySeqAllocator,
  eventIdempotencyKey,
  type SeqAllocator,
} from "./events/event-seq.js";
export {
  type AgentRunEventData,
  AgentRunEventDataSchema,
  AgentRunEventTypeSchema,
  ApprovalRequestedPayloadSchema,
  ApprovalResolvedPayloadSchema,
  ArtifactCompletedPayloadSchema,
  ArtifactCreatedPayloadSchema,
  ArtifactUpdatedPayloadSchema,
  InterruptCreatedPayloadSchema,
  InterruptResumedPayloadSchema,
  MessageCreatedPayloadSchema,
  MessageUpdatedPayloadSchema,
  ModelChunkPayloadSchema,
  ModelCompletedPayloadSchema,
  ModelStartedPayloadSchema,
  ProjectionEnqueuedPayloadSchema,
  ProjectionFailedPayloadSchema,
  ProjectionFlushedPayloadSchema,
  ResultRefCreatedPayloadSchema,
  ResultRefPromotedPayloadSchema,
  RunCancelledPayloadSchema,
  RunCompletedPayloadSchema,
  RunFailedPayloadSchema,
  RunStartedPayloadSchema,
  SubagentFinishedPayloadSchema,
  SubagentStartedPayloadSchema,
  TodosUpdatedPayloadSchema,
  ToolCompletedPayloadSchema,
  ToolFailedPayloadSchema,
  ToolOutputPayloadSchema,
  ToolStartedPayloadSchema,
} from "./events/event-types.js";
export {
  type AppendedEvent,
  createInMemoryEventLedger,
  type LedgerReadRange,
  type LocalEventLedger,
} from "./events/local-event-ledger.js";
export {
  type ReplayProjector,
  replayRunEvents,
} from "./events/replay.js";

// === Stream ================================================================
export { adaptAiSdkUiChunk } from "./stream/ai-sdk-stream.js";
export {
  type LiveProjectionFlushReason,
  type LiveUiProjectionOptions,
  projectLiveUiMessageStream,
} from "./stream/live-ui-projection.js";
export {
  type RunHandle,
  type ResumeStreamArgs,
  type StreamResumeCursor,
  StreamResumeCursorSchema,
  resumeStream,
} from "./stream/stream-resume.js";
export {
  type TimelineEvent,
  TimelineEventSchema,
} from "./stream/timeline-event.js";
export {
  type PipeDurableAgentStreamToLedgerArgs,
  type PipeDurableAgentStreamToLedgerResult,
  pipeDurableAgentStreamToLedger,
  // Readable-pull ledger bridge (ToolLoopAgent runtime, W3). This is what W4's
  // Convex action uses to drain `ToolLoopAgent.stream(...).toUIMessageStream()`
  // into the ledger. Same event mapping as the writable-push sibling.
  type PipeUiMessageStreamToLedgerArgs,
  type PipeUiMessageStreamToLedgerResult,
  pipeUiMessageStreamToLedger,
} from "./stream/writable-bridge.js";

// === Hooks (tokens + interrupt envelope) ===================================
export {
  CancellationConventions,
  type CancellationConvention,
  assertNotCancelled,
  linkCancellationToAbortSignal,
} from "./hooks/cancellation-conventions.js";
export {
  type DefineHarnessHookArgs,
  type HarnessHookDef,
  defineHarnessHook,
} from "./hooks/define-hook.js";
export {
  type HookKind,
  HookKindSchema,
  type HookToken,
  HookTokenSchema,
  hookToken,
} from "./hooks/hook-token.js";
export {
  type BuildInterruptCreatedPayloadArgs,
  type InterruptCreatedPayload,
  InterruptCreatedPayloadSchema as HookInterruptCreatedPayloadSchema,
  type InterruptResumedPayload,
  InterruptResumedPayloadSchema as HookInterruptResumedPayloadSchema,
  buildInterruptCreatedPayload,
  redactToolArgsForDisplay,
} from "./hooks/interrupt-envelope.js";
export {
  type ResumeHarnessHookArgs,
  type ResumeHookHandler,
  resumeHarnessHook,
} from "./hooks/resume-hook.js";

// === Planning (todos) ======================================================
export {
  type PlanningTodosUpdatedPayload,
  PlanningTodosUpdatedPayloadSchema,
  projectTodosUpdated,
} from "./planning/todos-events.js";
export {
  type Todo,
  type TodoStatus,
  TodoSchema,
  TodoStatusSchema,
} from "./planning/todo.js";
export {
  type TodosState,
  TodosStateSchema,
  applyWriteTodos,
  assertSingleWriteTodosPerTurn,
  createEmptyTodosState,
} from "./planning/todos-state.js";

// === Subagents =============================================================
export {
  type IsolatedContext,
  buildIsolatedContext,
} from "./subagents/context-isolation.js";
export {
  type SubagentRunner,
  spawnSubagent,
} from "./subagents/spawn.js";
export {
  type SubagentResult,
  SubagentResultSchema,
  type SubagentRunId,
  SubagentRunIdSchema,
  type SubagentSpawnInput,
  SubagentSpawnInputSchema,
} from "./subagents/subagent-types.js";

// === Context assembly ======================================================
export {
  type AssembleContextHooks,
  type AssembleContextInput,
  AssembleContextInputSchema,
  type AssembleContextResult,
  AssembleContextResultSchema,
  assembleContext,
} from "./context/assemble-context.js";
export {
  type HarnessMessage,
  preserveToolPairs,
} from "./context/preserve-tool-pairs.js";
export {
  truncateToolArgs,
  type TruncateToolArgsOptions,
} from "./context/truncate-tool-args.js";
export {
  offloadHistory,
  type OffloadHistoryDeps,
  type OffloadHistoryResult,
} from "./context/offload-history.js";
export {
  summarizeHistory,
  type GenerateTextFn,
  type SummarizeHistoryDeps,
  type SummarizeHistoryResult,
} from "./context/summarize-history.js";
export {
  createCompactMessages,
  type CompactMessagesOptions,
} from "./context/compact-messages.js";
export {
  CHARS_PER_TOKEN,
  defaultTokenizer,
  estimateTokens,
  type Tokenizer,
} from "./context/token-estimator.js";
export {
  COMPACTION_TRIGGER_RATIO,
  createThresholdPolicy,
  DEFAULT_CONTEXT_TOKEN_LIMIT,
  RECENT_MESSAGES_TO_KEEP,
  type CompactionThresholdPolicy,
} from "./context/threshold-policy.js";

// === Tools (contract / registry / runtime-tool-adapter) ====================
export {
  type ExecuteToolArgs,
  executeTool,
} from "./tools/execute.js";
export {
  DEFAULT_NORMALIZER_LIMITS,
  LOSSY_TRUNCATION_THRESHOLD_BYTES,
  MAX_INLINE_STRUCT_FIELDS,
  MAX_INLINE_TEXT_BYTES,
  MAX_PREVIEW_TEXT_BYTES,
  type NormalizedToolResult,
  type NormalizeToolResultArgs,
  type NormalizerLimits,
  type NormalizerPreviewKind,
  normalizeToolResult,
} from "./tools/result-normalizer.js";
export {
  createInMemoryToolRegistry,
  type ToolAdapter,
  type ToolRegistry,
  type ToolRegistryEntry,
  type ToolRegistryListFilter,
} from "./tools/registry.js";
export {
  attachToolResultSummarizer,
  type BuildToolDescriptorArgs,
  buildToolDescriptor,
  getToolResultSummarizer,
  TOOL_RESULT_SUMMARIZER_PROPERTY,
  type ToolAccessMode,
  ToolAccessModeSchema,
  type ToolClass,
  ToolClassSchema,
  type ToolDescriptor,
  type ToolDescriptorMetadata,
  ToolDescriptorSchema,
  type ToolDisplayMetadata,
  ToolDisplayMetadataSchema,
  type ToolEvidenceEntityMention,
  type ToolEvidenceEntityTypeHint,
  type ToolEvidenceSummaryKind,
  type ToolResultEvidenceSummary,
  type ToolResultPolicy,
  ToolResultPolicySchema,
  type ToolResultSummarizer,
  type ToolRuntimeLocation,
  ToolRuntimeLocationSchema,
  type ToolWithResultSummarizer,
} from "./tools/tool-contract.js";
export {
  type ToolCall,
  ToolCallSchema,
  type ToolError,
  type ToolErrorCode,
  ToolErrorCodeSchema,
  type ToolErrorConnection,
  ToolErrorConnectionSchema,
  ToolErrorSchema,
  type ToolResultEnvelope,
  ToolResultEnvelopeSchema,
} from "./tools/tool-call.js";
export {
  type ToolExecutionContext,
  type ToolExecutionContextActor,
} from "./tools/tool-execution-context.js";
export {
  adaptRuntimeTool,
  type DurableAgentRuntimeTool,
  type RuntimeToolAdapterContext,
  type RuntimeToolAdapterOptions,
  type RuntimeToolApprovalDecisionResult,
  type RuntimeToolApprovalGate,
  type RuntimeToolApprovalKind,
  type RuntimeToolEmit,
  type RuntimeToolGateOptions,
  type RuntimeToolNotExecutedResult,
  type RuntimeToolStepIdProvider,
  type RuntimeToolStepRequest,
} from "./tools/runtime-tool-adapter.js";

// === Legacy tool runtime (the runner + stream emitter the adapter composes) =
export { runTool } from "./tools/legacy-runtime/runner.js";
export {
  buildEmit,
  CollectingEmitter,
  type EmitFn,
  type StreamEmitter,
} from "./tools/legacy-runtime/stream.js";
export type {
  AnyTool,
  ApprovalDecision,
  FileOperations,
  ProcessOperations,
  ResultRef as LegacyResultRef,
  ResultRefStore as LegacyResultRefStore,
  ResultShape as LegacyResultShape,
  Risk as LegacyRisk,
  StreamEvent as LegacyStreamEvent,
  Tool as LegacyTool,
  ToolCtx as LegacyToolCtx,
  ToolError as LegacyToolError,
  ToolFamily as LegacyToolFamily,
} from "./tools/legacy-runtime/types.js";

// === VFS (protocol types + in-memory composite backend + result-ref types) ==
export {
  createCompositeBackend,
  createNoopVfsBackend,
} from "./vfs/composite-backend.js";
export {
  type EditInput,
  EditInputSchema,
  type GlobInput,
  GlobInputSchema,
  type GlobResult,
  GlobResultSchema,
  type GrepInput,
  GrepInputSchema,
  type GrepResult,
  GrepResultSchema,
  type LsResult,
  LsResultSchema,
  type ReadResult,
  ReadResultSchema,
  type SandboxBackend,
  type SandboxExecuteInput,
  type SandboxExecuteResult,
  type StatResult,
  StatResultSchema,
  VFS_ROOTS,
  type VfsBackend,
  type VfsPath,
  VfsPathSchema,
  type VfsRoot,
  type WriteInput,
  WriteInputSchema,
} from "./vfs/protocol.js";
export {
  createInMemoryResultRefStore,
  type ResultRef,
  type ResultRefCreateArgs,
  type ResultRefMetadataOutput,
  type ResultRefPreviewKind,
  ResultRefPreviewKindSchema,
  type ResultRefPreviewOutput,
  type ResultRefPromotionState,
  ResultRefPromotionStateSchema,
  type ResultRefReadOutput,
  ResultRefRedactionStatusSchema,
  ResultRefSchema,
  type ResultRefStorage,
  ResultRefStorageSchema,
  type ResultRefStore,
} from "./vfs/result-ref-types.js";

// === Result refs (runtime-neutral local-file capability dispatcher + parser) =
export {
  LOCAL_FILE_CAPABILITY_KIND,
  type LocalFileBridgeDispatch,
  type LocalFileCapabilityContext,
  type LocalFileCapabilityDispatcher,
  type LocalFileCapabilityDispatcherOptions,
  createLocalFileCapabilityDispatcher,
  type AgentRuntimeConvexCall,
} from "./result-refs/local-file-capability-dispatcher.js";
export {
  type LocalFileReadResult,
  type LocalFileStatResult,
  makeCodedError,
  parseLocalFileReadResult,
  requireRecord,
  requireString,
} from "./result-refs/local-file-read.js";

// === Projection (in-memory queue port + commit-boundary mechanics) ==========
export {
  createInMemoryProjectionQueue,
  type ProjectionFlushHandler,
  type ProjectionFlushOptions,
  type ProjectionFlushResult,
  type ProjectionItemKind,
  ProjectionItemKindSchema,
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
  type ProjectionQueuePort,
} from "./projection/projection-queue.js";
export {
  type CommitBatchPart,
  CommitBatchPartSchema,
  type CommitBatchPayload,
  CommitBatchPayloadSchema,
  type CommitBoundaryContext,
  type CommitBoundaryReason,
  CommitBoundaryReasonSchema,
  type CommitBoundaryTracker,
  type CreateCommitBoundaryTrackerOptions,
  commitBatchIdempotencyKey,
  createCommitBoundaryTracker,
} from "./projection/commit-boundary.js";
