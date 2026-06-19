import { z } from "zod";

export const agentHostIpcChannels = {
  getStatus: "revsmith:agent-host:get-status",
} as const;

export const agentHostGetStatusRequestSchema = z.undefined();

const agentHostStatusBaseSchema = z.object({
  checkedAt: z.number().int().nonnegative(),
  host: z.literal("revsmith-agent-host"),
  protocolVersion: z.literal(1),
});

export const agentHostStatusSchema = z.discriminatedUnion("state", [
  agentHostStatusBaseSchema.extend({
    pid: z.number().int().positive(),
    ready: z.literal(true),
    startedAt: z.number().int().nonnegative(),
    state: z.literal("ready"),
  }),
  agentHostStatusBaseSchema.extend({
    lastError: z.string().min(1).optional(),
    pid: z.number().int().positive().optional(),
    ready: z.literal(false),
    startedAt: z.number().int().nonnegative().optional(),
    state: z.literal("starting"),
  }),
  agentHostStatusBaseSchema.extend({
    lastError: z.string().min(1).optional(),
    pid: z.number().int().positive().optional(),
    ready: z.literal(false),
    startedAt: z.number().int().nonnegative().optional(),
    state: z.literal("stopped"),
  }),
  agentHostStatusBaseSchema.extend({
    lastError: z.string().min(1),
    pid: z.number().int().positive().optional(),
    ready: z.literal(false),
    startedAt: z.number().int().nonnegative().optional(),
    state: z.literal("error"),
  }),
]);

export const agentHostGetStatusResponseSchema = agentHostStatusSchema;

export const desktopRuntimeConfigRequestSchema = z.undefined();

export const desktopRuntimeConfigSchema = z.object({
  appUrl: z.string().url().optional(),
  appUrlSource: z.union([
    z.literal("REVSMITH_APP_URL"),
    z.literal("APP_URL"),
    z.literal("NEXT_PUBLIC_APP_URL"),
    z.literal("unset"),
  ]),
  convexUrl: z.string().min(1).optional(),
  convexUrlSource: z.union([
    z.literal("REVSMITH_DESKTOP_CONVEX_URL"),
    z.literal("NEXT_PUBLIC_CONVEX_URL"),
    z.literal("unset"),
  ]),
});

export type AgentHostGetStatusRequest = z.infer<
  typeof agentHostGetStatusRequestSchema
>;
export type AgentHostStatus = z.infer<typeof agentHostStatusSchema>;
export type DesktopRuntimeConfig = z.infer<typeof desktopRuntimeConfigSchema>;
export type DesktopRuntimeConfigRequest = z.infer<
  typeof desktopRuntimeConfigRequestSchema
>;

export function parseAgentHostGetStatusRequest(
  value: unknown,
): AgentHostGetStatusRequest {
  return agentHostGetStatusRequestSchema.parse(value);
}

export function parseAgentHostGetStatusResponse(
  value: unknown,
): AgentHostStatus {
  return agentHostGetStatusResponseSchema.parse(value);
}

export function parseDesktopRuntimeConfigRequest(
  value: unknown,
): DesktopRuntimeConfigRequest {
  return desktopRuntimeConfigRequestSchema.parse(value);
}

export function parseDesktopRuntimeConfig(value: unknown): DesktopRuntimeConfig {
  return desktopRuntimeConfigSchema.parse(value);
}

// Phase 14 Chunk 1 — Agent-host IPC schemas (DP-14-a, DP-14-f, DP-14-h).
// Append-only re-exports; existing surface above is byte-stable.

export {
  agentHostIpcMethods,
  MAX_VFS_READ_BYTES,
  workspaceGrantSchema,
  resultRefStorageSchema,
  agentHostStartRunRequestSchema,
  agentHostStartRunResponseSchema,
  agentHostCancelRunRequestSchema,
  agentHostCancelRunResponseSchema,
  agentHostExecuteToolRequestSchema,
  agentHostExecuteToolResponseSchema,
  agentHostResumeApprovedToolRequestSchema,
  agentHostResumeApprovedToolResponseSchema,
  agentHostReadVfsRequestSchema,
  agentHostReadVfsResponseSchema,
  agentHostWriteVfsRequestSchema,
  agentHostWriteVfsResponseSchema,
  agentHostCreateResultRefRequestSchema,
  agentHostCreateResultRefResponseSchema,
  agentHostReadResultRefRequestSchema,
  agentHostReadResultRefResponseSchema,
  agentHostPromoteResultRefRequestSchema,
  agentHostPromoteResultRefResponseSchema,
  agentHostFlushProjectionRequestSchema,
  agentHostFlushProjectionResponseSchema,
  agentHostListLocalMessagesRequestSchema,
  agentHostListLocalMessagesResponseSchema,
  localMessageRowSchema,
  parseAgentHostStartRunRequest,
  parseAgentHostStartRunResponse,
  parseAgentHostCancelRunRequest,
  parseAgentHostCancelRunResponse,
  parseAgentHostExecuteToolRequest,
  parseAgentHostExecuteToolResponse,
  parseAgentHostResumeApprovedToolRequest,
  parseAgentHostResumeApprovedToolResponse,
  parseAgentHostReadVfsRequest,
  parseAgentHostReadVfsResponse,
  parseAgentHostWriteVfsRequest,
  parseAgentHostWriteVfsResponse,
  parseAgentHostCreateResultRefRequest,
  parseAgentHostCreateResultRefResponse,
  parseAgentHostReadResultRefRequest,
  parseAgentHostReadResultRefResponse,
  parseAgentHostPromoteResultRefRequest,
  parseAgentHostPromoteResultRefResponse,
  parseAgentHostFlushProjectionRequest,
  parseAgentHostFlushProjectionResponse,
  parseAgentHostListLocalMessagesRequest,
  parseAgentHostListLocalMessagesResponse,
  type AgentHostIpcMethod,
  type WorkspaceGrant,
  type ResultRefStorage,
  type AgentHostStartRunRequest,
  type AgentHostStartRunRendererRequest,
  type AgentHostStartRunResponse,
  type AgentHostCancelRunRequest,
  type AgentHostCancelRunResponse,
  type AgentHostExecuteToolRequest,
  type AgentHostExecuteToolResponse,
  type AgentHostResumeApprovedToolRequest,
  type AgentHostResumeApprovedToolResponse,
  type AgentHostReadVfsRequest,
  type AgentHostReadVfsResponse,
  type AgentHostWriteVfsRequest,
  type AgentHostWriteVfsResponse,
  type AgentHostCreateResultRefRequest,
  type AgentHostCreateResultRefResponse,
  type AgentHostReadResultRefRequest,
  type AgentHostReadResultRefResponse,
  type AgentHostPromoteResultRefRequest,
  type AgentHostPromoteResultRefResponse,
  type AgentHostFlushProjectionRequest,
  type AgentHostFlushProjectionResponse,
  type AgentHostListLocalMessagesRequest,
  type AgentHostListLocalMessagesResponse,
  type LocalMessageRowDto,
} from "./agent-host-ipc.js";

export {
  agentHostResponseLineSchema,
  agentHostStreamEventLineSchema,
  agentHostLineSchema,
  parseAgentHostLine,
  parseAgentHostResponseLine,
  parseAgentHostStreamEventLine,
  type AgentHostLine,
  type AgentHostResponseLine,
  type AgentHostStreamEventLine,
} from "./agent-host-stream.js";

export {
  agentHostUpdateGrantsRequestSchema,
  agentHostUpdateGrantsResponseSchema,
  agentHostShutdownRequestSchema,
  agentHostShutdownResponseSchema,
  agentHostCheckpointSnapshotRequestSchema,
  agentHostCheckpointSnapshotResponseSchema,
  agentHostPushConvexConfigRequestSchema,
  agentHostPushConvexConfigResponseSchema,
  agentHostPushApprovalKeyRequestSchema,
  agentHostPushApprovalKeyResponseSchema,
  parseAgentHostUpdateGrantsRequest,
  parseAgentHostUpdateGrantsResponse,
  parseAgentHostShutdownRequest,
  parseAgentHostShutdownResponse,
  parseAgentHostCheckpointSnapshotRequest,
  parseAgentHostCheckpointSnapshotResponse,
  parseAgentHostPushConvexConfigRequest,
  parseAgentHostPushConvexConfigResponse,
  parseAgentHostPushApprovalKeyRequest,
  parseAgentHostPushApprovalKeyResponse,
  type AgentHostUpdateGrantsRequest,
  type AgentHostUpdateGrantsResponse,
  type AgentHostShutdownRequest,
  type AgentHostShutdownResponse,
  type AgentHostCheckpointSnapshotRequest,
  type AgentHostCheckpointSnapshotResponse,
  type AgentHostPushConvexConfigRequest,
  type AgentHostPushConvexConfigResponse,
  type AgentHostPushApprovalKeyRequest,
  type AgentHostPushApprovalKeyResponse,
} from "./agent-host-control.js";

// Legacy tool-descriptor + runtime-location schemas re-homed from
// `@revsmith/tool-types` per `docs/contracts/deletion-inventory.md` row 20
// (Phase 16 M1, re-home only). These are protocol/discovery shapes; the legacy
// tool-types package re-exports them from here until it is deleted in M2.
export {
  runtimeLocationSchema,
  runtimeLocationValues,
} from "./legacy-tool-runtime-location.js";
export type {
  RuntimeLocation,
  RuntimeLocationPolicy,
} from "./legacy-tool-runtime-location.js";
export type {
  ToolApprovalDescriptor,
  ToolAvailabilityDescriptor,
  ToolCapabilityCategory,
  ToolDescriptor,
  ToolDisplayDescriptor,
  ToolIODescriptor,
  ToolPrivacyClassification,
  ToolPrivacyDescriptor,
  ToolResultPolicyDescriptor,
  ToolResultVisibility,
  ToolTaskUpdatesDescriptor,
} from "./legacy-tool-descriptor.js";

// P3 (mutable-entity delta sync) — delta DTO boundary schemas. Convex emits
// these; the desktop pull driver validates them before applying into SQLite
// (contract §5/§6). Derived counters are excluded by construction (`.strict()`
// + `assertNoDerivedCounters`).
export {
  SyncFamilySchema,
  DERIVED_COUNTER_FIELDS,
  TaskDeltaSchema,
  ApprovalDeltaSchema,
  ScheduleDeltaSchema,
  MemoryDeltaSchema,
  GraphDeltaSchema,
  MEMORY_EMBEDDING_DIM,
  MutableDeltaSchema,
  MessageInsertSchema,
  SyncCursorSchema,
  MutableDeltaPageSchema,
  MessageInsertPageSchema,
  assertNoDerivedCounters,
  stripDerivedCounters,
  parseMutableDelta,
  parseMemoryDelta,
  parseGraphDelta,
  parseMutableDeltaPage,
  parseMessageInsert,
  parseMessageInsertPage,
  parseSyncCursor,
} from "./sync-delta.js";
export type {
  SyncFamily,
  DerivedCounterField,
  TaskDelta,
  ApprovalDelta,
  ScheduleDelta,
  MemoryDelta,
  GraphDelta,
  MutableDelta,
  MessageInsert,
  SyncCursor,
  MutableDeltaPage,
  MessageInsertPage,
} from "./sync-delta.js";

// W1-L3 (Package Boundary Review, WAVE-0 step 1) — pure zod promotion-class +
// projection-family schemas re-homed DOWN from `@revsmith/agent-harness` to
// kill the bare-barrel VALUE edge (agent-core no longer pulls these through the
// harness barrel that drags `better-sqlite3`/`@workflow/ai`). The harness
// re-exports them so harness-internal importers are unaffected.
export {
  ToolClassSchema,
  ToolAccessModeSchema,
} from "./tool-classification.js";
export type {
  ToolClass,
  ToolAccessMode,
} from "./tool-classification.js";

export {
  AgentRunIdSchema,
  ProjectionItemKindSchema,
  ProjectionQueueItemSchema,
} from "./projection-family.js";
export type {
  AgentRunId,
  ProjectionFlushHandler,
  ProjectionFlushOptions,
  ProjectionFlushResult,
  ProjectionItemKind,
  ProjectionQueuePort,
  ProjectionQueueOk,
  ProjectionQueueErr,
  ProjectionQueueItem,
  ProjectionQueueResult,
} from "./projection-family.js";

export {
  SERVER_RUN_STREAM_PART_TOPIC,
  ServerRunStreamSubscriptionTokenSchema,
  serverRunStreamChannelName,
  type ServerRunStreamSubscriptionToken,
} from "./server-run-stream.js";
export {
  STEP_PART_PREVIEW_MAX_LEN,
  StepLedgerPartKindSchema,
  StepLedgerPartSchema,
  StepLedgerUsageSchema,
  type StepLedgerPart,
  type StepLedgerPartKind,
  type StepLedgerUsage,
} from "./step-ledger-part.js";
export {
  TimelineEventSchema,
  type TimelineEvent,
} from "./timeline-event.js";

// W1b-L5 (Package Boundary Review, WAVE-0 step 1) — the `AgentRunEvent` run /
// timeline event union (envelope + payload group + `{ type, payload }` data
// union + type-tag enum) re-homed DOWN from `@revsmith/agent-harness`
// (`events/event-types.ts` + `events/event-envelope.ts`) so agent-core's
// projection event-mappers consume it from the zod-only leaf instead of the
// harness bare barrel. The `error` field is typed by the neutral, harness-free
// `RunErrorSchema` (see `run-error.ts`), which broke the previous
// `event-types.ts -> HarnessErrorSchema` dependency. The harness re-exports
// every symbol below so harness-internal importers are unaffected.
export {
  CancelReasonSchema,
} from "./cancellation.js";
export type {
  CancelReason,
} from "./cancellation.js";

export {
  AgentRunConfigSchema,
  AgentThreadIdSchema,
} from "./run-config.js";
export type {
  AgentRunActor,
  AgentRunConfig,
  AgentRunModelMetadata,
  AgentRuntimeLocation,
  AgentThreadId,
} from "./run-config.js";

export {
  RunErrorSchema,
} from "./run-error.js";
export type {
  RunError,
} from "./run-error.js";

export {
  AgentRunEventDataSchema,
  AgentRunEventSchema,
  AgentRunEventSourceSchema,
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
} from "./run-event.js";
export type {
  AgentRunEvent,
  AgentRunEventData,
  AgentRunEventSource,
  AgentRunEventType,
} from "./run-event.js";

export {
  HostRunDispatchAckSchema,
  HostRunDispatchSchema,
  parseHostRunDispatch,
  parseHostRunDispatchAck,
} from "./host-dispatch.js";
export type {
  HostRunDispatchAckPayload,
  HostRunDispatchPayload,
} from "./host-dispatch.js";

export {
  AgentRunDispatchEventDataSchema,
  AgentRunResumeEventDataSchema,
  InngestEventName,
  OutboxDeliveryEventDataSchema,
  ScheduleDueSweepEventDataSchema,
  ScheduleFireEventDataSchema,
  agentRunDispatchEventId,
  agentRunResumeEventId,
  outboxDeliveryEventId,
  scheduleFireEventId,
} from "./inngest-events.js";
export type {
  AgentRunDispatchEventData,
  AgentRunResumeEventData,
  OutboxDeliveryEventData,
  ScheduleDueSweepEventData,
  ScheduleFireEventData,
} from "./inngest-events.js";

// === W2-B2 (Package Boundary Review, WAVE-0 step 2) =========================
// Pure compile-time type contracts + pure-zod type-schemas re-homed DOWN from
// `@revsmith/agent-harness` so agent-core consumes the CONTRACTS from the
// zod-only leaf instead of through the harness bare barrel. The RUNTIME
// MECHANICS stay in the harness (a tool's `summarizeResult`, `assembleContext`,
// `spawnSubagent`/`createSubagentRunner`); each harness source file re-exports
// the symbols below so harness-internal importers and the harness barrel stay
// byte-stable.

// `ToolResultEvidenceSummary` + supporting aliases (pure TS types) re-homed
// from `tools/tool-contract.ts`. The `ToolResultSummarizer` function type and
// `TOOL_RESULT_SUMMARIZER_PROPERTY` symbol stay in the harness.
export type {
  ToolEvidenceEntityMention,
  ToolEvidenceEntityTypeHint,
  ToolEvidenceSummaryKind,
  ToolResultEvidenceSummary,
} from "./tool-evidence.js";

// `AssembleContextHooks` (pure TS interface) re-homed from
// `context/assemble-context.ts`. The `assembleContext` mechanics + its zod
// input/result schemas (neverthrow + `HarnessError` coupled) stay in the harness.
export type {
  AssembleContextHooks,
} from "./context-hooks.js";

// Subagent contract type-schemas (pure zod) re-homed from
// `subagents/subagent-types.ts`. `spawnSubagent` / `createSubagentRunner` /
// `buildIsolatedContext` mechanics stay in the harness.
export {
  SubagentResultSchema,
  SubagentRunIdSchema,
  SubagentSpawnInputSchema,
} from "./subagent-contract.js";
export type {
  SubagentResult,
  SubagentRunId,
  SubagentSpawnInput,
} from "./subagent-contract.js";
