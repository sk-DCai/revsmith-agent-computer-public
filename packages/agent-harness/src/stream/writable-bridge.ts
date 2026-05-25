// pipeDurableAgentStreamToLedger wires a DurableAgent.stream() writable into
// the harness event ledger without losing UI fidelity.
//
// Ordering contract: persisted events are appended to the local ledger before
// the upstream UIMessageChunk is forwarded to `downstream`. This keeps the
// UI/projection stream replayable after a process crash.
//
// Why a TransformStream (vs a manual WritableStream shim): TransformStream
// composes naturally with `pipeTo()`/`pipeThrough()` and keeps backpressure
// semantics aligned with the rest of the workflow stream pipeline. The
// transform's writable side is what callers hand to DurableAgent.stream().
// We do not use `pipeThrough()` here because the downstream sink is supplied
// externally and we need to coordinate per-chunk side effects.

import { type Result, err, ok } from "neverthrow";
import type { UIMessageChunk } from "ai";
import { appendRunEvent } from "../events/append-run-event.js";
import type {
  AgentRunEventSource,
} from "../events/event-envelope.js";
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

export function pipeDurableAgentStreamToLedger(
  args: PipeDurableAgentStreamToLedgerArgs,
): PipeDurableAgentStreamToLedgerResult {
  const downstreamWriter = args.downstream.getWriter();
  let firstLedgerError: HarnessError | null = null;

  const recordLedger = async (chunk: UIMessageChunk): Promise<void> => {
    const adapted = adaptAiSdkUiChunk(chunk);
    if (adapted.isErr()) {
      if (firstLedgerError === null) {
        firstLedgerError = adapted.error;
      }
      return;
    }
    for (const timelineEvent of adapted.value) {
      if (args.onTimelineEvent !== undefined) {
        try {
          args.onTimelineEvent(timelineEvent);
        } catch (callbackError: unknown) {
          if (firstLedgerError === null) {
            firstLedgerError = toHarnessError(callbackError);
          }
        }
      }
      const data = timelineToAgentEvents(timelineEvent);
      if (data === null) {
        continue;
      }
      const appended = await appendRunEvent({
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
      if (appended.isErr() && firstLedgerError === null) {
        firstLedgerError = appended.error;
      }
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
