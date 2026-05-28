import { describe, expect, it } from "vitest";
import { createCompactMessages } from "./compact-messages.js";
import { createThresholdPolicy } from "./threshold-policy.js";
import type { HarnessMessage } from "./preserve-tool-pairs.js";

const EMPTY_LIMITS = {};

describe("createCompactMessages", () => {
  it("returns messages unchanged (same array) when below threshold", () => {
    // Default threshold is 80,000 tokens — a tiny message won't trigger it.
    const compact = createCompactMessages();
    const messages: HarnessMessage[] = [
      { id: "m1", role: "user", content: "hello" },
    ];
    const result = compact(messages, EMPTY_LIMITS);
    // Should be the exact same reference since no compaction occurred.
    expect(result).toBe(messages);
  });

  it("returns messages unchanged when empty", () => {
    const compact = createCompactMessages();
    const messages: HarnessMessage[] = [];
    const result = compact(messages, EMPTY_LIMITS);
    expect(result).toBe(messages);
  });

  it("applies truncateToolArgs when estimate exceeds threshold", () => {
    // Use a policy with a very low token limit so a small message triggers it.
    const policy = createThresholdPolicy({ tokenLimit: 10, triggerRatio: 1.0 });
    const compact = createCompactMessages({ policy });

    // Build 20 messages — the last 10 are "recent" and won't be truncated,
    // but the older ones have large content that will be truncated.
    const messages: HarnessMessage[] = Array.from({ length: 20 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      // Large content for older messages so they get truncated.
      content: "x".repeat(200),
    }));

    const result = compact(messages, EMPTY_LIMITS);
    // Result should be different from input since truncation occurred.
    expect(result).not.toBe(messages);
    expect(result).toHaveLength(messages.length);
  });

  it("triggers compaction with a single large message using custom low threshold", () => {
    // 40 chars / 4 = 10 tokens exactly; triggerRatio 1.0 means >= 10 triggers.
    const policy = createThresholdPolicy({ tokenLimit: 10, triggerRatio: 1.0 });
    const compact = createCompactMessages({ policy });

    // One message with content that makes the JSON > 40 chars.
    const messages: ReadonlyArray<unknown> = [
      { id: "m1", role: "user", content: "x".repeat(100) },
    ];

    const result = compact(messages, EMPTY_LIMITS);
    // truncateToolArgs is called: with only 1 message that is "recent" (within last 10),
    // the older slice is empty so content is preserved — but the array is rebuilt.
    expect(result).toHaveLength(1);
  });

  it("accepts and ignores the limits parameter", () => {
    const compact = createCompactMessages();
    const messages: HarnessMessage[] = [
      { id: "m1", role: "user", content: "hi" },
    ];
    // Should not throw; limits are accepted by the signature.
    expect(() =>
      compact(messages, { maxBytes: 1000, maxMessages: 50 }),
    ).not.toThrow();
  });

  it("returned function satisfies the compactMessages hook port signature", () => {
    const compact = createCompactMessages();
    // Type-level check: the function accepts ReadonlyArray<unknown> and returns ReadonlyArray<unknown>.
    const messages: ReadonlyArray<unknown> = [{ id: "x" }];
    const result: ReadonlyArray<unknown> = compact(messages, {
      maxBytes: 512,
      maxMessages: 10,
    });
    expect(Array.isArray(result)).toBe(true);
  });
});
