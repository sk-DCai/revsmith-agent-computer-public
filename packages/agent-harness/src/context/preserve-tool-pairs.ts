// Pure tool-pair preservation helper.
//
// AI SDK message lists must keep each tool-call paired with its tool-result;
// truncation or compaction that drops one without the other corrupts the
// transcript. This helper is the only piece of context-policy code Phase 04
// ships because it has no policy of its own - it is a pure structural
// invariant.
//
// Behavior:
//   - Tool messages (role === "tool") that reference a `toolCallId` for which
//     no preceding assistant tool-call exists in the SAME input list are
//     dropped.
//   - Assistant messages with tool-calls are kept intact. Unresolved tool
//     calls (no matching subsequent tool message) are NOT pruned at this
//     layer; that policy belongs to Phase 10 compaction.
//   - Survivors keep their original relative order.
//   - The function is pure: input is not mutated; a NEW array is returned.
//
// We intentionally do not import AI SDK message types here. The harness layer
// treats `content` as opaque (`unknown`) so this helper remains zero-cost to
// retarget across AI SDK versions.

export interface HarnessMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly toolCallId?: string;
  readonly toolCalls?: ReadonlyArray<{
    readonly toolCallId: string;
    readonly toolName: string;
  }>;
  readonly content: unknown;
}

export function preserveToolPairs(
  messages: ReadonlyArray<HarnessMessage>,
): ReadonlyArray<HarnessMessage> {
  // First pass: collect all toolCallIds that any assistant message announces.
  // We treat the list as an ordered transcript; for a tool message at index i
  // to be a valid pair, an assistant message at some index j < i must
  // announce its `toolCallId`.
  const announcedBefore = new Set<string>();
  const result: HarnessMessage[] = [];

  for (const msg of messages) {
    if (msg.role === "tool") {
      const callId = msg.toolCallId;
      if (callId !== undefined && announcedBefore.has(callId)) {
        result.push(msg);
      }
      // Orphan tool message - drop silently. Phase 10 may grow a warning hook.
      continue;
    }

    // Non-tool message: keep intact, and if it's an assistant with tool calls
    // register them so subsequent tool messages can pair.
    result.push(msg);
    if (msg.role === "assistant" && msg.toolCalls !== undefined) {
      for (const c of msg.toolCalls) {
        announcedBefore.add(c.toolCallId);
      }
    }
  }

  return result;
}
