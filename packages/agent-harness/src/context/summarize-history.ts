// Summary generation for context compaction.
//
// Calls generateText() (injected) to produce a focused summary of older
// messages before offloading them to VFS. Uses offloadHistory (Chunk 3)
// internally to persist the original messages.
//
// generateText is injected — not imported from "ai" at module scope —
// so tests can mock it without network calls.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";
import {
  offloadHistory,
  type OffloadHistoryDeps,
  type OffloadHistoryResult,
} from "./offload-history.js";
import type { HarnessMessage } from "./preserve-tool-pairs.js";

// The minimal generateText signature the harness depends on.
// The caller passes the full AI SDK generateText; only these fields are used.
export interface GenerateTextFn {
  (args: {
    model: unknown;
    messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
    maxTokens?: number;
  }): Promise<{ text: string }>;
}

export interface SummarizeHistoryDeps {
  // Injected so tests can mock without network calls.
  readonly generateText: GenerateTextFn;
  // AI SDK LanguageModel — opaque at harness layer. Passed through to generateText.
  readonly model: unknown;
  // Forwarded to offloadHistory.
  readonly offloadDeps: OffloadHistoryDeps;
}

export interface SummarizeHistoryResult {
  // "[Conversation summary — history offloaded to VFS]\n\n" + summary text
  readonly summary: string;
  readonly offloadedPath: string;
  readonly offloadedMessageCount: number;
  readonly offloadedByteCount: number;
}

const SUMMARY_PREFIX =
  "[Conversation summary — history offloaded to VFS]\n\n";

const SERIALIZATION_CAP_BYTES = 32 * 1024; // 32 KB
const MAX_SUMMARY_CHARS = 4000; // ~1000 tokens

// Delimiter chosen to be extremely unlikely in any conversation content.
// Prevents prompt injection via </messages> or similar closing tags.
const MSG_DELIMITER = "---BEGIN_CONVERSATION_HISTORY_a1b2c3d4---";
const MSG_DELIMITER_END = "---END_CONVERSATION_HISTORY_a1b2c3d4---";

export async function summarizeHistory(
  messages: ReadonlyArray<HarnessMessage>,
  deps: SummarizeHistoryDeps,
): Promise<Result<SummarizeHistoryResult, HarnessError>> {
  // Step 1: Offload older messages to VFS.
  const offloadResult = await offloadHistory(messages, deps.offloadDeps);
  if (offloadResult.isErr()) {
    return err(offloadResult.error);
  }

  const offloaded: OffloadHistoryResult = offloadResult.value;

  // Step 2: If nothing was offloaded, return empty summary immediately.
  if (offloaded.offloadedMessageCount === 0) {
    return ok({
      summary: "",
      offloadedPath: "",
      offloadedMessageCount: 0,
      offloadedByteCount: 0,
    });
  }

  // Step 3: Serialize the exact offloaded messages (not a front-slice of the
  // original list, which would be wrong when Direction-2 promotion moves a
  // non-contiguous message out of older).
  const serialized = JSON.stringify(offloaded.offloadedMessages, null, 2).slice(
    0,
    SERIALIZATION_CAP_BYTES,
  );

  // Step 4: Build the summary prompt. Content is wrapped with unique delimiters
  // to prevent prompt injection via XML-like closing tags in the conversation.
  const prompt = `You are summarizing a conversation for an AI agent. Produce a concise summary
(max 400 words) covering:
1. The user's primary goal
2. Steps already completed
3. Key facts, file paths, and decisions made
4. Any pending work the agent was about to do

Conversation to summarize:
${MSG_DELIMITER}
${serialized}
${MSG_DELIMITER_END}

Return ONLY the summary text, no preamble.`;

  // Step 5: Call the injected generateText; wrap throws into vendor_error.
  let generatedText: string;
  try {
    const result = await deps.generateText({
      model: deps.model,
      messages: [{ role: "user", content: prompt }],
      maxTokens: 600,
    });
    // Cap generated text to prevent a misbehaving LLM from bloating the context.
    generatedText = result.text.slice(0, MAX_SUMMARY_CHARS);
  } catch (e) {
    return err({
      kind: "vendor_error",
      vendor: "ai_sdk",
      message: e instanceof Error ? e.message : "generateText failed",
    });
  }

  // Step 6: Return the prefixed summary with offload metadata.
  return ok({
    summary: SUMMARY_PREFIX + generatedText,
    offloadedPath: offloaded.offloadedPath,
    offloadedMessageCount: offloaded.offloadedMessageCount,
    offloadedByteCount: offloaded.offloadedByteCount,
  });
}
