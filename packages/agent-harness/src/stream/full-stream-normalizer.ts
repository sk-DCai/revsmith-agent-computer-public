// AI SDK `fullStream` -> canonical RevSmith step-ledger part normalizer.
//
// WHY A SEPARATE NORMALIZER FROM `ai-sdk-stream.ts`:
//   `adaptAiSdkUiChunk` (ai-sdk-stream.ts) maps the AI SDK *UIMessageChunk*
//   view (`result.toUIMessageStream()`) into the in-flight `TimelineEvent`
//   overlay union — the live render/projection path. This module maps the
//   complementary AI SDK *fullStream* view (`TextStreamPart`, the
//   `streamText()`/`ToolLoopAgent.stream()` `fullStream` iterator) into the
//   DURABLE step-ledger part shape (`StepLedgerPart`, mirroring the
//   `agentRunStepParts.kind` set in the Convex durability spine). The two views
//   carry different information: only `fullStream` exposes the step boundaries
//   `start-step`/`finish-step` (with `finishReason`/`usage`/`providerMetadata`)
//   the durable resume cursor depends on, and only `fullStream` reliably emits
//   the provider-executed `tool-call`/`tool-result` parts that become tool
//   intents/results in the ledger. The UIMessageChunk overlay is byte-bounded
//   previews; the step ledger is the resume + idempotency TRUTH. They are NOT
//   the same vocabulary, so this is a complementary producer, NOT a duplicate
//   of `adaptAiSdkUiChunk`.
//
// SEQUENCING (load-bearing): one AI SDK step may contain MULTIPLE
// provider-executed tool calls (especially Codex). The durable ledger MUST
// sequence the parts inside a step rather than assume one tool call per step.
// This normalizer is therefore STATEFUL: it carries a per-step monotonically
// increasing `partSeq` and a per-run `stepSeq` that advances on each
// `start-step`. Every part emitted by `accept()` carries its `(stepSeq,
// partSeq)` so the host adapter can write idempotent `agentRunStepParts` rows
// by their natural key.
//
// SDK WRAPPER BOUNDARIES: the AI SDK `fullStream` wrapper synthesizes `start`,
// `start-step`, and `finish-step` on top of the provider stream parts (the
// Codex provider does NOT emit those three; see the durability plan
// "Runtime Stream Normalization"). We bind to the `fullStream` view and treat
// `start-step`/`finish-step` as the authoritative step-boundary markers.
//
// PURITY: no I/O, no logging. `accept(part)` returns the ordered parts that the
// part produced (often zero — pure-marker parts like `start`/`text-start`).
// The caller (the host adapter `streamSink`/`stepLedger` ports) persists them.

import type {
  FinishReason,
  LanguageModelUsage,
  ProviderMetadata,
  TextStreamPart,
  ToolSet,
} from "ai";
import { redactTextForDisplay, redactValueForDisplay } from "../runtime/redaction.js";
import {
  type StepLedgerPart,
  type StepLedgerUsage,
  STEP_PART_PREVIEW_MAX_LEN,
} from "./step-ledger-part.js";

function clipPreview(value: string): string {
  const redacted = redactTextForDisplay(value, STEP_PART_PREVIEW_MAX_LEN);
  return redacted.length > STEP_PART_PREVIEW_MAX_LEN
    ? redacted.slice(0, STEP_PART_PREVIEW_MAX_LEN)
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

// Map the AI SDK `LanguageModelUsage` (every field `number | undefined`) onto
// the bounded, optional `StepLedgerUsage` the step-finished part persists.
function normalizeUsage(
  usage: LanguageModelUsage | undefined,
): StepLedgerUsage | undefined {
  if (usage === undefined) {
    return undefined;
  }
  const out: { inputTokens?: number; outputTokens?: number; totalTokens?: number } = {};
  if (typeof usage.inputTokens === "number") {
    out.inputTokens = usage.inputTokens;
  }
  if (typeof usage.outputTokens === "number") {
    out.outputTokens = usage.outputTokens;
  }
  if (typeof usage.totalTokens === "number") {
    out.totalTokens = usage.totalTokens;
  }
  return out;
}

// ProviderMetadata is an opaque `Record<string, Record<string, JSONValue>>`.
// We persist it verbatim (the ledger reads it back opaquely on resume; it
// carries Codex `{ threadId, turnId, toolExecutionStats }`). Returns undefined
// when absent so the optional field stays absent.
function normalizeProviderMetadata(
  metadata: ProviderMetadata | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (metadata === undefined) {
    return undefined;
  }
  return metadata as Readonly<Record<string, unknown>>;
}

/**
 * Stateful normalizer from the AI SDK `fullStream` (`TextStreamPart`) view into
 * the canonical RevSmith `StepLedgerPart` sequence.
 *
 * Construct one per run. Feed every `fullStream` part to `accept()` in arrival
 * order; it returns the ordered `StepLedgerPart`s that part produced (possibly
 * empty). Parts are stamped with `(stepSeq, partSeq)` so the host adapter can
 * write idempotent `agentRunStepParts` rows by natural key, preserving order
 * even when a single step contains multiple tool calls.
 */
export interface FullStreamNormalizer<TOOLS extends ToolSet = ToolSet> {
  accept(part: TextStreamPart<TOOLS>): readonly StepLedgerPart[];
  /** The stepSeq the normalizer is currently sequencing parts into. */
  currentStepSeq(): number;
}

interface NormalizerOptions {
  /**
   * First stepSeq to emit. Defaults to 0. A resuming host adapter passes
   * `lastFinishedStepSeq + 1` so replayed parts land on the correct step.
   */
  readonly initialStepSeq?: number;
}

export function createFullStreamNormalizer<TOOLS extends ToolSet = ToolSet>(
  options: NormalizerOptions = {},
): FullStreamNormalizer<TOOLS> {
  // `stepSeq` starts one BEFORE the first step so the first `start-step`
  // advances it to `initialStepSeq`. The AI SDK emits `start-step` at the head
  // of every step, so parts always land on an opened step.
  const initialStepSeq = options.initialStepSeq ?? 0;
  let stepSeq = initialStepSeq - 1;
  let partSeq = 0;
  // True once a `start-step` has opened a step. Provider parts that arrive
  // before the first `start-step` (defensive: should not happen on the SDK
  // wrapper view) open step `initialStepSeq` implicitly so nothing is dropped.
  let stepOpen = false;

  function ensureStepOpen(): void {
    if (!stepOpen) {
      stepSeq += 1;
      partSeq = 0;
      stepOpen = true;
    }
  }

  function nextPartSeq(): number {
    const seq = partSeq;
    partSeq += 1;
    return seq;
  }

  function emit(
    kind: StepLedgerPart["kind"],
    fields: Omit<StepLedgerPart, "kind" | "stepSeq" | "partSeq">,
  ): StepLedgerPart {
    ensureStepOpen();
    return {
      kind,
      stepSeq,
      partSeq: nextPartSeq(),
      ...fields,
    } as StepLedgerPart;
  }

  return {
    currentStepSeq(): number {
      return stepSeq;
    },
    accept(part: TextStreamPart<TOOLS>): readonly StepLedgerPart[] {
      switch (part.type) {
        // --- SDK-synthesized step boundaries -------------------------------
        case "start": {
          // Run/turn start marker (no provider data). The host adapter owns the
          // `run.started`/lease acquisition; nothing durable here.
          return [];
        }
        case "start-step": {
          // Open a new step. The `start-step` part itself produces no ledger
          // part — it advances the (stepSeq, partSeq) counters so the first
          // real part of the step lands at partSeq 0.
          stepSeq += 1;
          partSeq = 0;
          stepOpen = true;
          return [];
        }
        case "finish-step": {
          // The durable resume cursor. Carries finishReason + usage +
          // providerMetadata. Closing a step resets `stepOpen` so the NEXT
          // `start-step` opens a fresh step.
          const out = emit("step_finished", {
            finishReason: part.finishReason,
            usage: normalizeUsage(part.usage),
            providerMetadata: normalizeProviderMetadata(part.providerMetadata),
          });
          stepOpen = false;
          return [out];
        }

        // --- text / reasoning live-overlay deltas --------------------------
        case "text-start":
        case "text-end":
        case "reasoning-start":
        case "reasoning-end": {
          // Pure markers — no durable part (mirrors `adaptAiSdkUiChunk`).
          return [];
        }
        case "text-delta": {
          return [
            emit("model_delta", {
              messageId: part.id,
              preview: clipPreview(part.text),
            }),
          ];
        }
        case "reasoning-delta": {
          return [
            emit("reasoning_delta", {
              messageId: part.id,
              preview: clipPreview(part.text),
            }),
          ];
        }

        // --- tool input streaming (covered by tool-call intent) ------------
        case "tool-input-start":
        case "tool-input-delta":
        case "tool-input-end": {
          // The streaming-args parts are live-overlay only; the durable
          // `tool_intent` is produced from the resolved `tool-call` part below
          // (which carries the full input). Matches the UIMessageChunk path,
          // where `tool-input-*` does not persist a ledger event.
          return [];
        }

        // --- tool intent ---------------------------------------------------
        case "tool-call": {
          return [
            emit("tool_intent", {
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              argsRedacted: redactValueForDisplay(part.input),
              providerExecuted: part.providerExecuted === true,
              dynamic: part.dynamic === true,
            }),
          ];
        }

        // --- approval ------------------------------------------------------
        case "tool-approval-request": {
          // Codex emits the JSON-RPC callback FIRST then this stream part (see
          // durability plan Live Probe). The host adapter persists the durable
          // approval row INSIDE the `serverRequests` handler; this stream part
          // is the in-band marker that an approval is pending for the wrapped
          // tool call. `approvalId === itemId === toolCallId` for Codex.
          return [
            emit("approval_requested", {
              approvalId: part.approvalId,
              toolCallId: part.toolCall.toolCallId,
              toolName: part.toolCall.toolName,
            }),
          ];
        }

        // --- tool output / completion / failure ----------------------------
        case "tool-result": {
          const previewKind: "text" | "struct" =
            typeof part.output === "string" ? "text" : "struct";
          const output = emit("tool_output", {
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            previewKind,
            preview: stringifyForPreview(part.output),
          });
          // `preliminary` = streaming partial output; emit only the output
          // delta, not a completion. A non-preliminary result also completes
          // the call.
          if (part.preliminary === true) {
            return [output];
          }
          const completed = emit("tool_completed", {
            toolCallId: part.toolCallId,
            toolName: part.toolName,
          });
          return [output, completed];
        }
        case "tool-error": {
          return [
            emit("tool_failed", {
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              code: "tool_error",
              message: redactTextForDisplay(
                part.error instanceof Error
                  ? part.error.message
                  : String(part.error),
              ),
            }),
          ];
        }
        case "tool-output-denied": {
          return [
            emit("tool_failed", {
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              code: "tool_output_denied",
              message: "tool output denied",
            }),
          ];
        }

        // --- non-ledger parts ----------------------------------------------
        case "source":
        case "file":
        case "raw": {
          // Source/file/raw parts have no durable step-ledger mapping in this
          // slice (Phase 08 projection edge wires artifacts/files). The
          // finalized message projection is owned by the host adapter, not
          // synthesized here.
          return [];
        }
        case "abort": {
          // Cancellation is surfaced as a run-level interrupt by the host
          // adapter (lease release + `run.cancelled`); no step part here.
          return [];
        }
        case "error": {
          // Stream-level error is a run-level failure owned by the host
          // adapter (`run.failed`); it is not a step part.
          return [];
        }
        case "finish": {
          // Run/turn-level finish (`totalUsage`). The per-step usage lives on
          // `finish-step`; the run total is consumed by the host adapter for
          // billing. No durable step part.
          return [];
        }
        default: {
          // Exhaustiveness guard: every `TextStreamPart` member is handled
          // above. A new vendor part kind compiles to `never` here and is
          // ignored (the host adapter's UIMessageChunk overlay still surfaces
          // unknown kinds loudly via `adaptAiSdkUiChunk`).
          const _exhaustive: never = part;
          void _exhaustive;
          return [];
        }
      }
    },
  };
}
