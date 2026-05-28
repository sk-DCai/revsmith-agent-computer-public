import { describe, expect, it } from "vitest";
import {
  CHARS_PER_TOKEN,
  defaultTokenizer,
  estimateTokens,
} from "./token-estimator.js";
import {
  COMPACTION_TRIGGER_RATIO,
  DEFAULT_CONTEXT_TOKEN_LIMIT,
  RECENT_MESSAGES_TO_KEEP,
  createThresholdPolicy,
} from "./threshold-policy.js";

describe("estimateTokens", () => {
  it("returns 0 for an empty array", () => {
    expect(estimateTokens([])).toBe(0);
  });

  it("counts tokens correctly for a small known array", () => {
    // JSON.stringify("abcd") === '"abcd"' which is 6 chars → Math.ceil(6/4) = 2
    const result = estimateTokens(["abcd"]);
    const json = JSON.stringify("abcd");
    expect(result).toBe(Math.ceil(json.length / CHARS_PER_TOKEN));
  });

  it("does not throw and falls back to [unserializable] for non-serializable content", () => {
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect(() => estimateTokens([circular])).not.toThrow();
    // "[unserializable]" is 16 chars → Math.ceil(16/4) = 4
    expect(estimateTokens([circular])).toBe(
      Math.ceil("[unserializable]".length / CHARS_PER_TOKEN),
    );
  });

  it("uses custom tokenizer when provided", () => {
    const customTokenizer = { countTokens: (_text: string) => 42 };
    expect(estimateTokens([{ a: 1 }], customTokenizer)).toBe(42);
  });
});

describe("defaultTokenizer", () => {
  it("returns 1 for a 4-char string (Math.ceil(4/4) = 1)", () => {
    expect(defaultTokenizer().countTokens("1234")).toBe(1);
  });

  it("rounds up for non-divisible lengths", () => {
    expect(defaultTokenizer().countTokens("12345")).toBe(2);
  });
});

describe("createThresholdPolicy — defaults", () => {
  it("has correct default tokenLimit", () => {
    expect(createThresholdPolicy().tokenLimit).toBe(DEFAULT_CONTEXT_TOKEN_LIMIT);
  });

  it("has correct default triggerRatio", () => {
    expect(createThresholdPolicy().triggerRatio).toBe(COMPACTION_TRIGGER_RATIO);
  });

  it("has correct default recentMessagesToKeep", () => {
    expect(createThresholdPolicy().recentMessagesToKeep).toBe(
      RECENT_MESSAGES_TO_KEEP,
    );
  });

  it("shouldCompact(80001) returns true", () => {
    const policy = createThresholdPolicy();
    expect(policy.shouldCompact(80_001)).toBe(true);
  });

  it("shouldCompact(79999) returns false", () => {
    const policy = createThresholdPolicy();
    expect(policy.shouldCompact(79_999)).toBe(false);
  });

  it("shouldCompact(80000) returns true (threshold is inclusive)", () => {
    const policy = createThresholdPolicy();
    expect(policy.shouldCompact(80_000)).toBe(true);
  });
});

describe("createThresholdPolicy — validation", () => {
  it("throws when triggerRatio is 0", () => {
    expect(() => createThresholdPolicy({ triggerRatio: 0 })).toThrow();
  });

  it("throws when triggerRatio exceeds 1", () => {
    expect(() => createThresholdPolicy({ triggerRatio: 1.1 })).toThrow();
  });

  it("accepts triggerRatio of exactly 1", () => {
    expect(() => createThresholdPolicy({ triggerRatio: 1 })).not.toThrow();
  });
});

describe("createThresholdPolicy — overrides", () => {
  it("applies tokenLimit and triggerRatio overrides", () => {
    const policy = createThresholdPolicy({ tokenLimit: 1000, triggerRatio: 0.5 });
    expect(policy.compactionThreshold()).toBe(500);
  });

  it("applies recentMessagesToKeep override", () => {
    const policy = createThresholdPolicy({ recentMessagesToKeep: 5 });
    expect(policy.recentMessagesToKeep).toBe(5);
  });
});
