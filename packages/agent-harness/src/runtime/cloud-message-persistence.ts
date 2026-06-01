// Cloud message-boundary persistence (Phase W4).
//
// THE PROBLEM THIS SOLVES
// --------------------------------------------------------------------------
// The shared turn loop (`runAgentTurn` in `@revsmith/agent-core`) persists
// NOTHING renderable via its `projectionWriter` path: it calls
// `projectionWriter.writeMessageTimeline({ eventType: "message.created" })`,
// and the Convex projection writer ALWAYS returns `err` for a bare
// `message.created` (it only persists a body-bearing `commit.batch`). So
// message-boundary persistence MUST happen INSIDE the `StreamWriter.run
// AgentStream` impl — exactly like the desktop (`start-run.ts`) and the old
// worker (`persist-ui-messages.ts`) do it.
//
// THE BOUNDARY
// --------------------------------------------------------------------------
// A `result.toUIMessageStream()` readable carries one or more assistant
// messages, each delimited by a `{ type: "start" }` … `{ type: "finish" }`
// envelope pair (verified against `UIMessageChunk` in ai@6.0.188). A single
// workflow run can produce MULTIPLE assistant messages (msg → tools → msg →
// tools → msg = 3 messages), so the stream is `start…finish start…finish
// start…finish`. We split the chunk stream on those envelopes, project each
// per-message segment via `projectLiveUiMessageStream`, and persist ONE
// `commit.batch` part per finalized assistant message — at the `finish`
// boundary, as each message finalizes, NOT in one dump at run completion.
// Tool/reasoning/status/token stream parts are intentionally filtered out here:
// they are action-memory only for the cloud runtime and are never durable
// Convex transcript state.
//
// IDEMPOTENCY
// --------------------------------------------------------------------------
// `commitSeq` is a monotonic counter incremented per finalized message (starts
// at 1). `requestId = <agentRunId>:<commitSeq>:message_timeline`. The mutation
// is idempotent on the per-row `requestId`, so a re-applied batch collapses to
// a no-op. Tool/reasoning parts are NEVER persisted as separate rows or inside
// the assistant row — `assistantDurableUiParts` keeps only final renderable
// content parts before the Convex sink ever sees the batch.
//
// CONVEX-SAFETY (W0.5): imports ONLY `ai` + local safe modules
// (`../stream/live-ui-projection.js`). No `@workflow/ai`, no `better-sqlite3`,
// no `node:*`. Re-exported from the Convex-safe `convex-runtime` barrel and
// bundled into the V8 isolate by W4's cloud action.

import type { UIMessage, UIMessageChunk } from "ai";
import { projectLiveUiMessageStream } from "../stream/live-ui-projection.js";

/**
 * One finalized assistant message mapped to a `commit.batch` part — the exact
 * shape `internal.messages.internalPersistBatch` expects in its `parts[]`.
 * `uiParts` carries only durable assistant content parts. Tool/reasoning/status
 * stream details stay ephemeral in the action.
 */
export interface CommitBatchPersistPart {
  readonly messageId: string;
  readonly role: "assistant";
  readonly kind: "chat";
  readonly uiParts: readonly unknown[];
}

/**
 * One `internal.messages.internalPersistBatch` call payload. The action wires
 * `conversationId`/`employeeId`/`orgId`/`taskId` from the run record; this
 * helper supplies the per-boundary `agentRunId`/`commitSeq`/`requestId`/`parts`.
 */
export interface CommitBatchPersistArgs {
  readonly conversationId: string;
  readonly employeeId: string;
  readonly orgId: string;
  readonly agentRunId: string;
  readonly commitSeq: number;
  readonly requestId: string;
  readonly taskId?: string;
  readonly parts: readonly CommitBatchPersistPart[];
}

/**
 * The persistence sink. The action passes a closure that calls
 * `ctx.runMutation(internal.messages.internalPersistBatch, args)`.
 */
export type CommitBatchPersistSink = (
  args: CommitBatchPersistArgs,
) => Promise<unknown>;

export interface PersistFinalizedMessagesArgs {
  /** The readable from `result.toUIMessageStream()`. */
  readonly stream: ReadableStream<UIMessageChunk>;
  /** Stable run id (the workflowRunId). Keys `agentRunId` + `requestId`. */
  readonly agentRunId: string;
  /** Conversation the run belongs to. */
  readonly conversationId: string;
  /** Employee the run runs as. */
  readonly employeeId: string;
  /** Org the run belongs to. */
  readonly orgId: string;
  /** Optional product task row. */
  readonly taskId?: string;
  /** The persistence sink (→ `internal.messages.internalPersistBatch`). */
  readonly persist: CommitBatchPersistSink;
  /** Optional observer for stream/flush errors (best-effort logging). */
  readonly onError?: (error: unknown) => void;
}

export interface PersistFinalizedMessagesResult {
  /** Number of persist sink calls (= number of non-empty finalized messages). */
  readonly persistedCount: number;
}

const MESSAGE_START = "start";
const MESSAGE_FINISH = "finish";

interface OpenSegment {
  readonly writer: WritableStreamDefaultWriter<UIMessageChunk>;
  readonly done: Promise<void>;
  readonly snapshot: { finalized: UIMessage | null };
  readonly commitSeq: number;
}

/**
 * Drain a `toUIMessageStream()` readable, split it into per-message segments at
 * the `start`/`finish` envelope boundaries, and persist ONE `commit.batch` part
 * per finalized assistant message via `persist`.
 *
 * `commitSeq` increments once per opened message segment, so a 3-message run
 * makes (up to) 3 persist calls with commitSeq 1, 2, 3 — at the 3 boundaries,
 * as each message finalizes (not all at the end). An empty/non-renderable
 * segment is NOT persisted.
 */
export async function persistFinalizedAssistantMessages(
  args: PersistFinalizedMessagesArgs,
): Promise<PersistFinalizedMessagesResult> {
  let commitSeq = 0;
  let persistedCount = 0;
  let segment: OpenSegment | null = null;

  const openSegment = (segmentCommitSeq: number): OpenSegment => {
    const transform = new TransformStream<UIMessageChunk, UIMessageChunk>();
    const writer = transform.writable.getWriter();
    const messageId = `${args.agentRunId}:${segmentCommitSeq}:message`;
    const snapshot: { finalized: UIMessage | null } = { finalized: null };
    const done = projectLiveUiMessageStream({
      messageId,
      stream: transform.readable,
      ...(args.onError ? { onError: args.onError } : {}),
      flush: async (message: UIMessage) => {
        // Capture the latest snapshot; the terminal flush carries the finalized
        // message. We persist once, after the segment closes, from this
        // captured snapshot — exactly one persist per message boundary.
        snapshot.finalized = message;
      },
    }).catch((error) => {
      args.onError?.(error);
      throw error;
    });
    return { writer, done, snapshot, commitSeq: segmentCommitSeq };
  };

  const closeSegment = async (seg: OpenSegment): Promise<void> => {
    await seg.writer.close();
    await seg.done;
    const finalized = seg.snapshot.finalized;
    if (!finalized) return;
    const uiParts = assistantDurableUiParts(finalized);
    // Empty/non-renderable assistant messages are skipped on the Convex side;
    // skip the persist call entirely so we never count an empty boundary.
    if (uiParts.length === 0) return;
    const requestId = `${args.agentRunId}:${seg.commitSeq}:message_timeline`;
    const part: CommitBatchPersistPart = {
      messageId: `${args.agentRunId}:${seg.commitSeq}:message`,
      role: "assistant",
      kind: "chat",
      uiParts,
    };
    try {
      await args.persist({
        conversationId: args.conversationId,
        employeeId: args.employeeId,
        orgId: args.orgId,
        agentRunId: args.agentRunId,
        commitSeq: seg.commitSeq,
        requestId,
        ...(args.taskId !== undefined ? { taskId: args.taskId } : {}),
        parts: [part],
      });
      persistedCount += 1;
    } catch (error) {
      args.onError?.(error);
      throw error;
    }
  };

  const reader = args.stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const type = (value as { type?: unknown }).type;

      if (type === MESSAGE_START) {
        // Defensive: a malformed stream could emit a second `start` without a
        // `finish`. Close the dangling segment first so we never lose it.
        if (segment) {
          await closeSegment(segment);
          segment = null;
        }
        commitSeq += 1;
        segment = openSegment(commitSeq);
        // Forward the `start` chunk so the projector's `readUIMessageStream`
        // threads message metadata.
        await segment.writer.write(value);
        continue;
      }

      if (type === MESSAGE_FINISH) {
        if (segment) {
          await segment.writer.write(value);
          const closing = segment;
          segment = null;
          await closeSegment(closing);
        }
        continue;
      }

      // Body chunk (text/reasoning/tool/step/data) — forward to the open
      // segment. Chunks outside a segment (no preceding `start`) are dropped;
      // the AI SDK always brackets content with start/finish.
      if (segment) {
        await segment.writer.write(value);
      }
    }
  } finally {
    reader.releaseLock();
    // Close any dangling segment (stream ended without a trailing `finish`).
    if (segment) {
      await closeSegment(segment);
      segment = null;
    }
  }

  return { persistedCount };
}

/**
 * Extract only the finalized assistant message parts that belong in durable
 * transcript replay. W4's cloud runtime does not persist tool/reasoning/status
 * stream parts to Convex.
 */
function assistantDurableUiParts(message: UIMessage): readonly unknown[] {
  const parts = (message as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) return [];
  return parts.filter(isDurableAssistantPart);
}

function isDurableAssistantPart(part: unknown): boolean {
  if (part === null || typeof part !== "object") return false;
  const type = (part as { type?: unknown }).type;
  if (type === "text") {
    return typeof (part as { text?: unknown }).text === "string";
  }
  if (type === "file") return true;
  return false;
}
