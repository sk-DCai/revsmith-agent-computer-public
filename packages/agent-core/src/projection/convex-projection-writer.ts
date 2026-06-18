// Phase 14: wire from desktop agent-host / server-host / Convex action ctx.
//
// Phase 08 Chunk 5: default `ConvexProjectionWriter` impl (DP-08-c).
//
// `createConvexProjectionWriter` is a thin factory that adapts a Convex
// `MutationCtx`/`ActionCtx.runMutation` function into the
// `ConvexProjectionWriter` port. agent-core does not import the Convex
// `MutationCtx` type directly (it leaks action-host concerns into the
// product-light core); instead we accept a narrowly-typed `runMutation`
// function the caller obtains from their Convex action.
//
// Family routing rules (target mutations under `packages/convex/convex/`):
//
//   message_timeline     → internal.messages.internalAppend
//                          (requires `conversationId`, `employeeId`, `content`,
//                          `role`. The harness MessageCreated payload does
//                          NOT carry `content`, so the projector skips when
//                          the mapper returns null. When the mapper produces
//                          input, we synthesize a minimal text body keyed on
//                          the IdempotencyKey via `requestId`.)
//
//   task_or_project      → internal.tasks.internalUpdateProjection
//                          (status transitions; idempotency via
//                          `runtimeRequestId`)
//
//   artifact_metadata    → internal.artifacts.internalCreatePreview /
//                          internalUpdateStreaming / internalComplete
//                          (chosen by input.status)
//
//   result_ref_metadata  → internal.resultRefs.internalCreateMetadata
//                          (only for `result-ref.created`;
//                          `result-ref.promoted` is a no-op write — see
//                          Risks block in the mapper file)
//
//   approval_or_interrupt → internal.approvals.internalRequestFromWorkflow
//                           / internalResolve (chosen by input.eventType;
//                           interrupt.* events are no-ops here)
//
//   audit_event          → no Convex target today (audit.ts does not
//                          accept run.* action literals) — writer returns
//                          ok(undefined). Surfaced in Risks.
//
//   delivery_outbox      → internal.outbox.internalEnqueue
//
// All writes pass the `IdempotencyKey` as the dedup key the underlying
// Convex mutation expects (`requestId` for messages/outbox, `reqId` for
// tasks, none for resultRefs/audit). When a mutation does not accept any
// dedup field, the writer relies on Convex's own row-level checks; repeats
// produce `not_found` or `validation` and are dropped from retry.

import type { ArtifactDraft } from "../artifact-promotion/artifact-draft.js";
import { err, ok, type Result } from "../shared/result.js";
import type { PromotedTaskDraft } from "../task-promotion/promoted-task-draft.js";
import type {
  ApprovalOrInterruptInput,
  ArtifactMetadataInput,
  AuditEventInput,
  DeliveryOutboxInput,
  MemoryMutationInput,
  MessageTimelineInput,
  ResultRefMetadataInput,
  TaskOrProjectInput,
} from "./event-mappers/family-inputs.js";
import {
  type ProjectionError,
  toProjectionError,
} from "./projection-error.js";
import type {
  ConvexProjectionWriter,
  IdempotencyKey,
} from "./projection-writer-port.js";

// We can't statically depend on Convex's exact `FunctionReference` /
// `MutationCtx` types from agent-core without re-exposing them through the
// `@revsmith/convex` public surface. Narrow to the shape we actually call.
// Mirrors `MutationCtx.runMutation` and `ActionCtx.runMutation` from
// convex@1.36 (`registration.d.ts`): a 2-arg call (mutation ref, args).
//
// We deliberately keep the args side `unknown` — the Convex side re-validates
// via `v.*` validators at the boundary, and we don't want to leak Convex
// validator types into agent-core.
export type ProjectionRunMutation = (
  mutation: unknown,
  args: unknown,
) => Promise<unknown>;

// The mutation references the writer dispatches to. The caller (the
// app/Convex layer, which already depends on `@revsmith/convex`) sources these
// from the generated `internal.*` API and forwards them as opaque values.
// agent-core never imports `@revsmith/convex`, so each ref is typed `unknown`
// here — the Convex side re-validates args via `v.*` validators at the boundary,
// and we don't want to leak Convex `FunctionReference` types into agent-core.
//
// Each field names exactly one `internal.<module>.<fn>` the writer calls:
//   messagesInternalPersistBatch        → internal.messages.internalPersistBatch
//   tasksInternalCreateForAgent         → internal.tasks.internalCreateForAgent
//   tasksInternalUpdateProjection       → internal.tasks.internalUpdateProjection
//   artifactsInternalCreatePreview      → internal.artifacts.internalCreatePreview
//   approvalsInternalRequestFromWorkflow→ internal.approvals.internalRequestFromWorkflow
//   outboxInternalEnqueue               → internal.outbox.internalEnqueue
//   memoryInternalCreate                → internal.memory.internalCreate
//   memoryInternalUpdate                → internal.memory.internalUpdate
//   memoryInternalSupersede             → internal.memory.internalSupersede
//   memoryInternalPin                   → internal.memory.internalPin
//   memoryInternalUnpin                 → internal.memory.internalUnpin
//   memoryInternalRemove                → internal.memory.internalRemove
export interface ProjectionMutationRefs {
  readonly messagesInternalPersistBatch: unknown;
  /**
   * Public `messages:persistBatchFromAgent` wrapper. Optional: only the desktop
   * projector supplies it (it drains the message_timeline outbox with a user
   * JWT, which cannot reach the internal mutation). When omitted, the
   * commit-batch drain uses `messagesInternalPersistBatch` (the cloud path).
   */
  readonly messagesPersistBatchFromAgent?: unknown;
  readonly tasksInternalCreateForAgent: unknown;
  readonly tasksInternalUpdateProjection: unknown;
  readonly artifactsInternalCreatePreview: unknown;
  readonly approvalsInternalRequestFromWorkflow: unknown;
  /**
   * Public `approvals:beginGatedToolRequestFromAgent` wrapper. Optional: only
   * the desktop projector supplies it (its streamed-turn gated-tool path needs
   * the `gatedToolRequests` row the in-app card reads). When omitted, an
   * `approval.requested` carrying `toolName` falls back to
   * `approvalsInternalRequestFromWorkflow` (the cloud path).
   */
  readonly approvalsBeginGatedToolRequestFromAgent?: unknown;
  readonly outboxInternalEnqueue: unknown;
  readonly memoryInternalCreate: unknown;
  readonly memoryInternalUpdate: unknown;
  readonly memoryInternalSupersede: unknown;
  readonly memoryInternalPin: unknown;
  readonly memoryInternalUnpin: unknown;
  readonly memoryInternalRemove: unknown;
}

export interface CreateConvexProjectionWriterOptions {
  readonly runMutation: ProjectionRunMutation;
  readonly mutationRefs: ProjectionMutationRefs;
}

async function safeCall(
  runMutation: ProjectionRunMutation,
  mutationRef: unknown,
  args: unknown,
): Promise<Result<void, ProjectionError>> {
  try {
    await runMutation(mutationRef, args);
    return ok(undefined);
  } catch (caught: unknown) {
    return err(toProjectionError(caught));
  }
}

function isPromotedTaskDraft(
  input: TaskOrProjectInput | PromotedTaskDraft,
): input is PromotedTaskDraft {
  return "title" in input && "sourceAgentRunId" in input;
}

function isArtifactDraft(
  input: ArtifactMetadataInput | ArtifactDraft,
): input is ArtifactDraft {
  return "title" in input && "provenance" in input && "sizeBytes" in input;
}

export function createConvexProjectionWriter(
  options: CreateConvexProjectionWriterOptions,
): ConvexProjectionWriter {
  const runMutation = options.runMutation;
  const refs = options.mutationRefs;

  return {
    async writeMessageTimeline(
      input: MessageTimelineInput,
      idempotencyKey: IdempotencyKey,
    ): Promise<Result<void, ProjectionError>> {
      // P2: the real path. A commit-boundary batch carries `agentRunId`,
      // `commitSeq`, and `parts[]` — write it to Convex via
      // `internalPersistBatch`, which is idempotent on `(agentRunId,
      // commitSeq)`. The `idempotencyKey` is `<agentRunId>:<commitSeq>:
      // message_timeline` and is threaded as the batch `requestId` so a retry
      // after a partial flush collapses to a no-op.
      if (
        input.eventType === "commit.batch" ||
        (input.agentRunId !== undefined &&
          input.commitSeq !== undefined &&
          input.parts !== undefined)
      ) {
        if (
          input.agentRunId === undefined ||
          input.commitSeq === undefined ||
          input.parts === undefined
        ) {
          return err({
            kind: "validation",
            message:
              "commit.batch message_timeline requires agentRunId, commitSeq, and parts",
          });
        }
        // Prefer the public wrapper (desktop user-JWT drain); fall back to the
        // internal mutation (cloud path) when no wrapper ref is supplied.
        const persistRef =
          refs.messagesPersistBatchFromAgent ??
          refs.messagesInternalPersistBatch;
        return safeCall(runMutation, persistRef, {
          conversationId: input.conversationId,
          employeeId: input.employeeId,
          orgId: input.orgId,
          agentRunId: input.agentRunId,
          commitSeq: input.commitSeq,
          requestId: idempotencyKey,
          ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
          parts: input.parts.map((part) => ({
            messageId: part.messageId,
            role: part.role,
            kind: part.kind,
            uiParts: part.uiParts,
            ...(part.requestId !== undefined
              ? { requestId: part.requestId }
              : {}),
          })),
        });
      }

      if (input.eventType === "message.updated") {
        // The legacy per-event `message.updated` carries only `revision` — no
        // body. There is no anchor-only projector path; the P2 commit-batch
        // path above is the body-bearing route. Return a terminal validation
        // error so the queue advances (no retry).
        return err({
          kind: "validation",
          message:
            "message.updated cannot be projected without a commit-boundary batch",
        });
      }
      // Legacy anchor-only `message.created` with no batch: nothing to persist.
      // The desktop path always produces a `commit.batch`; this branch only
      // remains so the per-event mapper does not crash the flusher.
      void idempotencyKey;
      return err({
        kind: "validation",
        message:
          "message.created cannot be projected without a commit-boundary batch",
      });
    },

    async writeTaskOrProject(
      input: TaskOrProjectInput | PromotedTaskDraft,
      idempotencyKey: IdempotencyKey,
    ): Promise<Result<void, ProjectionError>> {
      if (isPromotedTaskDraft(input)) {
        if (!input.conversationId) {
          return err({
            kind: "validation",
            message: "promoted task draft requires conversationId",
          });
        }
        return safeCall(runMutation, refs.tasksInternalCreateForAgent, {
          orgId: input.orgId,
          employeeId: input.employeeId,
          conversationId: input.conversationId,
          agentRunId: input.sourceAgentRunId,
          triggerType: input.triggerType,
          triggerMetadata: input.metadata,
          promotionReasons: input.promotionReasons,
          promotionMetadata: {
            sourceAgentRunId: input.sourceAgentRunId,
            ...(input.sourceConversationId !== undefined && {
              sourceConversationId: input.sourceConversationId,
            }),
            ...(input.sourceTodoId !== undefined && {
              sourceTodoId: input.sourceTodoId,
            }),
          },
          title: input.title,
          description: input.description,
          priority: input.priority,
          parentTaskId: input.parentTaskId,
          projectId: input.projectId,
          runtimeRequestId: idempotencyKey,
        });
      }
      if (!input.taskId) return ok(undefined);
      return safeCall(runMutation, refs.tasksInternalUpdateProjection, {
        orgId: input.orgId,
        taskId: input.taskId,
        status: input.status,
        runtimeRequestId: idempotencyKey,
        agentRunId: input.agentRunId ?? null,
        ...(input.errorMessage !== undefined && {
          result: { errorMessage: input.errorMessage },
        }),
      });
    },

    async writeArtifactMetadata(
      input: ArtifactMetadataInput | ArtifactDraft,
      idempotencyKey: IdempotencyKey,
    ): Promise<Result<void, ProjectionError>> {
      if (isArtifactDraft(input)) {
        return safeCall(
          runMutation,
          refs.artifactsInternalCreatePreview,
          {
            orgId: input.orgId,
            employeeId: input.employeeId,
            conversationId: input.conversationId,
            taskId: input.taskId,
            sessionId: input.provenance.agentRunId,
            title: input.title,
            identifier: input.provenance.resultRefId,
            kind: input.kind,
            mediaType: input.mimeType,
            summary: input.summary,
            size: input.sizeBytes,
            metadata: {
              sourceTool: input.sourceTool,
              resultRefId: input.provenance.resultRefId,
              idempotencyKey,
              ...(input.provenance.toolCallId !== undefined && {
                toolCallId: input.provenance.toolCallId,
              }),
            },
          },
        );
      }
      switch (input.status) {
        case "draft":
          // artifact.created — go through internalCreatePreview. The
          // Convex side requires `orgId`, `employeeId`. conversationId is
          // optional. We have no storageRef yet; the artifact row stays in
          // `streaming` status until completion comes through.
          return safeCall(
            runMutation,
            refs.artifactsInternalCreatePreview,
            {
              orgId: input.orgId,
              employeeId: input.employeeId,
              conversationId: input.conversationId,
              kind: input.kind,
              summary: input.summary,
              identifier: input.artifactId,
            },
          );
        case "streaming":
          // artifact.updated — internalUpdateStreaming requires the
          // Convex `Id<"artifacts">`. The harness `artifactId` is the
          // identifier (string). We cannot patch without the row id; the
          // safest path is to no-op and let the actual streaming write
          // path (Phase 13) handle updates. Surfaced in Risks.
          return err({
            kind: "validation",
            message:
              "artifact.updated cannot be projected without Convex artifact id",
          });
        case "complete":
          // Same situation — completing requires the Convex artifact id.
          // No-op; return ok so the queue advances.
          return err({
            kind: "validation",
            message:
              "artifact.completed cannot be projected without Convex artifact id",
          });
        case "failed":
          // No `failed` mutation today; record via audit later.
          return err({
            kind: "validation",
            message: "artifact failed projection has no Convex target",
          });
      }
    },

    async writeResultRefMetadata(
      input: ResultRefMetadataInput,
      _idempotencyKey: IdempotencyKey,
    ): Promise<Result<void, ProjectionError>> {
      if (input.eventType === "result-ref.promoted") {
        // No Convex target for the promotion event itself — the row's
        // `kind` field is set at create time. Return ok so the queue
        // advances; downstream Chunk 7 consumes the event for artifact
        // promotion.
        return err({
          kind: "validation",
          message:
            "result-ref.promoted cannot be projected without promotion target metadata",
        });
      }
      // We cannot synthesize a meaningful `byteLength` / `kind` for
      // resultRefs.internalCreateMetadata from a `result-ref.created`
      // event alone — the harness payload only carries `refId`, `storage`,
      // `previewBytes?`. The Convex mutation is satisfied by zero-byte /
      // tool_metadata defaults, but those rows are mostly useless. Skip
      // the write until Phase 13's local-state store creates the row
      // directly. Returning ok keeps the queue moving.
      void input;
      return err({
        kind: "validation",
        message:
          "result-ref.created cannot be projected without complete metadata",
      });
    },

    async writeApprovalOrInterrupt(
      input: ApprovalOrInterruptInput,
      _idempotencyKey: IdempotencyKey,
    ): Promise<Result<void, ProjectionError>> {
      switch (input.eventType) {
        case "approval.requested": {
          if (!input.hookToken) {
            return err({
              kind: "validation",
              message: "approval.requested requires hookToken",
            });
          }
          // Desktop streamed-turn GATED-TOOL path. When `toolName` is present
          // and the desktop supplied the wrapper ref, route to the public
          // `beginGatedToolRequestFromAgent` mutation — it creates the
          // `gatedToolRequests` row (status `waiting_approval`) + pending
          // approval that the IN-APP Approve/Deny card reads via
          // `listPendingByConversation` WITHOUT requiring a task.
          // `internalRequestFromWorkflow` only creates a taskless approval that
          // the in-app card cannot surface (it indexes by task), so it can't be
          // used here.
          if (
            input.toolName !== undefined &&
            refs.approvalsBeginGatedToolRequestFromAgent !== undefined
          ) {
            return safeCall(
              runMutation,
              refs.approvalsBeginGatedToolRequestFromAgent,
              {
                orgId: input.orgId,
                employeeId: input.employeeId,
                ...(input.conversationId !== undefined
                  ? { conversationId: input.conversationId }
                  : {}),
                ...(input.taskId !== undefined
                  ? { taskId: input.taskId }
                  : {}),
                toolName: input.toolName,
                actionType: input.actionType ?? input.toolName,
                intent: input.approvalRef ?? "approval",
                riskLevel: input.riskLevel ?? "high",
                displayArgs: input.displayArgs ?? input.summary ?? "",
                argsHash: input.argsHash ?? input.interruptId,
                idempotencyKey: input.idempotencyKey ?? input.hookToken,
                hookToken: input.hookToken,
              },
            );
          }
          // C3 (cutover): create the pending approval row in Convex IMMEDIATELY
          // at the suspend commit boundary (contract §4) so a channel worker or
          // another device can surface and answer it. `internalRequestFromWorkflow`
          // creates the `approvals` row AND enqueues the channel card in one
          // mutation. Arg names mirror that mutation's validator exactly
          // (`intent` / `riskLevel` / `displayArgs` / `hookToken`) — NOT a bare
          // `args` object, which the Convex side does not accept.
          return safeCall(
            runMutation,
            refs.approvalsInternalRequestFromWorkflow,
            {
              orgId: input.orgId,
              ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
              ...(input.conversationId !== undefined
                ? { conversationId: input.conversationId }
                : {}),
              employeeId: input.employeeId,
              intent: input.approvalRef ?? "approval",
              ...(input.riskLevel !== undefined
                ? { riskLevel: input.riskLevel }
                : {}),
              displayArgs: input.displayArgs ?? input.summary ?? "",
              hookToken: input.hookToken,
            },
          );
        }
        case "approval.resolved": {
          // `internalResolve` needs `approvalId: Id<"approvals">` and the
          // harness only carries `interruptId`. Without an interrupt→
          // approval id mapping in agent-core scope, we can't safely call
          // the mutation. No-op; surfaced in Risks.
          return err({
            kind: "validation",
            message:
              "approval.resolved cannot be projected without Convex approval id",
          });
        }
        case "interrupt.created":
        case "interrupt.resumed":
          // Interrupt-only lifecycle events have no direct Convex target —
          // the workflow runtime owns hook resumption.
          return err({
            kind: "validation",
            message: `${input.eventType} has no Convex projection target`,
          });
      }
    },

    async writeAuditEvent(
      _input: AuditEventInput,
      _idempotencyKey: IdempotencyKey,
    ): Promise<Result<void, ProjectionError>> {
      // No Convex audit target accepts run.* literals today. See Risks in
      // audit-event-mapper.ts. Return ok so the queue advances.
      return err({
        kind: "validation",
        message: "audit event projection has no Convex target",
      });
    },

    async writeDeliveryOutbox(
      input: DeliveryOutboxInput,
      idempotencyKey: IdempotencyKey,
    ): Promise<Result<void, ProjectionError>> {
      if (input.kind === "approval_card") {
        return safeCall(runMutation, refs.outboxInternalEnqueue, {
          orgId: input.orgId,
          conversationId: input.conversationId,
          kind: "approval_card",
          payload: {
            approvalId: input.approvalId,
            actionToken: input.actionToken,
            intent: input.intent,
            riskLevel: input.riskLevel,
            ...(input.target !== undefined && { target: input.target }),
          },
          requestId: idempotencyKey,
        });
      }
      if (input.markdown === undefined) {
        // No body to deliver. Mapper should have returned null, but be
        // defensive.
        return ok(undefined);
      }
      return safeCall(runMutation, refs.outboxInternalEnqueue, {
        orgId: input.orgId,
        conversationId: input.conversationId,
        kind: "assistant_message",
        payload: {
          markdown: input.markdown,
          ...(input.target !== undefined && { target: input.target }),
        },
        requestId: idempotencyKey,
      });
    },

    // P5 — route a desktop-origin memory edit to the matching internal memory
    // mutation. The Convex side assigns the server `rev` (P3 helper) and the row
    // syncs back DOWN via `memory.listDeltaSince`. Each op maps to one internal
    // mutation; missing required fields produce a terminal `validation` error so
    // the queue advances (no infinite retry on a malformed op).
    async writeMemoryMutation(
      input: MemoryMutationInput,
      idempotencyKey: IdempotencyKey,
    ): Promise<Result<void, ProjectionError>> {
      void idempotencyKey;
      switch (input.op) {
        case "create": {
          if (input.type === undefined || input.modality === undefined || input.content === undefined) {
            return err({
              kind: "validation",
              message: "memory create requires type, modality, and content",
            });
          }
          return safeCall(runMutation, refs.memoryInternalCreate, {
            orgId: input.orgId,
            employeeId: input.employeeId,
            type: input.type,
            content: input.content,
            modality: input.modality,
            writtenBy: input.writtenBy,
            ...(input.entity !== undefined && { entity: input.entity }),
            ...(input.sourceConversationId !== undefined && {
              sourceConversationId: input.sourceConversationId,
            }),
          });
        }
        case "update":
        case "confirm": {
          if (input.memoryId === undefined) {
            return err({
              kind: "validation",
              message: `memory ${input.op} requires memoryId`,
            });
          }
          // `confirm` is an update with no content change (bumps lastConfirmedAt
          // + rev). `update` carries the changed fields.
          return safeCall(runMutation, refs.memoryInternalUpdate, {
            memoryId: input.memoryId,
            writtenBy: input.writtenBy,
            ...(input.content !== undefined && { content: input.content }),
            ...(input.entity !== undefined && { entity: input.entity }),
            ...(input.modality !== undefined && { modality: input.modality }),
            ...(input.isActive !== undefined && { isActive: input.isActive }),
            ...(input.sourceConversationId !== undefined && {
              sourceConversationId: input.sourceConversationId,
            }),
          });
        }
        case "supersede": {
          if (input.memoryId === undefined || input.newContent === undefined) {
            return err({
              kind: "validation",
              message: "memory supersede requires memoryId and newContent",
            });
          }
          return safeCall(runMutation, refs.memoryInternalSupersede, {
            memoryId: input.memoryId,
            writtenBy: input.writtenBy,
            newContent: input.newContent,
            ...(input.sourceConversationId !== undefined && {
              sourceConversationId: input.sourceConversationId,
            }),
          });
        }
        case "pin": {
          if (input.memoryId === undefined) {
            return err({ kind: "validation", message: "memory pin requires memoryId" });
          }
          return safeCall(runMutation, refs.memoryInternalPin, {
            memoryId: input.memoryId,
            writtenBy: input.writtenBy,
          });
        }
        case "unpin": {
          if (input.memoryId === undefined) {
            return err({ kind: "validation", message: "memory unpin requires memoryId" });
          }
          return safeCall(runMutation, refs.memoryInternalUnpin, {
            memoryId: input.memoryId,
            writtenBy: input.writtenBy,
          });
        }
        case "delete": {
          if (input.memoryId === undefined) {
            return err({ kind: "validation", message: "memory delete requires memoryId" });
          }
          return safeCall(runMutation, refs.memoryInternalRemove, {
            memoryId: input.memoryId,
            writtenBy: input.writtenBy,
          });
        }
      }
    },
  };
}
