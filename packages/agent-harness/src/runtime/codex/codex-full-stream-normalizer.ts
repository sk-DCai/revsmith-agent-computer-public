// Codex `fullStream` -> canonical RevSmith `StepLedgerPart` normalizer
// (Wave 3 Lane C3, stream half).
//
// SIBLING OF `stream/full-stream-normalizer.ts`: that module is the generic AI
// SDK `fullStream` -> `StepLedgerPart` mapper. This module is the Codex-provider
// specialization, bound to the parts the `ai-sdk-provider-codex-cli`
// `codexAppServer` provider emits through `streamText().fullStream`. It REUSES
// the same canonical step-ledger vocabulary B1 landed
// (`stream/step-ledger-part.ts` — the `kind` literals mirror the Convex
// `agentRunStepParts.kind` union EXACTLY; we do NOT invent a parallel one) and
// MIRRORS B1's stateful `(stepSeq, partSeq)` discipline (read that file): a
// per-run `stepSeq` advancing on each AI SDK `start-step`, and a per-step
// monotonic `partSeq` resetting at each step. The difference is what it adds on
// top:
//
//   1. CODEX MULTI-TOOL-PER-STEP SEQUENCING (load-bearing). The live probe saw
//      THREE provider-executed `exec` commands land in ONE AI SDK step
//      (`steps.length === 1`). Every Codex tool part carries
//      `providerExecuted: true` and `dynamic: true`. The ledger MUST sequence
//      the parts WITHIN a step rather than assume one tool call per step — the
//      shared `(stepSeq, partSeq)` discipline gives each tool-call/result pair a
//      distinct, ordered coordinate on the SAME stepSeq.
//
//   2. CODEX CORRELATION IDS kept as provider-correlation fields, never primary
//      identity. The AI SDK `toolCallId` IS the Codex `call_...` id
//      (`approvalId === itemId === toolCallId` for Codex), so `tool_intent` /
//      `tool_output` already preserve it. `threadId` / `turnId` /
//      `toolExecutionStats` are pulled from the `finish` /`finish-step`
//      `providerMetadata['codex-app-server']` (see `codex-correlation.ts`) and
//      ride on `step_finished.providerMetadata` verbatim. RevSmith owns its own
//      runId / stepSeq / toolCallId; these are correlation only.
//
// SDK WRAPPER BOUNDARIES: the Codex PROVIDER emits `LanguageModelV3StreamPart`
// (`stream-start`, `response-metadata`, `text-*`, `reasoning-*`,
// `tool-input-*`, `tool-call`, `tool-result` incl. `preliminary`/`output-delta`,
// `tool-approval-request`, `finish`). The AI SDK `fullStream` WRAPPER adds
// `start`, `start-step`, `finish-step` — the Codex provider does NOT emit those
// three. We bind to the `fullStream` view and treat `start-step`/`finish-step`
// as the authoritative step boundaries.
//
// LIVE-PROBE event order for a multi-tool run:
//   start -> start-step -> per tool (tool-input-start -> tool-input-delta ->
//   tool-input-end -> tool-call -> tool-result) xN -> text-start -> text-delta...
//   -> text-end -> finish-step -> finish.
//
// PURITY: no I/O, no logging. `accept(part)` returns the ordered parts the
// input part produced (often zero — pure markers). The caller (host adapter
// `stepLedger` port) persists them.

import type {
  LanguageModelUsage,
  ProviderMetadata,
  TextStreamPart,
  ToolSet,
} from "ai";
import {
  redactTextForDisplay,
  redactValueForDisplay,
} from "../redaction.js";
import {
  type StepLedgerPart,
  type StepLedgerUsage,
  STEP_PART_PREVIEW_MAX_LEN,
} from "../../stream/step-ledger-part.js";
import { extractCodexFinishCorrelation } from "./codex-correlation.js";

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
// the bounded, optional `StepLedgerUsage` the step-finished part persists. Codex
// token usage flows via `thread/tokenUsage/updated` notifications into the SDK
// `usage`, so this is the same shape the generic normalizer handles.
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

// Persist the AI SDK `ProviderMetadata` (opaque
// `Record<string, Record<string, JSONValue>>`) verbatim on `step_finished`. For
// Codex it carries `codex-app-server: { threadId, turnId, toolExecutionStats }`.
// We additionally hoist a normalized `codexCorrelation` mirror so downstream
// persistence can read the correlation ids without re-parsing the vendor
// envelope, while the raw provider block is still present for opaque replay.
function buildStepFinishedProviderMetadata(
  metadata: ProviderMetadata | undefined,
): Readonly<Record<string, unknown>> | undefined {
  const correlation = extractCodexFinishCorrelation(metadata);
  const hasCorrelation =
    correlation.threadId !== undefined ||
    correlation.turnId !== undefined ||
    correlation.toolExecutionStats !== undefined;
  if (metadata === undefined && !hasCorrelation) {
    return undefined;
  }
  return {
    ...(metadata as Readonly<Record<string, unknown>> | undefined),
    // Provider-correlation mirror (NOT primary identity): the host adapter
    // persists these onto provider-correlation columns, not RevSmith ids.
    ...(hasCorrelation ? { codexCorrelation: correlation } : {}),
  };
}

/**
 * Stateful normalizer from the Codex provider's AI SDK `fullStream`
 * (`TextStreamPart`) view into the canonical RevSmith `StepLedgerPart` sequence.
 *
 * Construct one per Codex run. Feed every `fullStream` part to `accept()` in
 * arrival order; it returns the ordered `StepLedgerPart`s that part produced
 * (possibly empty). Parts are stamped with `(stepSeq, partSeq)` so the host
 * adapter can write idempotent `agentRunStepParts` rows by natural key, keeping
 * order even when ONE step contains MULTIPLE Codex provider-executed tool calls.
 */
export interface CodexFullStreamNormalizer<TOOLS extends ToolSet = ToolSet> {
  accept(part: TextStreamPart<TOOLS>): readonly StepLedgerPart[];
  /** The stepSeq the normalizer is currently sequencing parts into. */
  currentStepSeq(): number;
}

interface CodexNormalizerOptions {
  /**
   * First stepSeq to emit. Defaults to 0. A resuming host adapter passes
   * `lastFinishedStepSeq + 1` so replayed parts land on the correct step.
   */
  readonly initialStepSeq?: number;
}

export function createCodexFullStreamNormalizer<TOOLS extends ToolSet = ToolSet>(
  options: CodexNormalizerOptions = {},
): CodexFullStreamNormalizer<TOOLS> {
  // `stepSeq` starts one BEFORE the first step so the first `start-step`
  // advances it to `initialStepSeq` (mirrors B1's full-stream-normalizer).
  const initialStepSeq = options.initialStepSeq ?? 0;
  let stepSeq = initialStepSeq - 1;
  let partSeq = 0;
  // True once a `start-step` has opened a step. Defensive: a provider part that
  // somehow arrives before the first `start-step` opens step `initialStepSeq`
  // implicitly so nothing is dropped.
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
        // --- SDK-synthesized step boundaries (NOT emitted by Codex provider) -
        case "start": {
          // Run/turn start marker. The host adapter owns `run.started`/lease.
          return [];
        }
        case "start-step": {
          // Open a new step; advances counters so the first real part lands at
          // partSeq 0. Produces no ledger part itself.
          stepSeq += 1;
          partSeq = 0;
          stepOpen = true;
          return [];
        }
        case "finish-step": {
          // Durable resume cursor. Carries finishReason + usage + Codex
          // provider metadata (threadId/turnId/toolExecutionStats). Closing the
          // step resets `stepOpen` so the NEXT `start-step` opens a fresh step.
          const out = emit("step_finished", {
            finishReason: part.finishReason,
            usage: normalizeUsage(part.usage),
            providerMetadata: buildStepFinishedProviderMetadata(part.providerMetadata),
          });
          stepOpen = false;
          return [out];
        }

        // --- text / reasoning live-overlay deltas --------------------------
        case "text-start":
        case "text-end":
        case "reasoning-start":
        case "reasoning-end": {
          // Pure markers — no durable part.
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

        // --- tool input streaming (durable intent comes from tool-call) ----
        case "tool-input-start":
        case "tool-input-delta":
        case "tool-input-end": {
          // Live-overlay only; the durable `tool_intent` is produced from the
          // resolved `tool-call` below (which carries the full input envelope).
          return [];
        }

        // --- tool intent ---------------------------------------------------
        case "tool-call": {
          // Codex `tool-call` carries `providerExecuted: true`, `dynamic: true`,
          // `toolName: 'exec'`, and the `commandExecution` envelope under
          // `input`. The AI SDK `toolCallId` IS the Codex `call_...` id (== the
          // provider itemId), so it is preserved as correlation here. The full
          // command envelope is redacted into `argsRedacted`.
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

        // --- approval (C4 owns the durable persistence inside the handler) -
        case "tool-approval-request": {
          // Codex fires the `serverRequests.onCommandExecutionApproval`
          // JSON-RPC callback FIRST (live probe), then emits this in-band stream
          // marker (~3ms later). C4 persists the durable approval row INSIDE the
          // handler; this part is only the in-band "approval pending" marker.
          // For Codex `approvalId === itemId === toolCallId`.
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
          // Codex `tool-result` carries the same `commandExecution` envelope with
          // `status: 'completed'`, `aggregatedOutput`, `exitCode`, `durationMs`.
          // `preliminary: true` is a streaming partial (output-delta) — emit the
          // output only, NOT a completion. The toolCallId again preserves the
          // Codex itemId correlation.
          const previewKind: "text" | "struct" =
            typeof part.output === "string" ? "text" : "struct";
          const output = emit("tool_output", {
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            previewKind,
            preview: stringifyForPreview(part.output),
          });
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
                part.error instanceof Error ? part.error.message : String(part.error),
              ),
            }),
          ];
        }
        case "tool-output-denied": {
          // Codex `tool-result` with `status: 'declined'` surfaces here when an
          // approval is declined.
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
          // `raw` carries the `includeRawChunks: true` JSON-RPC notifications —
          // useful for debugging, no durable step-ledger mapping in this slice.
          // Source/file projection is owned by the host adapter.
          return [];
        }
        case "abort": {
          // Cancellation -> run-level interrupt owned by the host adapter.
          return [];
        }
        case "error": {
          // Stream-level error -> run-level failure owned by the host adapter.
          return [];
        }
        case "finish": {
          // Run/turn-level finish (`totalUsage`). Per-step usage + Codex
          // provider metadata live on `finish-step`; the run total is consumed
          // by the host adapter for billing. No durable step part.
          return [];
        }
        default: {
          // Exhaustiveness guard: a new vendor part kind compiles to `never`.
          const _exhaustive: never = part;
          void _exhaustive;
          return [];
        }
      }
    },
  };
}
