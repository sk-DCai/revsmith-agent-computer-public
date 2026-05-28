// Conversation history offload for context compaction.
//
// Serializes "older" messages (all but last RECENT_MESSAGES_TO_KEEP) to a
// JSON-fenced markdown blob and writes it to:
//   /conversation_history/{agentThreadId}/{eventSeq}.md
//
// Returns the remaining (recent) messages plus offload metadata. Does NOT
// create ResultRef store entries — uses VFS write directly.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";
import type { AgentRunId, AgentThreadId } from "../runtime/run-config.js";
import type { VfsBackend } from "../vfs/protocol.js";
import { type HarnessMessage, preserveToolPairs } from "./preserve-tool-pairs.js";
import { RECENT_MESSAGES_TO_KEEP } from "./threshold-policy.js";

export interface OffloadHistoryDeps {
  readonly vfs: VfsBackend;
  readonly agentThreadId: AgentThreadId;
  readonly agentRunId: AgentRunId;
  readonly eventSeq: number;
}

export interface OffloadHistoryResult {
  readonly remainingMessages: ReadonlyArray<HarnessMessage>;
  // The exact set of messages written to VFS. Accurate even when Direction-2
  // tool-pair promotion removes non-contiguous messages from the older slice.
  readonly offloadedMessages: ReadonlyArray<HarnessMessage>;
  readonly offloadedPath: string;
  readonly offloadedMessageCount: number;
  readonly offloadedByteCount: number;
}

export async function offloadHistory(
  messages: ReadonlyArray<HarnessMessage>,
  deps: OffloadHistoryDeps,
): Promise<Result<OffloadHistoryResult, HarnessError>> {
  const splitPoint = Math.max(0, messages.length - RECENT_MESSAGES_TO_KEEP);

  // Nothing to offload — all messages fit in the recent window.
  if (splitPoint === 0) {
    return ok({
      remainingMessages: messages,
      offloadedMessages: [],
      offloadedPath: "",
      offloadedMessageCount: 0,
      offloadedByteCount: 0,
    });
  }

  let older: ReadonlyArray<HarnessMessage> = messages.slice(0, splitPoint);
  let recent: ReadonlyArray<HarnessMessage> = messages.slice(splitPoint);

  // Ensure tool-pair integrity in two directions:
  //
  // Direction 1 — orphan tool results in `older`:
  //   A tool message in `older` whose assistant pair is NOT also in `older`
  //   is an orphan. preserveToolPairs drops these; move the dropped messages
  //   to the front of `recent` so the pair remains together.
  const safeOlder = preserveToolPairs(older);
  if (safeOlder.length < older.length) {
    const safeOlderIds = new Set(safeOlder.map((m) => m.id));
    const moved = older.filter((m) => !safeOlderIds.has(m.id));
    older = safeOlder;
    recent = [...moved, ...recent];
  }

  // Direction 2 — assistant messages in `older` with unresolved tool calls in `recent`:
  //   Collect all toolCallIds referenced by tool messages at the head of `recent`,
  //   then check if any assistant in `older` announces those ids. If so, move
  //   those assistants (and any earlier tool messages they depend on) to the
  //   front of `recent` to keep the pair together.
  const recentToolCallIds = new Set<string>();
  for (const msg of recent) {
    if (msg.role === "tool" && msg.toolCallId !== undefined) {
      recentToolCallIds.add(msg.toolCallId);
    }
  }

  if (recentToolCallIds.size > 0) {
    // Walk `older` in reverse and collect assistant messages that announce
    // any of the toolCallIds referenced in `recent`.
    const toPromote = new Set<string>();
    for (const msg of older) {
      if (msg.role === "assistant" && msg.toolCalls !== undefined) {
        for (const call of msg.toolCalls) {
          if (recentToolCallIds.has(call.toolCallId)) {
            toPromote.add(msg.id);
            break;
          }
        }
      }
    }

    if (toPromote.size > 0) {
      const promoted = older.filter((m) => toPromote.has(m.id));
      older = older.filter((m) => !toPromote.has(m.id));
      recent = [...promoted, ...recent];
    }
  }

  // If everything was moved to recent, nothing to offload.
  if (older.length === 0) {
    return ok({
      remainingMessages: messages,
      offloadedMessages: [],
      offloadedPath: "",
      offloadedMessageCount: 0,
      offloadedByteCount: 0,
    });
  }

  const path = `/conversation_history/${deps.agentThreadId}/${deps.eventSeq}.md`;

  const content = [
    "# Conversation History Segment",
    "",
    `Offloaded at run: ${deps.agentRunId}`,
    `Event seq: ${deps.eventSeq}`,
    `Messages: ${older.length}`,
    "",
    "```json",
    JSON.stringify(older, null, 2),
    "```",
    "",
  ].join("\n");

  const bytes = new TextEncoder().encode(content);

  const writeResult = await deps.vfs.write({
    path,
    bytes,
    mediaType: "text/markdown",
    exclusive: false,
  });

  if (writeResult.isErr()) {
    return err(writeResult.error);
  }

  return ok({
    remainingMessages: recent,
    offloadedMessages: older,
    offloadedPath: path,
    offloadedMessageCount: older.length,
    offloadedByteCount: bytes.byteLength,
  });
}
