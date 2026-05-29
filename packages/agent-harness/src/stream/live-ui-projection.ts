// Live UI-message projection: finalizes a `UIMessageChunk` stream into ordered
// `UIMessage` snapshots and flushes them at part boundaries (status / tool /
// reasoning-end / text-end / timer / final).
//
// Phase 16 Owner 2 (worker-side persistence bridge): this projection used to
// live in `apps/web/src/workflows/_lib/liveUiProjection.ts` and was driven by
// the WEB chat-stream route teeing the worker `Run.readable`. It is
// runtime-neutral — it only consumes AI-SDK stream primitives — so it now lives
// here in `@revsmith/agent-harness` where both the worker (`apps/agent-worker`)
// and the (soon-to-be-deleted) web route can import it. The worker drives this
// over its own UI-message stream and flushes finalized messages to Convex; the
// behavior + flush contract is unchanged from the web path.

import {
  isDataUIPart,
  isReasoningUIPart,
  isTextUIPart,
  isToolUIPart,
  readUIMessageStream,
  type UIMessage,
  type UIMessageChunk,
} from "ai";

const DEFAULT_FLUSH_INTERVAL_MS = 750;

export type LiveProjectionFlushReason =
  | "status"
  | "tool-start"
  | "tool-input"
  | "tool-output"
  | "reasoning-end"
  | "text-end"
  | "timer"
  | "final";

export interface LiveUiProjectionOptions {
  readonly messageId: string;
  readonly stream: ReadableStream<UIMessageChunk>;
  readonly flushIntervalMs?: number;
  readonly flush: (
    message: UIMessage,
    reason: LiveProjectionFlushReason,
  ) => Promise<void>;
  readonly onError?: (error: unknown) => void;
}

export async function projectLiveUiMessageStream({
  messageId,
  stream,
  flushIntervalMs = DEFAULT_FLUSH_INTERVAL_MS,
  flush,
  onError,
}: LiveUiProjectionOptions): Promise<void> {
  const projectionStream = readUIMessageStream({
    message: {
      id: messageId,
      role: "assistant",
      parts: [],
    } as UIMessage,
    stream,
    onError,
  });

  let latestMessage: UIMessage | null = null;
  let lastFlushedSignature = "";
  let lastBoundaryKey = "";
  let lastFlushAt = 0;
  let flushQueue = Promise.resolve();

  async function flushSnapshot(reason: LiveProjectionFlushReason) {
    const snapshot = latestMessage
      ? forceMessageId(latestMessage, messageId)
      : null;
    if (!snapshot || !hasProjectionParts(snapshot)) {
      return;
    }
    const signature = snapshotSignature(snapshot);
    if (signature === lastFlushedSignature && reason !== "final") {
      return;
    }

    lastFlushedSignature = signature;
    lastFlushAt = Date.now();
    flushQueue = flushQueue.then(() => flush(snapshot, reason));
    await flushQueue;
  }

  try {
    for await (const snapshot of projectionStream) {
      latestMessage = forceMessageId(snapshot, messageId);
      const reason = flushReasonForSnapshot({
        message: latestMessage,
        flushIntervalMs,
        lastFlushAt,
        lastBoundaryKey,
      });
      if (!reason) {
        continue;
      }
      const boundaryKey = projectionBoundaryKey(latestMessage);
      if (boundaryKey) {
        lastBoundaryKey = boundaryKey;
      }
      await flushSnapshot(reason);
    }
  } catch (error) {
    onError?.(error);
  }
  await flushSnapshot("final");
}

function forceMessageId(message: UIMessage, messageId: string): UIMessage {
  return message.id === messageId ? message : { ...message, id: messageId };
}

function hasProjectionParts(message: UIMessage): boolean {
  return (message.parts ?? []).some((part) => {
    if (isTextUIPart(part) || isReasoningUIPart(part)) {
      return part.text.length > 0;
    }
    if (isToolUIPart(part)) {
      return true;
    }
    if (isDataUIPart(part) && part.type === "data-status") {
      return true;
    }
    return isDataUIPart(part);
  });
}

function snapshotSignature(message: UIMessage): string {
  return JSON.stringify({
    metadata: message.metadata,
    parts: message.parts,
  });
}

function flushReasonForSnapshot({
  message,
  flushIntervalMs,
  lastFlushAt,
  lastBoundaryKey,
}: {
  readonly message: UIMessage;
  readonly flushIntervalMs: number;
  readonly lastFlushAt: number;
  readonly lastBoundaryKey: string;
}): LiveProjectionFlushReason | null {
  const boundaryKey = projectionBoundaryKey(message);
  if (boundaryKey && boundaryKey !== lastBoundaryKey) {
    if (boundaryKey.startsWith("status:")) return "status";
    if (boundaryKey.startsWith("tool-start:")) return "tool-start";
    if (boundaryKey.startsWith("tool-input:")) return "tool-input";
    if (boundaryKey.startsWith("tool-output:")) return "tool-output";
    if (boundaryKey.startsWith("reasoning-end:")) return "reasoning-end";
    if (boundaryKey.startsWith("text-end:")) return "text-end";
  }
  if (lastFlushAt === 0 || Date.now() - lastFlushAt >= flushIntervalMs) {
    return "timer";
  }
  return null;
}

function projectionBoundaryKey(message: UIMessage): string | null {
  const parts = message.parts ?? [];
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (!part) {
      continue;
    }
    if (isDataUIPart(part) && part.type === "data-status") {
      const status = (part as { data?: { status?: unknown } }).data?.status;
      return `status:${String(status ?? "unknown")}`;
    }
    if (isToolUIPart(part)) {
      const record = part as Record<string, unknown>;
      const toolCallId = String(record.toolCallId ?? index);
      const state = String(record.state ?? "unknown");
      if (state === "input-streaming") {
        return `tool-start:${toolCallId}`;
      }
      if (state === "input-available") {
        return `tool-input:${toolCallId}:${stableJson(record.input)}`;
      }
      if (
        state === "output-available" ||
        state === "output-error" ||
        state === "output-denied"
      ) {
        return `tool-output:${toolCallId}:${state}:${stableJson(record.output)}:${String(record.errorText ?? "")}`;
      }
      return `tool-output:${toolCallId}:${state}`;
    }
    if (isReasoningUIPart(part)) {
      if (part.state === "done") {
        return `reasoning-end:${index}:${part.text.length}`;
      }
      continue;
    }
    if (isTextUIPart(part)) {
      if (part.state === "done") {
        return `text-end:${index}:${part.text.length}`;
      }
      continue;
    }
  }
  return null;
}

function stableJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
