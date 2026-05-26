import { describe, expect, it } from "vitest";
import {
  buildActiveWorkFragment,
  buildContextTailFragment,
  buildDesignSystemFragment,
  buildMemoryDigestFragment,
  buildPendingApprovalsFragment,
  buildRunningBriefFragment,
  buildSystemRulesFragment,
  buildToolIntroFragment,
} from "../fragment-builders.js";
import { PROMPT_FRAGMENT_TEXT_MAX_CHARS } from "../prompt-fragment.js";

describe("buildSystemRulesFragment", () => {
  it("returns a system_rules fragment with the supplied text", () => {
    const f = buildSystemRulesFragment("be helpful");
    expect(f.kind).toBe("system_rules");
    expect(f.text).toBe("be helpful");
  });

  it("trims surrounding whitespace", () => {
    const f = buildSystemRulesFragment("  hello  ");
    expect(f.text).toBe("hello");
  });

  it("throws on empty input", () => {
    expect(() => buildSystemRulesFragment("")).toThrow();
    expect(() => buildSystemRulesFragment("   ")).toThrow();
  });

  it("truncates text longer than the cap and appends an ellipsis", () => {
    const big = "x".repeat(PROMPT_FRAGMENT_TEXT_MAX_CHARS + 200);
    const f = buildSystemRulesFragment(big);
    expect(f.text.length).toBeLessThanOrEqual(PROMPT_FRAGMENT_TEXT_MAX_CHARS);
    expect(f.text.endsWith("…")).toBe(true);
  });
});

describe("buildToolIntroFragment", () => {
  it("sorts tool names and lists them comma-separated", () => {
    const f = buildToolIntroFragment(["tool_b", "tool_a"]);
    expect(f.toolNames).toEqual(["tool_a", "tool_b"]);
    expect(f.text).toContain("tool_a, tool_b");
  });

  it("dedups duplicate names", () => {
    const f = buildToolIntroFragment(["tool_a", "tool_a"]);
    expect(f.toolNames).toEqual(["tool_a"]);
  });

  it("rejects non-snake_case names", () => {
    expect(() => buildToolIntroFragment(["ToolA"])).toThrow();
    expect(() => buildToolIntroFragment(["tool-a"])).toThrow();
    expect(() => buildToolIntroFragment(["_leading"])).toThrow();
    expect(() => buildToolIntroFragment([""])).toThrow();
  });

  it("caps at 64 tool names", () => {
    const many = Array.from({ length: 100 }, (_, i) => `tool_${i}`);
    const f = buildToolIntroFragment(many);
    expect(f.toolNames.length).toBe(64);
  });

  it("renders an empty tool list with a sentinel header", () => {
    const f = buildToolIntroFragment([]);
    expect(f.toolNames).toEqual([]);
    expect(f.text).toContain("(none)");
  });
});

describe("buildContextTailFragment", () => {
  it("returns a sentinel for no messages", () => {
    const f = buildContextTailFragment([]);
    expect(f.text).toContain("no recent messages");
  });

  it("keeps only the most recent 8 messages", () => {
    const msgs = Array.from({ length: 20 }, (_, i) => ({
      role: "user",
      preview: `msg-${i}`,
    }));
    const f = buildContextTailFragment(msgs);
    expect(f.text).toContain("msg-12");
    expect(f.text).toContain("msg-19");
    expect(f.text).not.toContain("msg-11");
  });

  it("truncates preview text per message at 400 chars", () => {
    const longPreview = "z".repeat(2000);
    const f = buildContextTailFragment([
      { role: "user", preview: longPreview },
    ]);
    expect(f.text.length).toBeLessThanOrEqual(PROMPT_FRAGMENT_TEXT_MAX_CHARS);
    expect(f.text).toContain("…");
  });

  it("formats lines as [role] preview", () => {
    const f = buildContextTailFragment([
      { role: "assistant", preview: "hi" },
    ]);
    expect(f.text).toBe("[assistant] hi");
  });

  it("substitutes 'unknown' for empty role", () => {
    const f = buildContextTailFragment([{ role: "", preview: "ok" }]);
    expect(f.text).toContain("[unknown]");
  });
});

describe("buildDesignSystemFragment", () => {
  it("returns null for null input", () => {
    expect(buildDesignSystemFragment(null)).toBeNull();
  });

  it("returns null for undefined input", () => {
    expect(buildDesignSystemFragment(undefined)).toBeNull();
  });

  it("returns null for empty/whitespace input", () => {
    expect(buildDesignSystemFragment("")).toBeNull();
    expect(buildDesignSystemFragment("   ")).toBeNull();
  });

  it("returns a design_system fragment for real text", () => {
    const f = buildDesignSystemFragment("colors: #fff");
    expect(f).not.toBeNull();
    expect(f?.kind).toBe("design_system");
    expect(f?.text).toBe("colors: #fff");
  });

  it("truncates long text", () => {
    const big = "x".repeat(PROMPT_FRAGMENT_TEXT_MAX_CHARS + 10);
    const f = buildDesignSystemFragment(big);
    expect(f).not.toBeNull();
    expect(f?.text.length).toBeLessThanOrEqual(PROMPT_FRAGMENT_TEXT_MAX_CHARS);
  });
});

describe("buildMemoryDigestFragment", () => {
  it("returns sentinel for empty list", () => {
    const f = buildMemoryDigestFragment([]);
    expect(f.text).toBe("(no memory digest)");
    expect(f.itemCount).toBe(0);
  });

  it("selects top 5 by score descending", () => {
    const f = buildMemoryDigestFragment([
      { text: "low", score: 0.1 },
      { text: "high", score: 0.9 },
      { text: "mid", score: 0.5 },
      { text: "x4", score: 0.4 },
      { text: "x3", score: 0.3 },
      { text: "x2", score: 0.2 },
    ]);
    expect(f.itemCount).toBe(5);
    expect(f.text.startsWith("- high")).toBe(true);
    expect(f.text).not.toContain("low");
  });

  it("preserves input order on score ties (stable tie-break by index)", () => {
    const f = buildMemoryDigestFragment([
      { text: "a", score: 0.5 },
      { text: "b", score: 0.5 },
      { text: "c", score: 0.5 },
    ]);
    expect(f.text).toBe("- a\n- b\n- c");
  });

  it("defaults missing scores to 0", () => {
    const f = buildMemoryDigestFragment([
      { text: "scored", score: 0.9 },
      { text: "unscored" },
    ]);
    expect(f.text.split("\n")[0]).toBe("- scored");
  });

  it("truncates each item text at 300 chars", () => {
    const long = "y".repeat(1000);
    const f = buildMemoryDigestFragment([{ text: long }]);
    const firstLine = f.text.split("\n")[0] ?? "";
    expect(firstLine.length).toBeLessThanOrEqual(300 + 2); // "- " prefix
    expect(firstLine.endsWith("…")).toBe(true);
  });
});

describe("buildActiveWorkFragment", () => {
  it("returns sentinel for empty list", () => {
    const f = buildActiveWorkFragment([]);
    expect(f.text).toBe("(no active tasks)");
    expect(f.taskCount).toBe(0);
  });

  it("caps at 8 entries", () => {
    const tasks = Array.from({ length: 12 }, (_, i) => ({
      title: `task ${i}`,
    }));
    const f = buildActiveWorkFragment(tasks);
    expect(f.taskCount).toBe(8);
  });

  it("formats lines with status prefix when present", () => {
    const f = buildActiveWorkFragment([
      { title: "first", status: "pending" },
      { title: "second" },
    ]);
    expect(f.text).toContain("- [pending] first");
    expect(f.text).toContain("- second");
  });

  it("truncates titles at 200 chars", () => {
    const long = "t".repeat(500);
    const f = buildActiveWorkFragment([{ title: long }]);
    const firstLine = f.text.split("\n")[0] ?? "";
    expect(firstLine.length).toBeLessThanOrEqual(204); // "- " plus up to 200
    expect(firstLine.endsWith("…")).toBe(true);
  });

  it("substitutes 'Untitled task' for empty title", () => {
    const f = buildActiveWorkFragment([{ title: "" }]);
    expect(f.text).toContain("Untitled task");
  });
});

describe("buildPendingApprovalsFragment", () => {
  it("returns sentinel for empty list", () => {
    const f = buildPendingApprovalsFragment([]);
    expect(f.text).toBe("(no pending approvals)");
    expect(f.approvalCount).toBe(0);
  });

  it("caps at 8 entries", () => {
    const a = Array.from({ length: 20 }, (_, i) => ({
      summary: `approval ${i}`,
    }));
    const f = buildPendingApprovalsFragment(a);
    expect(f.approvalCount).toBe(8);
  });

  it("formats lines with leading dash", () => {
    const f = buildPendingApprovalsFragment([{ summary: "send email" }]);
    expect(f.text).toBe("- send email");
  });

  it("truncates summary at 200 chars", () => {
    const long = "s".repeat(500);
    const f = buildPendingApprovalsFragment([{ summary: long }]);
    expect(f.text.endsWith("…")).toBe(true);
    expect(f.text.length).toBeLessThanOrEqual(204);
  });
});

describe("buildRunningBriefFragment", () => {
  it("returns null for null/undefined/empty input", () => {
    expect(buildRunningBriefFragment(null)).toBeNull();
    expect(buildRunningBriefFragment(undefined)).toBeNull();
    expect(buildRunningBriefFragment("")).toBeNull();
    expect(buildRunningBriefFragment("   ")).toBeNull();
  });

  it("returns a running_brief fragment for non-empty text", () => {
    const f = buildRunningBriefFragment("doing things");
    expect(f).not.toBeNull();
    expect(f?.kind).toBe("running_brief");
    expect(f?.text).toBe("doing things");
  });

  it("truncates long text", () => {
    const big = "x".repeat(PROMPT_FRAGMENT_TEXT_MAX_CHARS + 100);
    const f = buildRunningBriefFragment(big);
    expect(f).not.toBeNull();
    expect(f?.text.length).toBeLessThanOrEqual(PROMPT_FRAGMENT_TEXT_MAX_CHARS);
  });
});
