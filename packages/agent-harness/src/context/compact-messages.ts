// Synchronous compaction: token-estimate → apply truncateToolArgs if over threshold.
// This is the synchronous half of the compaction pipeline.
// The async half (offload + summarize) is triggered inside assembleContext
// when the async hooks are provided and the sync pass still leaves the
// estimate above threshold.

import { estimateTokens, type Tokenizer } from "./token-estimator.js";
import { createThresholdPolicy, type CompactionThresholdPolicy } from "./threshold-policy.js";
import { truncateToolArgs } from "./truncate-tool-args.js";
import type { HarnessMessage } from "./preserve-tool-pairs.js";

export interface CompactMessagesOptions {
  readonly policy?: CompactionThresholdPolicy;
  readonly tokenizer?: Tokenizer;
}

// Returns a function matching the compactMessages hook port signature:
// (messages: ReadonlyArray<unknown>, limits: { maxBytes?: number; maxMessages?: number }) => ReadonlyArray<unknown>
//
// If below threshold: returns messages unchanged.
// If at/above threshold: calls truncateToolArgs on messages cast as HarnessMessage[].
// The cast is safe because this factory is intended to be called with HarnessMessage arrays.
export function createCompactMessages(
  options?: CompactMessagesOptions,
): (
  messages: ReadonlyArray<unknown>,
  limits: { readonly maxBytes?: number; readonly maxMessages?: number },
) => ReadonlyArray<unknown> {
  const policy = options?.policy ?? createThresholdPolicy();
  const tokenizer = options?.tokenizer;

  return function compactMessages(
    messages: ReadonlyArray<unknown>,
    _limits: { readonly maxBytes?: number; readonly maxMessages?: number },
  ): ReadonlyArray<unknown> {
    const estimated = estimateTokens(messages, tokenizer);
    if (!policy.shouldCompact(estimated)) {
      return messages;
    }
    // Cast to HarnessMessage for structural operations.
    // The caller is responsible for passing well-formed HarnessMessage arrays.
    return truncateToolArgs(messages as ReadonlyArray<HarnessMessage>, {
      recentMessagesToKeep: policy.recentMessagesToKeep,
    });
  };
}
