// Codex provider correlation-id extraction (Wave 3 Lane C3, stream half).
//
// Provider ids are CORRELATION metadata, NOT RevSmith primary identity. RevSmith
// owns its own runId / stepSeq / toolCallId; the Codex `threadId` / `turnId` /
// `itemId` are persisted only as provider-correlation fields so RevSmith can
// resume, lease, fence, and migrate independently of Codex (durability plan,
// "Runtime Stream Normalization"). This module pulls those ids out of the
// vendor-shaped payloads (`unknown` envelopes that ride inside the AI SDK
// `TextStreamPart` `input`/`output`/`providerMetadata` fields) without trusting
// their shape — every field is read defensively and validation-free reads never
// throw.

import { CODEX_APP_SERVER_PROVIDER_KEY } from "./codex-app-server-config.js";

/** Codex correlation ids carried alongside a step's finish (never primary). */
export interface CodexFinishCorrelation {
  readonly threadId?: string;
  readonly turnId?: string;
  /**
   * Verbatim `toolExecutionStats` object the probe captured:
   * `{ totalCalls, totalDurationMs, byType: { exec, patch, mcp, web_search,
   * other } }`. Kept opaque (`Readonly<Record<string, unknown>>`) — persisted as
   * provider metadata, read back opaquely.
   */
  readonly toolExecutionStats?: Readonly<Record<string, unknown>>;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Readonly<Record<string, unknown>>;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Extract the Codex `itemId` correlation id from a `tool-call` / `tool-result`
 * input/output envelope. The probe shows the envelope shape
 * `{ type: 'commandExecution', id, command, cwd, ... }`; the `id` is the Codex
 * `call_...` id (`approvalId === itemId === toolCallId` for Codex). Returns
 * undefined if the envelope is not the expected commandExecution shape — the
 * AI SDK `toolCallId` is then the only correlation handle (still preserved by
 * the normalizer's `tool_intent`/`tool_output` parts).
 */
export function extractCodexItemId(envelope: unknown): string | undefined {
  const record = asRecord(envelope);
  if (record === undefined) {
    return undefined;
  }
  // Codex puts the provider item id under `id`; tolerate `itemId` too.
  return asString(record.id) ?? asString(record.itemId);
}

/**
 * Pull `{ threadId, turnId, toolExecutionStats }` out of an AI SDK
 * `ProviderMetadata`-shaped value under the `codex-app-server` key. Defensive:
 * any missing/mis-typed field is simply omitted, so a non-Codex or partial
 * metadata object yields an empty correlation object rather than throwing.
 */
export function extractCodexFinishCorrelation(
  providerMetadata: unknown,
): CodexFinishCorrelation {
  const root = asRecord(providerMetadata);
  const codex = root === undefined ? undefined : asRecord(root[CODEX_APP_SERVER_PROVIDER_KEY]);
  if (codex === undefined) {
    return {};
  }
  const out: {
    threadId?: string;
    turnId?: string;
    toolExecutionStats?: Readonly<Record<string, unknown>>;
  } = {};
  const threadId = asString(codex.threadId);
  if (threadId !== undefined) {
    out.threadId = threadId;
  }
  const turnId = asString(codex.turnId);
  if (turnId !== undefined) {
    out.turnId = turnId;
  }
  const stats = asRecord(codex.toolExecutionStats);
  if (stats !== undefined) {
    out.toolExecutionStats = stats;
  }
  return out;
}
