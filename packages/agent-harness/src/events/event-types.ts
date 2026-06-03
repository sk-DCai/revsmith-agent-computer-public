// Canonical agent-run event payload schemas and discriminated union on `type`.
//
// W1b-L5 (Package Boundary Review, WAVE-0 step 1): these schemas were re-homed
// DOWN into the zod-only `@revsmith/capability-protocol` leaf
// (`run-event.ts`) so agent-core's projection event-mappers consume them from
// the leaf instead of through the harness bare barrel (which drags
// `better-sqlite3` / `@workflow/ai`). The move broke the previous
// `event-types.ts -> HarnessErrorSchema` dependency: the `error` field of the
// `run.failed` / `projection.failed` payloads is now typed by the neutral,
// harness-free `RunErrorSchema`. `HarnessError` (harness `runtime/errors.ts`)
// is structurally identical to `RunError`, so the harness producers that build
// those payloads from a `HarnessError` value still type-check.
//
// This module re-exports the payload group + `{ type, payload }` data union +
// type-tag enum from the leaf so every harness-internal importer of
// `events/event-types.js` (and the harness barrel) keeps its existing path.
export {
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
} from "@revsmith/capability-protocol";
export type {
  AgentRunEventData,
  AgentRunEventType,
} from "@revsmith/capability-protocol";
