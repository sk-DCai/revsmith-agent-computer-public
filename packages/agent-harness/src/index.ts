// Runtime
export {
  type CancelReason,
  CancelReasonSchema,
  type CancellationToken,
  createCancellationToken,
} from "./runtime/cancellation.js";
export {
  type CreateDurableAgentSessionConfig,
  createDurableAgentSession,
  type DurableAgentSession,
} from "./runtime/durable-agent-session.js";
export {
  type CreateToolLoopAgentSessionConfig,
  createToolLoopAgentSession,
  type ToolLoopAgentSession,
} from "./runtime/tool-loop-agent-session.js";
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
export {
  type CreateWorkflowEntrypointOptions,
  createWorkflowEntrypoint,
  type WorkflowEntrypoint,
  type WorkflowEntrypointContext,
} from "./runtime/workflow-entrypoint.js";

// Codex app-server adapter (Wave 3 Lane C3 stream half + Lane C4 approval half:
// the blocking `serverRequests` approval handler and the durable approval
// broker).
export {
  CODEX_APP_SERVER_BASELINE,
  CODEX_APP_SERVER_PROVIDER_KEY,
  type CodexAppServerSeam,
  CodexApprovalBroker,
  type CodexApprovalBrokerClock,
  type CodexApprovalBrokerState,
  type CodexApprovalCorrelation,
  type CodexApprovalCreateArgs,
  type CodexApprovalDecision,
  type CodexApprovalHandlerOptions,
  type CodexApprovalKind,
  type CodexApprovalOutcome,
  type CodexApprovalPersistencePort,
  type CodexApprovalResolveArgs,
  CodexApprovalWaitError,
  type CodexApprovalWaitErrorReason,
  buildCodexAppServerSettings,
  type CodexFinishCorrelation,
  type CodexFullStreamNormalizer,
  createCodexAppServerProvider,
  createCodexApprovalServerRequests,
  createCodexFullStreamNormalizer,
  extractCodexFinishCorrelation,
  extractCodexItemId,
  type SweepOrphanedApprovalsResult,
  sweepOrphanedApprovalsOnBoot,
  type WaitForDecisionOptions,
} from "./runtime/codex/index.js";

// Events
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

// Stream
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
  type PipeUiMessageStreamToLedgerArgs,
  type PipeUiMessageStreamToLedgerResult,
  pipeUiMessageStreamToLedger,
} from "./stream/writable-bridge.js";

// Hooks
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

// Planning
// Note: `TodosUpdatedPayloadSchema` is re-exported above from
// `events/event-types.js` as the canonical name. The planning module exposes
// the same schema under `PlanningTodosUpdatedPayloadSchema` to keep the
// planning import surface self-contained without colliding on re-export
// (mirrors the chunk-4 `HookInterruptCreatedPayloadSchema` convention).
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

// Subagents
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

// Context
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

// Tools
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

// Legacy tool runtime — re-homed from `@revsmith/tool-runtime` per
// `docs/contracts/deletion-inventory.md` row 21 (Phase 16 M1, re-home only).
// The harness now owns the generic tool runner + stream emitter that the
// runtime-tool-adapter composes. tool-runtime is NOT deleted in M1 (its
// `file-mutation-queue` + in-memory helpers still serve `@revsmith/tools-bootstrap`);
// M2 owns its deletion.
export { runTool } from "./tools/legacy-runtime/runner.js";
export {
  buildEmit,
  CollectingEmitter,
  type EmitFn,
  type StreamEmitter,
} from "./tools/legacy-runtime/stream.js";
// Legacy tool-types shapes the adapter + the cloud/desktop registries consume,
// re-homed behind the harness's legacy-runtime surface. `ResultRefStore`,
// `ResultRef`, and `ToolError` are aliased with a `Legacy` prefix here because
// the harness already exports its own modern shapes under those bare names
// (`./vfs/result-ref-types.js`, `./tools/tool-call.js`). The two live
// registries import the legacy `FileOperations`/`ProcessOperations`/`AnyTool`
// (no collision) plus `LegacyResultRefStore` from this surface.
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

// VFS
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
// Note: `ResultRefSchema` here is the result-ref METADATA shape (storage kind,
// preview, redaction, provenance, promotion state) from
// `result-ref-storage-contract.md`. The event-log payload
// `ResultRefCreatedPayloadSchema` re-exported above from `events/event-types`
// is a smaller, distinct shape - do not conflate the two.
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

// Result refs — package-owned read surface (Phase 16 Owner 1). The HMAC-signed
// local-file capability dispatcher + read parser, re-homed off
// `apps/web/src/workflows/_lib/tools/localFile.ts` so the surviving result-refs
// route stops importing `_lib`. Runtime-neutral: the caller injects the
// HMAC `convexCallImpl`; no `workflow`/Electron/Next/app imports.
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

// Local State
export {
  type LocalStatePort,
  type PreviewCachePort,
  type PreviewCachePutArgs,
  type PreviewCacheValue,
  type ReplaySnapshotLoadArgs,
  type ReplaySnapshotPort,
  type ReplaySnapshotSaveArgs,
  type ReplaySnapshotValue,
} from "./local-state/local-state-port.js";

// Local State — messages read model (P1)
export {
  type LocalMessageRole,
  LocalMessageRoleSchema,
  type LocalMessageRow,
  LocalMessageRowSchema,
  type LocalMessageStore,
  type UpsertFinalizedMessageInput,
} from "./local-state/local-message-store.js";
export {
  type CreateSqliteMessageStoreOptions,
  createSqliteMessageStore,
} from "./local-state/sqlite/sqlite-message-store.js";

// Local State — message-pull cursor store (cutover C5: slimmed remnant of the
// former mutable-entity delta sync; only the cursor the insert-only message pull
// needs survives — §5).
export {
  type MessageCursorStore,
  type SetCursorInput,
  type SyncCursorRecord,
  SyncCursorSchema,
  syncCursorScopeKey,
} from "./local-state/sync/message-cursor-store.js";
export {
  type CreateSqliteMessageCursorStoreOptions,
  createSqliteMessageCursorStore,
} from "./local-state/sync/sqlite/sqlite-message-cursor-store.js";

// Local State — SQLite implementations (Phase 05)
export {
  closeSqliteLocalState,
  createRetentionRunnerForSqliteLocalState,
  createSqliteLocalState,
  type SqliteLocalState,
  type SqliteLocalStateOptions,
  SqliteLocalStateOptionsSchema,
} from "./local-state/local-state-port.js";

export { LOCAL_STATE_SCHEMA_VERSION } from "./local-state/sqlite/migrations/index.js";

// Encryption (Phase 05)
export {
  type BodyEncryptionAdapter,
  createAesGcmAdapter,
  createEnvKeyProvider,
  ENCRYPTION_HEADER_VERSION,
  type KeyProvider,
} from "./local-state/encryption.js";

// Retention (Phase 05)
export {
  applyRetention,
  createRetentionRunner,
  DEFAULT_RETENTION_POLICY,
  PREVIEW_CACHE_DEFAULT_TTL_MS,
  PREVIEW_CACHE_MAX_BYTES,
  REPLAY_SNAPSHOTS_KEEP_PER_RUN,
  type RetentionAuditEntry,
  RetentionAuditEntrySchema,
  type RetentionClass,
  RetentionClassSchema,
  type RetentionPolicy,
  RetentionPolicySchema,
  type RetentionRunnerPort,
} from "./local-state/retention.js";

// Projection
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

// Projection — SQLite-backed durable outbox (P2). The desktop path constructs
// this via `createSqliteLocalState`; exported here so the agent-host wiring can
// reference the factory without deep-importing the adapter module.
export {
  type CreateSqliteProjectionQueueOptions,
  createSqliteProjectionQueue,
} from "./local-state/sqlite/sqlite-projection-queue.js";

// Projection — commit-boundary detection + batching (P2). Pure runtime
// mechanics: the desktop agent-host accumulates finalized parts and emits one
// `message_timeline` batch per commit boundary into the SQLite outbox.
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
