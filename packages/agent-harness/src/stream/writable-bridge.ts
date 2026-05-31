// This module owns BOTH stream directions into the harness event ledger:
//
//   - pipeDurableAgentStreamToLedger  (PUSH): a `DurableAgent.stream({ writable })`
//     pushes UIMessageChunks into the writable this returns. Used by the
//     `@workflow/ai` desktop/cloud path.
//   - pipeUiMessageStreamToLedger     (PULL): a `ToolLoopAgent.stream(...)` returns
//     a `StreamTextResult`; the caller PULLS `result.toUIMessageStream()` and hands
//     the readable here to be drained. Used by the new `ai` ToolLoopAgent path
//     (W3) — Convex-safe, no native/workflow surface.
//
// THE INVERSION IS DIRECTION-ONLY. Both paths run each chunk through the EXACT
// SAME mapping (`adaptAiSdkUiChunk` -> `onTimelineEvent` -> `timelineToAgentEvents`
// -> `appendRunEvent`) via the shared `recordChunkToLedger` helper below, so the
// ledger receives an identical event sequence regardless of stream direction.
//
// Ordering contract (push path): persisted events are appended to the local
// ledger before the upstream UIMessageChunk is forwarded to `downstream`. This
// keeps the UI/projection stream replayable after a process crash.
//
// Why a WritableStream (push path): callers hand its writable side to
// DurableAgent.stream(). We coordinate per-chunk side effects (ledger append
// before downstream forward) which a bare `pipeThrough()` cannot express.

import { type Result, err, ok } from "neverthrow";
import type { UIMessageChunk } from "ai";
import { appendRunEvent } from "../events/append-run-event.js";
import type { AgentRunEventSource } from "../events/event-envelope.js";
import type { SeqAllocator } from "../events/event-seq.js";
import type { AgentRunEventData } from "../events/event-types.js";
import type { LocalEventLedger } from "../events/local-event-ledger.js";
import type { HarnessError } from "../runtime/errors.js";
import { toHarnessError } from "../runtime/errors.js";
import type { AgentRunId, WorkflowRunId } from "../runtime/run-config.js";
import { adaptAiSdkUiChunk } from "./ai-sdk-stream.js";
import type { TimelineEvent } from "./timeline-event.js";

export interface PipeDurableAgentStreamToLedgerArgs {
  readonly agentRunId: AgentRunId;
  readonly source: AgentRunEventSource;
  readonly ledger: LocalEventLedger;
  readonly allocator: SeqAllocator;
  readonly downstream: WritableStream<UIMessageChunk>;
  readonly workflowRunId?: WorkflowRunId;
  readonly onTimelineEvent?: (event: TimelineEvent) => void;
}

export interface PipeDurableAgentStreamToLedgerResult {
  readonly writable: WritableStream<UIMessageChunk>;
  readonly done: Promise<Result<void, HarnessError>>;
}

// Map TimelineEvent kinds onto AgentRunEventData. Returns `null` for kinds
// that have no AgentRunEvent persistence at this layer (e.g. tool-call.delta
// which is fully captured by tool-call.started on tool-input-available).
function timelineToAgentEvents(
  event: TimelineEvent,
): AgentRunEventData | null {
  switch (event.kind) {
    case "text.delta": {
      return {
        type: "model.chunk",
        payload: {
          kind: "text",
          preview: event.text.length > 256 ? event.text.slice(0, 256) : event.text,
        },
      };
    }
    case "reasoning.delta": {
      return {
        type: "model.chunk",
        payload: {
          kind: "reasoning",
          preview: event.text.length > 256 ? event.text.slice(0, 256) : event.text,
        },
      };
    }
    case "text.completed": {
      return null;
    }
    case "tool-call.delta":
    case "tool-call.started":
    case "tool-output.delta":
    case "tool-output.completed":
    case "tool-output.failed": {
      return null;
    }
    case "finish": {
      return {
        type: "model.completed",
        payload: {
          // We don't have modelId here at the chunk boundary; the orchestrator
          // emits a complete `model.completed` with `modelId` separately.
          // Persist the finishReason/tokens we do have so consumers can
          // observe the in-stream finish marker.
          modelId: "unknown",
          ...(event.tokensIn !== undefined ? { tokensIn: event.tokensIn } : {}),
          ...(event.tokensOut !== undefined ? { tokensOut: event.tokensOut } : {}),
          finishReason: event.reason,
        },
      };
    }
    case "error": {
      return null;
    }
  }
}

// Shared per-chunk ledger mapping used by BOTH stream directions. Adapt the
// UIMessageChunk -> TimelineEvent[] (via `adaptAiSdkUiChunk`), invoke the
// optional `onTimelineEvent` callback, map each TimelineEvent -> AgentRunEventData
// (via `timelineToAgentEvents`), and append. Returns the first HarnessError
// encountered (adapter failure, callback throw, or ledger reject) together with
// the number of events appended for this chunk. Keeping this in ONE place is what
// guarantees the push and pull bridges emit identical ledger events.
interface RecordChunkToLedgerArgs {
  readonly chunk: UIMessageChunk;
  readonly agentRunId: AgentRunId;
  readonly source: AgentRunEventSource;
  readonly ledger: LocalEventLedger;
  readonly allocator: SeqAllocator;
  readonly workflowRunId?: WorkflowRunId;
  readonly onTimelineEvent?: (event: TimelineEvent) => void;
}

interface RecordChunkToLedgerResult {
  readonly error: HarnessError | null;
  readonly appended: number;
}

async function recordChunkToLedger(
  args: RecordChunkToLedgerArgs,
): Promise<RecordChunkToLedgerResult> {
  let firstError: HarnessError | null = null;
  let appended = 0;
  const adapted = adaptAiSdkUiChunk(args.chunk);
  if (adapted.isErr()) {
    return { error: adapted.error, appended };
  }
  for (const timelineEvent of adapted.value) {
    if (args.onTimelineEvent !== undefined) {
      try {
        args.onTimelineEvent(timelineEvent);
      } catch (callbackError: unknown) {
        if (firstError === null) {
          firstError = toHarnessError(callbackError);
        }
      }
    }
    const data = timelineToAgentEvents(timelineEvent);
    if (data === null) {
      continue;
    }
    const result = await appendRunEvent({
      ledger: args.ledger,
      allocator: args.allocator,
      source: args.source,
      partial: {
        agentRunId: args.agentRunId,
        ...(args.workflowRunId !== undefined
          ? { workflowRunId: args.workflowRunId }
          : {}),
        data,
      },
    });
    if (result.isErr()) {
      if (firstError === null) {
        firstError = result.error;
      }
    } else {
      appended += 1;
    }
  }
  return { error: firstError, appended };
}

export function pipeDurableAgentStreamToLedger(
  args: PipeDurableAgentStreamToLedgerArgs,
): PipeDurableAgentStreamToLedgerResult {
  const downstreamWriter = args.downstream.getWriter();
  let firstLedgerError: HarnessError | null = null;

  const recordLedger = async (chunk: UIMessageChunk): Promise<void> => {
    const { error } = await recordChunkToLedger({
      chunk,
      agentRunId: args.agentRunId,
      source: args.source,
      ledger: args.ledger,
      allocator: args.allocator,
      ...(args.workflowRunId !== undefined
        ? { workflowRunId: args.workflowRunId }
        : {}),
      ...(args.onTimelineEvent !== undefined
        ? { onTimelineEvent: args.onTimelineEvent }
        : {}),
    });
    if (error !== null && firstLedgerError === null) {
      firstLedgerError = error;
    }
  };

  const writable = new WritableStream<UIMessageChunk>({
    async write(chunk: UIMessageChunk): Promise<void> {
      await recordLedger(chunk);
      if (firstLedgerError !== null) {
        throw firstLedgerError;
      }
      await downstreamWriter.write(chunk);
    },
    async close(): Promise<void> {
      await downstreamWriter.close();
    },
    async abort(reason: unknown): Promise<void> {
      // Propagate cancellation to downstream; do not wait on ledger writes
      // since the run is being torn down.
      try {
        await downstreamWriter.abort(reason);
      } catch {
        // Downstream may already be closed; swallow secondary errors.
      }
    },
  });

  const done: Promise<Result<void, HarnessError>> = (async () => {
    // Wait for the writable to fully close before resolving. The writable
    // close handler awaits ledger work, so we observe ledger errors here.
    // If the writer is aborted, we still return `ok` for the abort path -
    // ledger failures during normal flow surface via firstLedgerError.
    try {
      await downstreamWriter.closed;
    } catch (downstreamError: unknown) {
      return err(toHarnessError(downstreamError));
    }
    if (firstLedgerError !== null) {
      return err(firstLedgerError);
    }
    return ok(undefined);
  })();

  return { writable, done };
}

// === Readable-pull bridge (ToolLoopAgent runtime, W3) ======================

// Mirrors `PipeDurableAgentStreamToLedgerArgs` for the inverted (pull-based)
// runtime. There is NO `downstream`/`writable`: the caller already owns the
// readable (from `ToolLoopAgent.stream(...).toUIMessageStream()`) and hands it
// here to be drained into the ledger. Everything else — agentRunId, source,
// ledger, allocator, workflowRunId, onTimelineEvent — is identical, so both
// runtimes produce the same ledger events.
export interface PipeUiMessageStreamToLedgerArgs {
  readonly agentRunId: AgentRunId;
  readonly source: AgentRunEventSource;
  readonly ledger: LocalEventLedger;
  readonly allocator: SeqAllocator;
  // The readable UI-message stream to consume, typically the result of
  // `result.toUIMessageStream()` from a ToolLoopAgent stream call.
  readonly readable: ReadableStream<UIMessageChunk>;
  readonly workflowRunId?: WorkflowRunId;
  readonly onTimelineEvent?: (event: TimelineEvent) => void;
}

// Mirrors `PipeDurableAgentStreamToLedgerResult` but resolves directly (the
// caller drives the read, so there is no separate `writable` handle): the count
// of ledger events appended, or the first HarnessError encountered.
export type PipeUiMessageStreamToLedgerResult = Result<number, HarnessError>;

// Drains a readable UI-message stream (pull-based) into the run-event ledger.
//
// This is the stream-DIRECTION inverse of `pipeDurableAgentStreamToLedger`: the
// AI SDK owns the stream and we consume it, instead of owning a writable the
// agent pushes into. It reuses the SAME `recordChunkToLedger` mapping
// (`adaptAiSdkUiChunk` + `timelineToAgentEvents` + `appendRunEvent`) UNCHANGED,
// so the ledger receives an identical event sequence regardless of direction.
//
// On the first HarnessError (adapter failure, `onTimelineEvent` throw, or ledger
// reject) the drain stops, cancels the upstream readable, and returns the error
// — matching the push path's "stop forwarding on first ledger error" semantics.
export async function pipeUiMessageStreamToLedger(
  args: PipeUiMessageStreamToLedgerArgs,
): Promise<PipeUiMessageStreamToLedgerResult> {
  let appended = 0;
  const reader = args.readable.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      const { error, appended: chunkAppended } = await recordChunkToLedger({
        chunk: value,
        agentRunId: args.agentRunId,
        source: args.source,
        ledger: args.ledger,
        allocator: args.allocator,
        ...(args.workflowRunId !== undefined
          ? { workflowRunId: args.workflowRunId }
          : {}),
        ...(args.onTimelineEvent !== undefined
          ? { onTimelineEvent: args.onTimelineEvent }
          : {}),
      });
      appended += chunkAppended;
      if (error !== null) {
        try {
          await reader.cancel(error);
        } catch {
          // Upstream may already be closed; swallow secondary errors.
        }
        return err(error);
      }
    }
  } catch (cause: unknown) {
    return err(toHarnessError(cause));
  } finally {
    reader.releaseLock();
  }
  return ok(appended);
}
