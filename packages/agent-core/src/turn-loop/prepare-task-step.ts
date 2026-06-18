import { pruneMessages, type ModelMessage } from "ai";

const INITIAL_READ_TOOL_NAMES = new Set([
  "tool_search",
  "tool_load",
  "COMPOSIO_MANAGE_CONNECTIONS",
  "COMPOSIO_WAIT_FOR_CONNECTIONS",
  "COMPOSIO_SEARCH_TOOLS",
  "COMPOSIO_GET_TOOL_SCHEMAS",
  "COMPOSIO_MULTI_EXECUTE_TOOL",
  "COMPOSIO_LIST_TRIGGER_TYPES",
  "COMPOSIO_LIST_TRIGGERS",
  "COMPOSIO_LIST_ACTIVE_TRIGGERS",
  "COMPOSIO_CREATE_TRIGGER",
  "COMPOSIO_ENABLE_TRIGGER",
  "ls",
  "glob",
  "grep",
  "read",
  "stat",
  "preview",
  "memory_search",
  "memory_read",
  "digest_search",
  "messages_search",
  "result_read",
  "load_skill",
  "skill_file_read",
  "request_user_approval",
  "request_user_input",
]);

const REPEAT_HOOK_TOOL_NAMES = new Set([
  "request_user_approval",
  "request_user_input",
]);

const DEPRECATED_TOOL_NAMES = new Set([
  "COMPOSIO_CONNECT_APP",
]);

// Phase 4 Stream 4A — replace bespoke head/tail compactor with `pruneMessages`
// from the AI SDK. The new defaults express an explicit message-based budget:
// tool-call/result content older than the last N messages is dropped, reasoning
// is stripped from non-final assistant turns, and tool-call/result pairs are
// preserved by id (pruneMessages keeps both sides of a pair whenever it keeps
// either). When the post-prune message count still exceeds `maxMessages`, we
// fall back to a hard head+tail trim at message boundaries — but, unlike the
// previous compactor, the trim now respects tool pairing because pruneMessages
// has already collapsed orphan tool content from older turns.
const DEFAULT_PREPARE_STEP_MAX_MESSAGES = 32;
const DEFAULT_PREPARE_STEP_HEAD_MESSAGES = 4;
const DEFAULT_PREPARE_STEP_TAIL_MESSAGES = 18;
// How many trailing messages retain full tool-call / tool-result content.
// Older assistant/tool turns are stripped of tool parts by pruneMessages.
const DEFAULT_PREPARE_STEP_TOOL_RETENTION_MESSAGES = 18;

export function selectTaskActiveToolNames({
  availableToolNames,
  stepNumber,
  priorToolNames,
  loadedToolNames = [],
}: {
  availableToolNames: string[];
  stepNumber: number;
  priorToolNames: string[];
  loadedToolNames?: string[];
}): string[] {
  const prior = new Set(priorToolNames);
  const loaded = new Set(loadedToolNames);
  return availableToolNames.filter((name) => {
    if (DEPRECATED_TOOL_NAMES.has(name)) {
      return false;
    }
    if (!INITIAL_READ_TOOL_NAMES.has(name) && !loaded.has(name)) {
      return false;
    }
    if (REPEAT_HOOK_TOOL_NAMES.has(name) && prior.has(name)) {
      return false;
    }
    return true;
  });
}

export function loadedToolNamesFromSteps(steps: readonly unknown[]): string[] {
  const loaded = new Set<string>();
  for (const step of steps) {
    if (step === null || typeof step !== "object") continue;
    const record = step as Record<string, unknown>;
    for (const item of [record.toolResults, record.toolCalls].filter(Array.isArray).flat()) {
      if (!isToolLoadItem(item)) continue;
      collectLoadedToolNames(item, loaded);
    }
  }
  return [...loaded];
}

function isToolLoadItem(item: unknown): boolean {
  if (item === null || typeof item !== "object") return false;
  const record = item as Record<string, unknown>;
  const toolName =
    record.toolName ??
    (record.toolCall && typeof record.toolCall === "object"
      ? (record.toolCall as Record<string, unknown>).toolName
      : undefined);
  return toolName === "tool_load";
}

function collectLoadedToolNames(value: unknown, loaded: Set<string>, depth = 0): void {
  if (depth > 5 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) {
      collectLoadedToolNames(item, loaded, depth + 1);
    }
    return;
  }

  const record = value as Record<string, unknown>;
  const name = record.name;
  if (typeof name === "string" && name.length > 0) {
    loaded.add(name);
  }

  // The `tool_load` adapter returns `{ descriptors: [{ name, ... }], missing }`,
  // which the harness wraps as the AI-SDK tool result
  // `toolResults[i].output.modelVisible.descriptors[].name` (the plain-object
  // result is placed under `modelVisible` by `normalizeToolResult`, then under
  // `output` by `envelopeToOutput`). Without `modelVisible`/`descriptors` in
  // this traversal the walk dead-ends at `output` and never reaches the loaded
  // names — so a loaded tool is never promoted into `activeTools` and the model
  // can only re-`tool_search` in a loop, never calling the tool it just loaded.
  for (const key of [
    "output",
    "result",
    "data",
    "tools",
    "modelVisible",
    "descriptors",
  ]) {
    collectLoadedToolNames(record[key], loaded, depth + 1);
  }
}

/**
 * Compacts the messages array passed to `prepareStep` using the AI SDK's
 * `pruneMessages` primitive (ai@6.0.188), preserving tool-call/result pairs
 * and respecting an explicit message-based budget.
 *
 * Strategy:
 *   1. Strip tool-call / tool-result / approval content from any assistant or
 *      tool message that is older than the last `toolRetentionMessages`. The
 *      AI SDK guarantees that if a tool-call id appears in the retained tail,
 *      its matching tool-result is kept too (and vice versa).
 *   2. Strip reasoning content from every assistant message except the most
 *      recent one. Reasoning is expensive to ship and only useful for the
 *      currently-active turn.
 *   3. Drop messages whose content array becomes empty after pruning.
 *   4. If the resulting count still exceeds `maxMessages`, fall back to a
 *      head+tail trim at message boundaries. This is rare in practice because
 *      step 1 already collapses the bulk of tool noise, but it guarantees a
 *      hard cap on payload size.
 *
 * The function stays generic in `T` so callers in `prepareStep` (which the
 * AI SDK types as `ModelMessage[]`, but downstream callers may narrow further)
 * keep their existing typing. Internally we coerce to `ModelMessage[]` only
 * for the `pruneMessages` call.
 */
/**
 * P2-C — renamed from `compactTaskStepMessages` to better reflect the
 * function's role: it prepares the message history for the next agent step.
 * The internals delegate to AI SDK `pruneMessages`; the surrounding logic
 * (head/tail trim, orphan tool-part stripping) layers task-specific guardrails
 * on top.
 */
export function prepareStepMessages<T>(
  messages: readonly T[],
  options: {
    maxMessages?: number;
    headMessages?: number;
    tailMessages?: number;
    /**
     * Number of trailing messages that keep their full tool-call/result
     * content. Older messages are content-pruned but their non-tool parts
     * (text, files) are retained.
     */
    toolRetentionMessages?: number;
  } = {},
): readonly T[] {
  const maxMessages = options.maxMessages ?? DEFAULT_PREPARE_STEP_MAX_MESSAGES;
  const headMessages =
    options.headMessages ?? DEFAULT_PREPARE_STEP_HEAD_MESSAGES;
  const tailMessages =
    options.tailMessages ?? DEFAULT_PREPARE_STEP_TAIL_MESSAGES;
  const toolRetentionMessages =
    options.toolRetentionMessages ??
    DEFAULT_PREPARE_STEP_TOOL_RETENTION_MESSAGES;

  // Short-circuit: small histories never need pruning or trimming.
  if (messages.length <= toolRetentionMessages) {
    return messages;
  }

  // pruneMessages typings require ModelMessage[] (mutable). The agent always
  // passes ModelMessage[] here at runtime, so the cast is safe; we copy into
  // a fresh array to satisfy the non-readonly parameter.
  const pruned = pruneMessages({
    messages: messages as unknown as ModelMessage[],
    reasoning: "before-last-message",
    toolCalls: `before-last-${toolRetentionMessages}-messages`,
    emptyMessages: "remove",
  }) as unknown as readonly T[];

  if (pruned.length <= maxMessages) {
    return pruned;
  }

  // Hard cap. Trim the middle, then strip any tool part whose paired call or
  // result was removed by the slice. This keeps the count budget without
  // handing the model an SDK-invalid orphaned tool history.
  return removeOrphanToolParts([
    ...pruned.slice(0, headMessages),
    ...pruned.slice(-tailMessages),
  ]);
}

function removeOrphanToolParts<T>(messages: readonly T[]): readonly T[] {
  const calls = new Set<string>();
  const results = new Set<string>();
  for (const message of messages) {
    for (const part of getContentParts(message)) {
      const id = getToolCallId(part);
      if (!id) continue;
      const type = getPartType(part);
      if (type === "tool-call") calls.add(id);
      if (type === "tool-result") results.add(id);
    }
  }
  const pairedIds = new Set(
    [...calls].filter((id) => results.has(id)),
  );
  if (pairedIds.size === calls.size && pairedIds.size === results.size) {
    return messages;
  }

  const compacted: T[] = [];
  for (const message of messages) {
    const parts = getContentParts(message);
    if (parts.length === 0) {
      compacted.push(message);
      continue;
    }
    const nextParts = parts.filter((part) => {
      const type = getPartType(part);
      if (type !== "tool-call" && type !== "tool-result") return true;
      const id = getToolCallId(part);
      return id ? pairedIds.has(id) : false;
    });
    if (nextParts.length === parts.length) {
      compacted.push(message);
      continue;
    }
    if (nextParts.length === 0) continue;
    compacted.push({
      ...(message as Record<string, unknown>),
      content: nextParts,
    } as T);
  }
  return compacted;
}

function getContentParts(message: unknown): Array<Record<string, unknown>> {
  if (message === null || typeof message !== "object") return [];
  const content = (message as Record<string, unknown>).content;
  if (!Array.isArray(content)) return [];
  return content.filter(
    (part): part is Record<string, unknown> =>
      part !== null && typeof part === "object" && !Array.isArray(part),
  );
}

function getPartType(part: Record<string, unknown>): string {
  return typeof part.type === "string" ? part.type : "";
}

function getToolCallId(part: Record<string, unknown>): string | null {
  const value = part.toolCallId;
  return typeof value === "string" && value.length > 0 ? value : null;
}
