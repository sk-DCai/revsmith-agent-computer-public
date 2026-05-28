// Stale tool arg/result truncation for context compaction.
//
// Truncates large content in "older" messages (all but the last
// RECENT_MESSAGES_TO_KEEP) to a bounded preview. Does NOT create
// ResultRef entries — only replaces inline content with a human-readable
// note. ResultRef creation for conversation history is Phase 10 Chunk 3.

import { type HarnessMessage, preserveToolPairs } from "./preserve-tool-pairs.js";
import { MAX_INLINE_TEXT_BYTES } from "../tools/result-normalizer.js";
import { RECENT_MESSAGES_TO_KEEP } from "./threshold-policy.js";

export interface TruncateToolArgsOptions {
  readonly recentMessagesToKeep?: number; // default: RECENT_MESSAGES_TO_KEEP (10)
  readonly maxInlineBytes?: number;        // default: MAX_INLINE_TEXT_BYTES (4096)
}

function truncateContent(content: unknown, maxBytes: number): unknown {
  const serialized = (() => {
    try {
      return JSON.stringify(content);
    } catch {
      return "[unserializable]";
    }
  })();
  if (serialized.length <= maxBytes) return content;
  const preview = serialized.slice(0, Math.floor(maxBytes / 2));
  return `${preview}... [truncated: see result ref for full body]`;
}

export function truncateToolArgs(
  messages: ReadonlyArray<HarnessMessage>,
  options?: TruncateToolArgsOptions,
): ReadonlyArray<HarnessMessage> {
  const recentMessagesToKeep =
    options?.recentMessagesToKeep ?? RECENT_MESSAGES_TO_KEEP;
  const maxInlineBytes = options?.maxInlineBytes ?? MAX_INLINE_TEXT_BYTES;

  const splitIndex = Math.max(0, messages.length - recentMessagesToKeep);
  const older = messages.slice(0, splitIndex);
  const recent = messages.slice(splitIndex);

  const truncatedOlder: HarnessMessage[] = older.map((msg) => {
    if (msg.role === "assistant" || msg.role === "tool") {
      const truncated = truncateContent(msg.content, maxInlineBytes);
      if (truncated !== msg.content) {
        return { ...msg, content: truncated };
      }
    }
    return msg;
  });

  const result: HarnessMessage[] = [...truncatedOlder, ...recent];

  // Invariant check: preserveToolPairs must not drop any messages from result.
  const verified = preserveToolPairs(result);
  if (verified.length !== result.length) {
    throw new Error(
      "truncateToolArgs: tool-pair invariant broken after truncation — programmer error",
    );
  }

  return result;
}
