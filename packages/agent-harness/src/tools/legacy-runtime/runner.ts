// Legacy tool runner — agent-harness canonical home (Phase 16 M1, re-home).
//
// Moved from `packages/tool-runtime/src/runner.ts` per
// `docs/contracts/deletion-inventory.md` row 21 ("Harness owns generic
// execution, runner, stream, registry, and result normalization"). The old
// `packages/tool-runtime/src/runner.ts` is intentionally left in place for the
// surviving `@revsmith/tools-bootstrap` consumers; it is deleted in M2. There
// is no re-export shim between the two copies because `tool-runtime ->
// agent-harness` would form a dependency cycle (agent-harness already depends
// on tool-runtime + tool-types). The duplication is transitional and resolved
// by M2's deletion of tool-runtime.

import { z } from "zod";
import {
  err,
  type ResultShape,
  type ResultRef,
  type StreamEvent,
  type Tool,
  type ToolCtx,
  type ToolError,
} from "./types.js";
import type { EmitFn } from "./stream.js";

// Phase 2 / Track 2 Step 3 — hard cap on the bytes that flow back to the model
// in a single ToolResult envelope. Tools that legitimately produce big outputs
// (bash, file reads, grep, web-fetch, …) write the full payload to the
// `resultRefs` table themselves and surface a bounded summary + ref. This cap
// is the safety net: if any tool returns more than 10 MB inline, we strip the
// data, set `truncated: true`, and let the caller fetch via `result_read`.
const MAX_INLINE_RESULT_BYTES = 10 * 1024 * 1024;

interface CodedLike {
  code?: unknown;
  message?: unknown;
}

function jsonByteLength(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value) ?? "").byteLength;
  } catch {
    // Cyclic / non-serializable structures: assume oversized so we surface the
    // problem instead of swallowing.
    return MAX_INLINE_RESULT_BYTES + 1;
  }
}

async function enforceInlineCap<T>(
  outcome: ResultShape<T>,
  toolName: string,
  ctx: ToolCtx,
): Promise<ResultShape<T>> {
  if (!outcome.ok) {
    return outcome;
  }
  const bytes = jsonByteLength(outcome.data);
  if (bytes <= MAX_INLINE_RESULT_BYTES) {
    return outcome;
  }
  const refs = collectResultRefs(outcome.data);
  if (refs.length === 0 && ctx.resultRefs) {
    let ref: ResultRef;
    try {
      ref = await ctx.resultRefs.create({
        kind: "tool_metadata",
        title: `${toolName} full result`,
        summary: `Full oversized JSON result for ${toolName}`,
        content: JSON.stringify(outcome.data),
        contentType: "application/json",
        metadata: {
          tool: toolName,
          byteLength: bytes,
          inlineCapBytes: MAX_INLINE_RESULT_BYTES,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        error: {
          code: "validation",
          message:
            `Tool ${toolName} returned ${bytes} bytes, exceeding the ` +
            `${MAX_INLINE_RESULT_BYTES}-byte inline cap, and creating a ` +
            `result reference failed: ${message}`,
          hint:
            "Return a bounded summary with a pre-created resultRef, or re-run " +
            "with a narrower request.",
        },
      };
    }
    if (!isResultRef(ref)) {
      return {
        ok: false,
        error: {
          code: "validation",
          message:
            `Tool ${toolName} returned ${bytes} bytes, exceeding the ` +
            `${MAX_INLINE_RESULT_BYTES}-byte inline cap, but result reference ` +
            "creation returned an invalid ref.",
          hint:
            "Return a bounded summary with a usable pre-created resultRef, " +
            "or re-run with a narrower request.",
        },
      };
    }
    refs.push(ref);
  }

  const sentinel = {
    truncated: true,
    reason: "inline_result_cap_exceeded",
    tool: toolName,
    byteLength: bytes,
    maxBytes: MAX_INLINE_RESULT_BYTES,
    ...(refs[0] ? { ref: refs[0].ref } : {}),
    ...(refs.length > 0 ? { resultRefs: refs } : {}),
    hint:
      refs[0]
        ? "Result exceeded the 10 MB inline cap. Use `result_read` with the included ref."
        : "Result exceeded the 10 MB inline cap. Re-run with a narrower request.",
  };
  return {
    ok: true,
    data: sentinel as unknown as T,
    truncation: {
      reason: "size",
      shown: 0,
      total: bytes,
      continuation:
        refs[0]
          ? `Result exceeded the ${MAX_INLINE_RESULT_BYTES}-byte inline cap; ` +
            `use result_read with ref=${JSON.stringify(refs[0].ref)} for the full payload.`
          : `Result exceeded the ${MAX_INLINE_RESULT_BYTES}-byte inline cap; ` +
            `re-run with a narrower request.`,
    },
  };
}

function isResultRef(value: unknown): value is ResultRef {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as { ref?: unknown }).ref === "string" &&
      (value as { ref: string }).ref.trim().length > 0,
  );
}

function collectResultRefs(value: unknown): ResultRef[] {
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const refs: ResultRef[] = [];
  if (isResultRef(record.logRef)) refs.push(record.logRef);
  if (isResultRef(record.ref)) refs.push(record.ref);
  if (Array.isArray(record.resultRefs)) {
    for (const ref of record.resultRefs) {
      if (isResultRef(ref)) refs.push(ref);
    }
  }
  const seen = new Set<string>();
  return refs.filter((ref) => {
    if (seen.has(ref.ref)) return false;
    seen.add(ref.ref);
    return true;
  });
}

function normalizeThrown(e: unknown, signal: AbortSignal): ToolError {
  if (signal.aborted) {
    return { code: "aborted", message: "operation aborted" };
  }
  if (e instanceof z.ZodError) {
    return {
      code: "validation",
      message: e.message,
      details: { issues: e.issues },
    };
  }
  if (e && typeof e === "object") {
    const c = e as CodedLike;
    const code = typeof c.code === "string" ? c.code : "internal";
    const message =
      typeof c.message === "string" ? c.message : "internal error";
    const allowed: ReadonlyArray<string> = [
      "not_found",
      "already_exists",
      "permission_denied",
      "validation",
      "old_text_not_found",
      "old_text_ambiguous",
      "file_changed",
      "timeout",
      "aborted",
      "external",
      "internal",
    ];
    return {
      code: (allowed.includes(code) ? code : "internal") as ToolError["code"],
      message,
    };
  }
  return { code: "internal", message: String(e) };
}

export async function runTool<I, T>(
  id: string,
  tool: Tool<I, T>,
  rawInput: unknown,
  ctxWithoutEmit: Omit<ToolCtx, "emit">,
  emit: EmitFn,
): Promise<ResultShape<T>> {
  const ctx: ToolCtx = { ...ctxWithoutEmit, emit };
  let input: I;
  try {
    input = tool.inputSchema.parse(rawInput);
  } catch (e) {
    const error = normalizeThrown(e, ctx.signal);
    const result: ResultShape<T> = err<T>(error);
    const startEvent: StreamEvent = {
      kind: "tool.start",
      id,
      tool: tool.name,
      display: { kind: "generic", label: tool.label, summary: "" },
      args: rawInput,
    };
    await emit(startEvent);
    const resultEvent: StreamEvent = {
      kind: "tool.result",
      id,
      tool: tool.name,
      result,
    };
    await emit(resultEvent);
    return result;
  }

  const startEvent: StreamEvent = {
    kind: "tool.start",
    id,
    tool: tool.name,
    display: tool.displayFor(input),
    args: input,
  };
  await emit(startEvent);

  let outcome: ResultShape<T>;
  try {
    outcome = await tool.run(input, ctx);
  } catch (e) {
    outcome = err<T>(normalizeThrown(e, ctx.signal));
  }

  // Safety net — enforce the 10 MB inline cap regardless of what the tool did.
  outcome = await enforceInlineCap(outcome, tool.name, ctx);

  const resultEvent: StreamEvent = {
    kind: "tool.result",
    id,
    tool: tool.name,
    display: tool.displayFor(input, outcome),
    result: outcome as ResultShape<unknown>,
  };
  await emit(resultEvent);
  return outcome;
}
