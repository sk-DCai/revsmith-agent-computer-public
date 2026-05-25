// Pure adapter from AI SDK `UIMessageChunk` to the harness-level TimelineEvent
// union. No I/O, no logging, no side effects.
//
// The set of UIMessageChunk kinds is taken from the installed `ai@6.0.188`
// type declarations (apps/web/node_modules/ai/dist/index.d.ts ~L2075 onward).
// The enumeration below MUST match that surface; any kind we cannot map
// returns an `err(vendor_error)` so missed kinds surface loudly rather than
// silently dropping content.
//
// Mapping table (TimelineEvent kind -> AgentRunEventType, owned here):
//   text.delta             -> message.updated  (one model.chunk per text-delta is also reasonable;
//                                                  the writable-bridge currently maps to model.chunk
//                                                  because text-delta is per-frame content, not a
//                                                  whole-message revision. See timelineToAgentEvents.)
//   text.completed         -> (no AgentRunEvent emitted; message.created is owned by orchestrator)
//   reasoning.delta        -> model.chunk (kind="reasoning")
//   tool-call.delta        -> (no AgentRunEvent; covered by tool.started on input-available)
//   tool-call.started      -> tool.started
//   tool-output.delta      -> tool.output
//   tool-output.completed  -> tool.completed
//   tool-output.failed     -> tool.failed
//   finish                 -> model.completed
//   error                  -> (no AgentRunEvent here; run.failed is owned by orchestrator)

import { type Result, err, ok } from "neverthrow";
import type { UIMessageChunk } from "ai";
import { toHarnessError } from "../runtime/errors.js";
import type { HarnessError } from "../runtime/errors.js";
import { redactTextForDisplay, redactValueForDisplay } from "../runtime/redaction.js";
import type { TimelineEvent } from "./timeline-event.js";

// Bound preview text on stream-side so we don't push unbounded tool output
// into ledger events. Aligned with PreviewStringSchema (256) in event-types.ts.
const PREVIEW_MAX_LEN = 256;

function clipPreview(value: string): string {
  const redacted = redactTextForDisplay(value, PREVIEW_MAX_LEN);
  return redacted.length > PREVIEW_MAX_LEN
    ? redacted.slice(0, PREVIEW_MAX_LEN)
    : redacted;
}

function stringifyForPreview(value: unknown): string {
  if (typeof value === "string") {
    return clipPreview(value);
  }
  try {
    return clipPreview(JSON.stringify(redactValueForDisplay(value)) ?? "");
  } catch {
    return "";
  }
}

export function adaptAiSdkUiChunk(
  chunk: UIMessageChunk,
): Result<readonly TimelineEvent[], HarnessError> {
  // The AI SDK 6 UIMessageChunk union is large; we enumerate every kind that
  // exists in `ai@6.0.188`. New kinds added by the vendor will fall through
  // to the default branch and produce a vendor_error.
  switch (chunk.type) {
    case "text-start": {
      // Pure state marker - no TimelineEvent. The harness emits
      // `message.created` from the orchestrator on the first text-start;
      // doing nothing here keeps adaptation single-purpose.
      return ok([]);
    }
    case "text-delta": {
      return ok([
        {
          kind: "text.delta",
          messageId: chunk.id,
          text: chunk.delta,
        },
      ]);
    }
    case "text-end": {
      return ok([
        {
          kind: "text.completed",
          messageId: chunk.id,
        },
      ]);
    }
    case "reasoning-start": {
      return ok([]);
    }
    case "reasoning-delta": {
      return ok([
        {
          kind: "reasoning.delta",
          messageId: chunk.id,
          text: chunk.delta,
        },
      ]);
    }
    case "reasoning-end": {
      return ok([]);
    }
    case "tool-input-start": {
      return ok([
        {
          kind: "tool-call.delta",
          toolCallId: chunk.toolCallId,
          toolName: chunk.toolName,
          argsDelta: undefined,
        },
      ]);
    }
    case "tool-input-delta": {
      return ok([
        {
          kind: "tool-call.delta",
          toolCallId: chunk.toolCallId,
          // toolName is not present on `tool-input-delta`; we surface an empty
          // string so the TimelineEvent shape stays uniform. Consumers that
          // need the name correlate via toolCallId from the prior
          // `tool-call.started` event.
          toolName: "",
          argsDelta: chunk.inputTextDelta,
        },
      ]);
    }
    case "tool-input-available": {
      return ok([
        {
          kind: "tool-call.started",
          toolCallId: chunk.toolCallId,
          toolName: chunk.toolName,
          argsRedacted: redactValueForDisplay(chunk.input),
        },
      ]);
    }
    case "tool-input-error": {
      return ok([
        {
          kind: "tool-output.failed",
          toolCallId: chunk.toolCallId,
          code: "tool_input_error",
          message: redactTextForDisplay(chunk.errorText),
        },
      ]);
    }
    case "tool-output-available": {
      const events: TimelineEvent[] = [];
      // `preliminary=true` indicates a streaming partial; treat as delta.
      if (chunk.preliminary === true) {
        events.push({
          kind: "tool-output.delta",
          toolCallId: chunk.toolCallId,
          previewKind: typeof chunk.output === "string" ? "text" : "struct",
          preview: stringifyForPreview(chunk.output),
        });
      } else {
        events.push({
          kind: "tool-output.delta",
          toolCallId: chunk.toolCallId,
          previewKind: typeof chunk.output === "string" ? "text" : "struct",
          preview: stringifyForPreview(chunk.output),
        });
        events.push({
          kind: "tool-output.completed",
          toolCallId: chunk.toolCallId,
          resultRefIds: [],
        });
      }
      return ok(events);
    }
    case "tool-output-error": {
      return ok([
        {
          kind: "tool-output.failed",
          toolCallId: chunk.toolCallId,
          code: "tool_output_error",
          message: redactTextForDisplay(chunk.errorText),
        },
      ]);
    }
    case "tool-output-denied": {
      return ok([
        {
          kind: "tool-output.failed",
          toolCallId: chunk.toolCallId,
          code: "tool_output_denied",
          message: "tool output denied",
        },
      ]);
    }
    case "tool-approval-request": {
      // Approval requests are emitted as harness interrupts at a higher layer;
      // no TimelineEvent here keeps the adapter pure and avoids duplicating
      // the approval lifecycle in two channels.
      return ok([]);
    }
    case "source-url":
    case "source-document":
    case "file": {
      // Source/file chunks are surfaced verbatim downstream but do not map to
      // any harness AgentRunEvent in Phase 04. Phase 08 (projection edge)
      // will wire these into artifact events.
      return ok([]);
    }
    case "start-step":
    case "finish-step":
    case "start": {
      // Step/start boundaries are handled at the orchestrator level.
      return ok([]);
    }
    case "finish": {
      return ok([
        {
          kind: "finish",
          reason: chunk.finishReason ?? "unknown",
        },
      ]);
    }
    case "abort": {
      return ok([
        {
          kind: "error",
          error: {
            kind: "cancelled",
            reason: chunk.reason ?? "aborted",
          },
        },
      ]);
    }
    case "error": {
      return ok([
        {
          kind: "error",
          error: toHarnessError({
            kind: "vendor_error",
            vendor: "ai_sdk",
            message: redactTextForDisplay(chunk.errorText),
          }),
        },
      ]);
    }
    case "message-metadata": {
      // Metadata flows downstream but produces no TimelineEvent.
      return ok([]);
    }
    default: {
      // `data-*` is a templated branch of the UIMessageChunk union; assert
      // that here. Anything else is an unknown kind we should surface.
      const unknownChunk = chunk as { type?: unknown };
      if (
        typeof unknownChunk.type === "string" &&
        unknownChunk.type.startsWith("data-")
      ) {
        return ok([]);
      }
      return err(
        toHarnessError({
          kind: "vendor_error",
          vendor: "ai_sdk",
          message: `unknown UIMessageChunk kind: ${String(unknownChunk.type)}`,
        }),
      );
    }
  }
}
