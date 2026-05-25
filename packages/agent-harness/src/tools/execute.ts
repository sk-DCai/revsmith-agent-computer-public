// Generic tool execution path.
//
// Per DP-04-h (LOCKED), `executeTool` is the only generic execute interface
// the harness ships. It:
//   1) validates the ToolCall envelope,
//   2) checks cancellation at the boundary,
//   3) looks up the descriptor + adapter via the registry,
//   4) validates the adapter input via the descriptor's Zod input schema,
//   5) appends `tool.started` to the ledger (with redacted args),
//   6) runs the adapter,
//   7) on adapter `err(ToolError)`: appends `tool.failed`, returns ok envelope
//      with `outcome: "error"` (expected tool failure - NOT a Result.err),
//   8) on adapter `ok(rawOutput)`: validates the output via the descriptor's
//      Zod output schema; on validation failure, appends `tool.failed` and
//      returns ok envelope with `outcome: "error"`,
//   9) calls `normalizeToolResult` (which may write to the resultRefStore),
//  10) appends `tool.output` (bounded preview) + `tool.completed`,
//  11) on programmer error (adapter throw): converts via `toHarnessError`,
//      appends `tool.failed { code: "internal" }`, returns `err(...)`.
//
// Adapter `err(ToolError)` is an EXPECTED failure (typed) and surfaces as a
// successful envelope with `outcome: "error"`. Adapter `throw` is a programmer
// error and surfaces as a `Result.err` so the orchestrator can decide what to
// do (typically: cancel the run with reason="tool_error").
//
// NOTE on approvals: Phase 04 does NOT enforce approval policy. `approvalRef`
// on the descriptor is recorded metadata only. Approval gating is owned by
// Phase 09 (agent-core approval middleware). Do not add approval checks here.

import { type Result, err, ok } from "neverthrow";
import { appendRunEvent } from "../events/append-run-event.js";
import { assertNotCancelled } from "../hooks/cancellation-conventions.js";
import { redactToolArgsForDisplay } from "../hooks/interrupt-envelope.js";
import { type HarnessError, toHarnessError } from "../runtime/errors.js";
import { sanitizeErrorMessage } from "../runtime/redaction.js";
import { normalizeToolResult } from "./result-normalizer.js";
import type { NormalizedResultRef } from "./result-normalizer.js";
import type { ToolRegistry } from "./registry.js";
import type { ToolDescriptor } from "./tool-contract.js";
import {
  type ToolCall,
  ToolCallSchema,
  type ToolError,
  type ToolResultEnvelope,
} from "./tool-call.js";
import type { ToolExecutionContext } from "./tool-execution-context.js";

function normalizePath(
  path: ReadonlyArray<PropertyKey>,
): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

function nowMs(): number {
  // performance.now() is monotonic; safe for adapter duration measurement.
  return performance.now();
}

export interface ExecuteToolArgs<TInput = unknown, TOutput = unknown> {
  readonly call: ToolCall;
  readonly registry: ToolRegistry;
  readonly ctx: ToolExecutionContext;
  // Optional hint: when present, the call goes directly through the descriptor
  // without a registry lookup. Used by tests and by the dispatch fast path.
  readonly descriptorHint?: ToolDescriptor<TInput, TOutput>;
}

async function appendToolStarted(
  ctx: ToolExecutionContext,
  toolName: string,
  toolCallId: string,
  rawArgs: unknown,
): Promise<Result<void, HarnessError>> {
  const argsRedacted = redactToolArgsForDisplay(rawArgs);
  const appended = await appendRunEvent({
    ledger: ctx.ledger,
    allocator: ctx.allocator,
    source: ctx.source,
    partial: {
      agentRunId: ctx.agentRunId,
      data: {
        type: "tool.started",
        payload: { toolName, toolCallId, argsRedacted },
      },
    },
  });
  if (appended.isErr()) return err(appended.error);
  return ok(undefined);
}

async function appendToolFailed(
  ctx: ToolExecutionContext,
  toolCallId: string,
  code: string,
  message: string,
): Promise<void> {
  const safeMessage = sanitizeErrorMessage(message);
  await appendRunEvent({
    ledger: ctx.ledger,
    allocator: ctx.allocator,
    source: ctx.source,
    partial: {
      agentRunId: ctx.agentRunId,
      data: {
        type: "tool.failed",
        payload: { toolCallId, code, message: safeMessage },
      },
    },
  });
}

async function appendResultRefCreated(
  ctx: ToolExecutionContext,
  ref: NormalizedResultRef,
): Promise<void> {
  await appendRunEvent({
    ledger: ctx.ledger,
    allocator: ctx.allocator,
    source: ctx.source,
    partial: {
      agentRunId: ctx.agentRunId,
      data: {
        type: "result-ref.created",
        payload: {
          refId: ref.refId,
          storage: { kind: ref.storageKind },
          ...(ref.previewBytes === undefined
            ? {}
            : { previewBytes: ref.previewBytes }),
        },
      },
    },
  });
}

async function appendToolOutput(
  ctx: ToolExecutionContext,
  toolCallId: string,
  previewKind: "text" | "binary" | "struct",
  preview: string,
): Promise<void> {
  // event-types caps preview at 256 chars; clip defensively here so a
  // normalizer override cannot violate the event schema downstream.
  const bounded = preview.length > 256 ? preview.slice(0, 256) : preview;
  await appendRunEvent({
    ledger: ctx.ledger,
    allocator: ctx.allocator,
    source: ctx.source,
    partial: {
      agentRunId: ctx.agentRunId,
      data: {
        type: "tool.output",
        payload: { toolCallId, previewKind, preview: bounded },
      },
    },
  });
}

async function appendToolCompleted(
  ctx: ToolExecutionContext,
  toolCallId: string,
  durationMs: number,
  resultRefIds: ReadonlyArray<string>,
): Promise<void> {
  await appendRunEvent({
    ledger: ctx.ledger,
    allocator: ctx.allocator,
    source: ctx.source,
    partial: {
      agentRunId: ctx.agentRunId,
      data: {
        type: "tool.completed",
        payload: {
          toolCallId,
          durationMs,
          resultRefIds: [...resultRefIds],
        },
      },
    },
  });
}

export async function executeTool(
  args: ExecuteToolArgs,
): Promise<Result<ToolResultEnvelope, HarnessError>> {
  // 1) Validate the call envelope.
  const parsedCall = ToolCallSchema.safeParse(args.call);
  if (!parsedCall.success) {
    const first = parsedCall.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? normalizePath(first.path) : [],
      message: first ? first.message : "invalid tool call",
    });
  }
  const call = parsedCall.data;

  // 2) Cancellation check at the boundary.
  const cancelled = assertNotCancelled(args.ctx.cancellation);
  if (cancelled.isErr()) {
    return err(cancelled.error);
  }

  // 3) Registry lookup. The hint is optional and only affects TS narrowing -
  // the adapter always comes from the registry.
  const registryEntry = args.registry.lookup(call.toolName);
  if (registryEntry === undefined) {
    return err({
      kind: "tool_error",
      toolName: call.toolName,
      code: "not_found",
      message: `tool not registered: ${call.toolName}`,
    });
  }
  const entry =
    args.descriptorHint === undefined
      ? registryEntry
      : { descriptor: args.descriptorHint, adapter: registryEntry.adapter };

  // 4) Validate adapter input via the descriptor's Zod schema.
  const parsedInput = entry.descriptor.inputSchema.safeParse(call.input);
  if (!parsedInput.success) {
    const first = parsedInput.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? normalizePath(first.path) : [],
      message: first ? first.message : "invalid tool input",
    });
  }

  // 5) Append tool.started.
  const started = await appendToolStarted(
    args.ctx,
    call.toolName,
    call.toolCallId,
    call.input,
  );
  if (started.isErr()) return err(started.error);

  const startedAt = nowMs();

  // 6) Run adapter. Catch programmer throws.
  let adapterResult: Result<unknown, ToolError>;
  try {
    adapterResult = await entry.adapter(parsedInput.data, args.ctx);
  } catch (thrown: unknown) {
    const normalized = toHarnessError(thrown);
    const message =
      normalized.kind === "programmer_error"
        ? normalized.message
        : "adapter threw";
    await appendToolFailed(args.ctx, call.toolCallId, "internal", message);
    return err(normalized);
  }

  // 6.5) Post-adapter cancellation check. Convention from
  // `hooks/cancellation-conventions.ts`: tools must call `assertNotCancelled`
  // before AND after each I/O boundary. If the run was cancelled while the
  // adapter ran, do not project a `tool.completed` event.
  const postCancelled = assertNotCancelled(args.ctx.cancellation);
  if (postCancelled.isErr()) {
    await appendToolFailed(
      args.ctx,
      call.toolCallId,
      "aborted",
      "run cancelled during tool execution",
    );
    return err(postCancelled.error);
  }

  // 7) Adapter typed failure -> outcome:"error" envelope.
  if (adapterResult.isErr()) {
    const durationMs = nowMs() - startedAt;
    const toolErr = adapterResult.error;
    await appendToolFailed(
      args.ctx,
      call.toolCallId,
      toolErr.code,
      sanitizeErrorMessage(toolErr.message),
    );
    const envelope: ToolResultEnvelope = {
      outcome: "error",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      error: toolErr,
      durationMs,
    };
    return ok(envelope);
  }

  // 8) Validate output.
  const rawOutput = adapterResult.value;
  const parsedOutput = entry.descriptor.outputSchema.safeParse(rawOutput);
  if (!parsedOutput.success) {
    const durationMs = nowMs() - startedAt;
    const first = parsedOutput.error.issues[0];
    const message = first ? first.message : "invalid tool output";
    await appendToolFailed(args.ctx, call.toolCallId, "validation", message);
    const envelope: ToolResultEnvelope = {
      outcome: "error",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      error: {
        kind: "tool_error",
        code: "validation",
        toolName: call.toolName,
        message,
      },
      durationMs,
    };
    return ok(envelope);
  }

  // 9) Normalize (may create result refs).
  const normalized = await normalizeToolResult({
    raw: parsedOutput.data,
    descriptor: entry.descriptor.metadata,
    ctx: args.ctx,
  });
  if (normalized.isErr()) {
    const durationMs = nowMs() - startedAt;
    const e = normalized.error;
    const message =
      "message" in e && typeof e.message === "string"
        ? e.message
        : "normalize failed";
    await appendToolFailed(args.ctx, call.toolCallId, "internal", message);
    return err(e);
  }

  // 10) Append tool.output + tool.completed.
  const durationMs = nowMs() - startedAt;
  for (const ref of normalized.value.refs) {
    await appendResultRefCreated(args.ctx, ref);
  }
  await appendToolOutput(
    args.ctx,
    call.toolCallId,
    normalized.value.previewKind,
    normalized.value.preview,
  );
  await appendToolCompleted(
    args.ctx,
    call.toolCallId,
    durationMs,
    normalized.value.refs.map((r) => r.refId),
  );

  const envelope: ToolResultEnvelope = {
    outcome: "ok",
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    modelVisible: normalized.value.modelVisible,
    uiVisible: normalized.value.uiVisible,
    refs: [...normalized.value.refs],
    durationMs,
  };
  return ok(envelope);
}
