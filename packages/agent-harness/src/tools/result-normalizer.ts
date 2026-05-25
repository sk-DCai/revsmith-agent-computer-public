// Normalize a tool adapter's raw output into model-visible/UI-visible payloads
// + result refs.
//
// Per DP-04-e (LOCKED) the limits are conservative SCREAMING_SNAKE constants:
//   MAX_INLINE_TEXT_BYTES, MAX_PREVIEW_TEXT_BYTES, MAX_INLINE_STRUCT_FIELDS,
//   LOSSY_TRUNCATION_THRESHOLD_BYTES.
// Callers MAY override per call site via the optional `limits` parameter.
//
// Per docs/contracts/tool-contract.md "Result Rules":
//   - inline text output is bounded
//   - large stdout/stderr / files / binary / search / API responses become refs
//   - lossy truncation must include a result ref unless the omitted content is
//     unrecoverable
//
// This module's only side effect is `ctx.resultRefStore.create(...)`. It does
// NOT append event-log entries (execute.ts owns `tool.output`/`tool.completed`
// and `result-ref.created`); composing the two responsibilities here would
// double-write events on the happy path.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";
import { redactTextForDisplay, redactValueForDisplay } from "../runtime/redaction.js";
import type { ToolDescriptorMetadata } from "./tool-contract.js";
import type { ToolExecutionContext } from "./tool-execution-context.js";

export const MAX_INLINE_TEXT_BYTES = 4096;
export const MAX_PREVIEW_TEXT_BYTES = 1024;
export const MAX_INLINE_STRUCT_FIELDS = 32;
export const LOSSY_TRUNCATION_THRESHOLD_BYTES = 8192;

export interface NormalizerLimits {
  readonly maxInlineTextBytes: number;
  readonly maxPreviewTextBytes: number;
  readonly maxInlineStructFields: number;
  readonly lossyTruncationThresholdBytes: number;
}

export const DEFAULT_NORMALIZER_LIMITS: NormalizerLimits = {
  maxInlineTextBytes: MAX_INLINE_TEXT_BYTES,
  maxPreviewTextBytes: MAX_PREVIEW_TEXT_BYTES,
  maxInlineStructFields: MAX_INLINE_STRUCT_FIELDS,
  lossyTruncationThresholdBytes: LOSSY_TRUNCATION_THRESHOLD_BYTES,
};

export type NormalizerPreviewKind = "text" | "binary" | "struct";

export interface NormalizedResultRef {
  readonly refId: string;
  readonly storageKind: "local_state" | "convex_storage" | "cloud_blob" | "desktop_file";
  readonly previewBytes?: number;
}

export interface NormalizedToolResult {
  readonly modelVisible: unknown;
  readonly uiVisible: unknown;
  readonly refs: ReadonlyArray<NormalizedResultRef>;
  readonly preview: string;
  readonly previewKind: NormalizerPreviewKind;
}

export interface NormalizeToolResultArgs {
  readonly raw: unknown;
  readonly descriptor: ToolDescriptorMetadata;
  readonly ctx: ToolExecutionContext;
  readonly limits?: Partial<NormalizerLimits>;
}

function resolveLimits(
  override?: Partial<NormalizerLimits>,
): NormalizerLimits {
  if (override === undefined) {
    return DEFAULT_NORMALIZER_LIMITS;
  }
  return {
    maxInlineTextBytes:
      override.maxInlineTextBytes ?? DEFAULT_NORMALIZER_LIMITS.maxInlineTextBytes,
    maxPreviewTextBytes:
      override.maxPreviewTextBytes ??
      DEFAULT_NORMALIZER_LIMITS.maxPreviewTextBytes,
    maxInlineStructFields:
      override.maxInlineStructFields ??
      DEFAULT_NORMALIZER_LIMITS.maxInlineStructFields,
    lossyTruncationThresholdBytes:
      override.lossyTruncationThresholdBytes ??
      DEFAULT_NORMALIZER_LIMITS.lossyTruncationThresholdBytes,
  };
}

function utf8ByteLength(s: string): number {
  return new TextEncoder().encode(s).byteLength;
}

function truncateByBytes(s: string, maxBytes: number): string {
  if (utf8ByteLength(s) <= maxBytes) {
    return s;
  }
  // Walk char-by-char so we don't slice in the middle of a multi-byte codepoint.
  const encoder = new TextEncoder();
  let bytes = 0;
  let end = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === undefined) break;
    const next = bytes + encoder.encode(ch).byteLength;
    if (next > maxBytes) break;
    bytes = next;
    end = i + 1;
  }
  return s.slice(0, end);
}

function isBinary(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return false;
  if (value instanceof Uint8Array) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compactStructSummary(
  value: Record<string, unknown>,
  maxFields: number,
): { summary: Record<string, unknown>; truncated: boolean } {
  const keys = Object.keys(value);
  if (keys.length <= maxFields) {
    return { summary: value, truncated: false };
  }
  const out: Record<string, unknown> = {};
  const shown = keys.slice(0, maxFields);
  for (const k of shown) {
    out[k] = value[k];
  }
  out["__truncated__"] = { omittedFieldCount: keys.length - maxFields };
  return { summary: out, truncated: true };
}

function isRecordForRedaction(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

function redactPolicyRules(
  value: unknown,
  rules: ReadonlyArray<string>,
  seen: WeakSet<object> = new WeakSet<object>(),
): unknown {
  if (rules.length === 0 || value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "<circular>";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactPolicyRules(item, rules, seen));
  }
  if (!isRecordForRedaction(value)) {
    return value;
  }
  const normalizedRules = new Set(rules.map((rule) => rule.toLowerCase()));
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    out[key] = normalizedRules.has(key.toLowerCase())
      ? "<redacted>"
      : redactPolicyRules(nested, rules, seen);
  }
  return out;
}

function applyRedactionPolicy(
  value: unknown,
  descriptor: ToolDescriptorMetadata,
): unknown {
  return redactValueForDisplay(
    redactPolicyRules(value, descriptor.resultPolicy.redactionRules),
  );
}

function safeStringOutput(
  value: string,
  _descriptor: ToolDescriptorMetadata,
): string {
  return redactTextForDisplay(value, MAX_INLINE_TEXT_BYTES);
}

function safePreviewText(value: string, maxBytes: number): string {
  return truncateByBytes(redactTextForDisplay(value, maxBytes), maxBytes);
}

/**
 * Normalize the raw output of a tool adapter. The only side effect is
 * `ctx.resultRefStore.create(...)` when the output exceeds an inline limit.
 * Event-log writes are owned by `execute.ts`.
 */
export async function normalizeToolResult(
  args: NormalizeToolResultArgs,
): Promise<Result<NormalizedToolResult, HarnessError>> {
  const limits = resolveLimits(args.limits);
  const { raw, ctx, descriptor } = args;
  const redactedRaw = applyRedactionPolicy(raw, descriptor);

  // null / undefined -> empty inline result, no refs.
  if (raw === null || raw === undefined) {
    return ok({
      modelVisible: raw,
      uiVisible: raw,
      refs: [],
      preview: "",
      previewKind: "text",
    });
  }

  // binary -> always offload.
  if (isBinary(raw)) {
    const byteSize = raw.byteLength;
    const preview = `<binary:${byteSize} bytes>`;
    const created = await ctx.resultRefStore.create({
      kind: "local_state",
      contentType: "application/octet-stream",
      bytes: raw,
      previewText: preview,
      previewKind: "binary",
      agentRunId: ctx.agentRunId,
      ...(descriptor.name === undefined ? {} : { toolName: descriptor.name }),
    });
    if (created.isErr()) {
      return err(created.error);
    }
    return ok({
      modelVisible: preview,
      uiVisible: preview,
      refs: [
        {
          refId: created.value.refId,
          storageKind: "local_state",
          previewBytes: utf8ByteLength(preview),
        },
      ],
      preview,
      previewKind: "binary",
    });
  }

  // string
  if (typeof raw === "string") {
    const byteLen = utf8ByteLength(raw);
    const safeRaw = safeStringOutput(raw, descriptor);
    if (byteLen <= limits.maxInlineTextBytes) {
      const previewText = safePreviewText(raw, limits.maxPreviewTextBytes);
      return ok({
        modelVisible: safeRaw,
        uiVisible: safeRaw,
        refs: [],
        preview: previewText,
        previewKind: "text",
      });
    }
    const truncatedModel = truncateByBytes(safeRaw, limits.maxInlineTextBytes);
    const previewText = safePreviewText(raw, limits.maxPreviewTextBytes);
    const created = await ctx.resultRefStore.create({
      kind: "local_state",
      contentType: "text/plain",
      bytes: raw,
      previewText,
      previewKind: "text",
      agentRunId: ctx.agentRunId,
      toolName: descriptor.name,
    });
    if (created.isErr()) {
      return err(created.error);
    }
    return ok({
      modelVisible: truncatedModel,
      uiVisible: previewText,
      refs: [
        {
          refId: created.value.refId,
          storageKind: "local_state",
          previewBytes: utf8ByteLength(previewText),
        },
      ],
      preview: previewText,
      previewKind: "text",
    });
  }

  // plain object -> by-field cap. Also offload when JSON byteSize is large.
  if (isPlainObject(raw)) {
    const safeObject = isPlainObject(redactedRaw) ? redactedRaw : {};
    const keys = Object.keys(safeObject);
    const json = JSON.stringify(raw) ?? "";
    const byteLen = utf8ByteLength(json);
    const overFields = keys.length > limits.maxInlineStructFields;
    const overBytes = byteLen > limits.lossyTruncationThresholdBytes;
    if (!overFields && !overBytes) {
      const safeJson = JSON.stringify(safeObject) ?? "";
      const previewText = truncateByBytes(safeJson, limits.maxPreviewTextBytes);
      return ok({
        modelVisible: safeObject,
        uiVisible: safeObject,
        refs: [],
        preview: previewText,
        previewKind: "struct",
      });
    }
    const { summary } = compactStructSummary(
      safeObject,
      limits.maxInlineStructFields,
    );
    const summaryJson = JSON.stringify(summary) ?? "";
    const previewText = truncateByBytes(
      summaryJson,
      limits.maxPreviewTextBytes,
    );
    const created = await ctx.resultRefStore.create({
      kind: "local_state",
      contentType: "application/json",
      bytes: json,
      previewText,
      previewKind: "struct",
      agentRunId: ctx.agentRunId,
      toolName: descriptor.name,
    });
    if (created.isErr()) {
      return err(created.error);
    }
    // SECURITY: when the offload triggered on `overBytes`, the trimmed `summary`
    // can still be JSON-larger than `maxInlineTextBytes` (the field cap only
    // bounds key count, not value size). Bound `modelVisible`/`uiVisible` to
    // the inline-text budget so the offloaded body cannot leak back inline.
    const modelVisible =
      overBytes && utf8ByteLength(summaryJson) > limits.maxInlineTextBytes
        ? truncateByBytes(summaryJson, limits.maxInlineTextBytes)
        : summary;
    const uiVisible = modelVisible === summary ? summary : previewText;
    return ok({
      modelVisible,
      uiVisible,
      refs: [
        {
          refId: created.value.refId,
          storageKind: "local_state",
          previewBytes: utf8ByteLength(previewText),
        },
      ],
      preview: previewText,
      previewKind: "struct",
    });
  }

  // Arrays + everything else (numbers, booleans, non-plain objects) -> inline
  // when the serialized form fits, else offload as JSON.
  const json = JSON.stringify(raw) ?? "";
  const safeJson = JSON.stringify(redactedRaw) ?? "";
  const byteLen = utf8ByteLength(json);
  if (byteLen <= limits.maxInlineTextBytes) {
    const previewText = truncateByBytes(safeJson, limits.maxPreviewTextBytes);
    return ok({
      modelVisible: redactedRaw,
      uiVisible: redactedRaw,
      refs: [],
      preview: previewText,
      previewKind: typeof raw === "object" ? "struct" : "text",
    });
  }
  const previewText = truncateByBytes(safeJson, limits.maxPreviewTextBytes);
  const created = await ctx.resultRefStore.create({
    kind: "local_state",
    contentType: "application/json",
    bytes: json,
    previewText,
    previewKind: "struct",
    agentRunId: ctx.agentRunId,
    toolName: descriptor.name,
  });
  if (created.isErr()) {
    return err(created.error);
  }
  return ok({
    modelVisible: previewText,
    uiVisible: previewText,
    refs: [
      {
        refId: created.value.refId,
        storageKind: "local_state",
        previewBytes: utf8ByteLength(previewText),
      },
    ],
    preview: previewText,
    previewKind: "struct",
  });
}
