// Canonical UI-part reduction helpers.
//
// P1 (message-persistence rebuild): these pure functions were extracted out of
// `packages/convex/convex/messages.ts` so there is exactly ONE implementation of
// the part -> row reduction (contract §6 requires identical `uiParts` on every
// persist path: Convex AND the desktop SQLite read model). Both `@revsmith/convex`
// and `@revsmith/agent-harness` import these; neither reimplements them.
//
// Constraints (AGENTS.md / repo-architecture.md `packages/shared`):
//   - tiny, cross-cutting, no agent/tool/Convex/UI/channel knowledge;
//   - no Node-only or Convex-only globals — `TextEncoder` is a Web/Node global
//     available in every runtime that consumes `@revsmith/shared`;
//   - no default exports; `unknown` + narrowing, never `any`.
//
// The functions are intentionally `unknown`-typed at the boundary: a UI part is
// an opaque AI SDK `UIMessage.parts` entry, validated structurally here rather
// than against a schema (the AI SDK part union is open and provider-extensible).

/**
 * Reduce a raw `UIMessage.parts` array into the sanitized parts persisted to
 * any store. Drops `undefined` entries and redacts large/sensitive local-tool
 * payloads so the durable transcript never carries raw file/shell bytes.
 */
export function sanitizeUiParts(parts: readonly unknown[]): unknown[] {
  const sanitized: unknown[] = [];
  for (const part of parts) {
    const value = sanitizeUiPartForPersistence(sanitizeConvexValue(part));
    if (value !== undefined) {
      sanitized.push(value);
    }
  }
  return sanitized;
}

/**
 * Flatten the text content of a sanitized parts array. Mirrors what the Convex
 * `messages` row stores in `content` and what the SQLite read model stores in
 * `content` — the concatenation of every `text` part's text.
 */
export function contentFromParts(parts: readonly unknown[]): string {
  return parts
    .map((part) => {
      if (
        part !== null &&
        typeof part === "object" &&
        "type" in part &&
        "text" in part &&
        (part as { type: unknown }).type === "text" &&
        typeof (part as { text: unknown }).text === "string"
      ) {
        return (part as { text: string }).text;
      }
      return null;
    })
    .filter((text): text is string => text !== null)
    .join("");
}

/**
 * Whether a sanitized parts array contains at least one part worth rendering.
 * Used to skip persisting empty/no-op assistant snapshots.
 */
export function hasRenderableUiParts(parts: readonly unknown[]): boolean {
  return parts.some(isRenderableUiPart);
}

function sanitizeUiPartForPersistence(part: unknown): unknown {
  if (part === null || typeof part !== "object" || Array.isArray(part)) {
    return part;
  }
  const record = part as Record<string, unknown>;
  if (!isLocalOutputToolPart(record)) {
    return record;
  }
  const stats = { redactedCount: 0, totalByteLength: 0 };
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    sanitized[key] =
      key === "input" || key === "output" || key === "result"
        ? sanitizeLocalToolPayload(value, stats, new WeakSet<object>())
        : value;
  }
  if (stats.redactedCount > 0) {
    sanitized.localBytesSummary = {
      redacted: true,
      fieldCount: stats.redactedCount,
      byteLength: stats.totalByteLength,
    };
  }
  return sanitized;
}

function isLocalOutputToolPart(record: Record<string, unknown>): boolean {
  const type = typeof record.type === "string" ? record.type : "";
  const toolName =
    typeof record.toolName === "string"
      ? record.toolName
      : type.startsWith("tool-")
        ? type.slice("tool-".length)
        : "";
  const method =
    typeof record.method === "string"
      ? record.method
      : readStringFromPayload(record.input, "method") ??
        readStringFromPayload(record.output, "method") ??
        readStringFromPayload(record.result, "method") ??
        "";
  return isLocalToolName(toolName) || isLocalToolName(method);
}

function isLocalToolName(value: string): boolean {
  return (
    value.startsWith("local_file.") ||
    value.startsWith("local_shell.") ||
    [
      "bash",
      "shell",
      "sh",
      "python_install",
      "read",
      "grep",
      "write",
      "edit",
      "ls",
      "stat",
      "glob",
      "delete",
      "mkdir",
      "move",
      "attach",
    ].includes(value)
  );
}

function readStringFromPayload(value: unknown, key: string): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "string" ? candidate : null;
}

interface RedactionStats {
  redactedCount: number;
  totalByteLength: number;
}

function sanitizeLocalToolPayload(
  value: unknown,
  stats: RedactionStats,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    stats.redactedCount += 1;
    stats.totalByteLength += new TextEncoder().encode(value).byteLength;
    return {
      redacted: true,
      byteLength: new TextEncoder().encode(value).byteLength,
    };
  }
  if (typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeLocalToolPayload(entry, stats, seen));
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (child === undefined) continue;
    if (isSensitiveLocalToolField(key)) {
      stats.redactedCount += 1;
      stats.totalByteLength += estimateUiPayloadByteLength(child, key);
      continue;
    }
    sanitized[key] = sanitizeLocalToolPayloadObjectChild(child, stats, seen);
  }
  return sanitized;
}

function sanitizeLocalToolPayloadObjectChild(
  value: unknown,
  stats: RedactionStats,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  return sanitizeLocalToolPayload(value, stats, seen);
}

function isSensitiveLocalToolField(field: string): boolean {
  switch (field.toLowerCase()) {
    case "contentbase64":
    case "content":
    case "contents":
    case "text":
    case "stdout":
    case "stderr":
    case "output":
    case "rawoutput":
    case "fulloutput":
    case "log":
    case "fulllog":
    case "bytes":
    case "buffer":
    case "filecontent":
    case "filecontents":
    case "rawcontent":
    case "rawtext":
    case "matches":
    case "match":
    case "line":
    case "lines":
    case "before":
    case "after":
    case "excerpt":
    case "context":
    case "diff":
    case "patch":
      return true;
    default:
      return false;
  }
}

function estimateUiPayloadByteLength(value: unknown, field: string): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, value);
  }
  if (typeof value === "string") {
    if (field.toLowerCase().includes("base64")) {
      const normalized = value.replace(/\s/g, "");
      const padding = normalized.endsWith("==")
        ? 2
        : normalized.endsWith("=")
          ? 1
          : 0;
      return Math.max(0, Math.floor((normalized.length * 3) / 4) - padding);
    }
    return new TextEncoder().encode(value).byteLength;
  }
  if (Array.isArray(value)) {
    return value.length;
  }
  if (value && typeof value === "object") {
    const byteLength = (value as Record<string, unknown>).byteLength;
    if (typeof byteLength === "number" && Number.isFinite(byteLength)) {
      return Math.max(0, byteLength);
    }
  }
  return 0;
}

function isRenderableUiPart(part: unknown): boolean {
  if (part === null || typeof part !== "object") {
    return false;
  }
  const record = part as Record<string, unknown>;
  const type = record.type;
  if (type === "text") {
    return typeof record.text === "string" && record.text.length > 0;
  }
  if (type === "reasoning") {
    return typeof record.text === "string" && record.text.length > 0;
  }
  if (type === "data-status") {
    return true;
  }
  if (typeof type === "string") {
    return (
      type === "file" ||
      type === "dynamic-tool" ||
      type.startsWith("tool-") ||
      type.startsWith("data-")
    );
  }
  return false;
}

/**
 * Drop non-JSON-safe values (undefined fields, non-finite numbers) so the
 * sanitized parts round-trip through Convex value validation and JSON storage.
 * Mirrors the Convex value coercion previously inlined in `messages.ts`.
 */
function sanitizeConvexValue(value: unknown): unknown {
  if (value === null) {
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      const sanitized = sanitizeConvexValue(item);
      return sanitized === undefined ? null : sanitized;
    });
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const sanitized = sanitizeConvexValue(child);
      if (sanitized !== undefined) {
        out[key] = sanitized;
      }
    }
    return out;
  }
  return undefined;
}
