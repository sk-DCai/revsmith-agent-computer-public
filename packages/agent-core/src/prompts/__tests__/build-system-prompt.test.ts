import { describe, expect, it } from "vitest";
import { buildRuntimeIdentityContext } from "../../employees/identity-context.js";
import { buildSystemPrompt } from "../build-system-prompt.js";
import type {
  PromptFragment,
  PromptFragmentKind,
} from "../prompt-fragment.js";
import { DEFAULT_EMPLOYEE_TEMPLATE } from "../prompt-registry.js";

function makeIdentity() {
  return buildRuntimeIdentityContext({
    orgId: "acme",
    employeeId: "emp1",
  });
}

function makeFragments(
  overrides: Partial<Record<PromptFragmentKind, PromptFragment | null>> = {},
): Record<PromptFragmentKind, PromptFragment | null> {
  return {
    system_rules: { kind: "system_rules", text: "RULES" },
    tool_intro: { kind: "tool_intro", text: "TOOLS", toolNames: ["tool_a"] },
    context_tail: { kind: "context_tail", text: "TAIL" },
    design_system: { kind: "design_system", text: "DESIGN" },
    memory_digest: { kind: "memory_digest", text: "MEMORY", itemCount: 1 },
    active_work: { kind: "active_work", text: "ACTIVE", taskCount: 1 },
    pending_approvals: {
      kind: "pending_approvals",
      text: "APPROVALS",
      approvalCount: 1,
    },
    running_brief: { kind: "running_brief", text: "BRIEF" },
    ...overrides,
  };
}

describe("buildSystemPrompt", () => {
  it("respects slot order from the template", () => {
    const out = buildSystemPrompt({
      identity: makeIdentity(),
      template: DEFAULT_EMPLOYEE_TEMPLATE,
      fragments: makeFragments(),
    });
    // Order: system_rules, design_system, tool_intro, memory_digest,
    // running_brief, active_work, pending_approvals, context_tail.
    const expected = [
      "RULES",
      "DESIGN",
      "TOOLS",
      "MEMORY",
      "BRIEF",
      "ACTIVE",
      "APPROVALS",
      "TAIL",
    ].join("\n\n");
    expect(out).toBe(expected);
  });

  it("skips null fragments", () => {
    const out = buildSystemPrompt({
      identity: makeIdentity(),
      template: DEFAULT_EMPLOYEE_TEMPLATE,
      fragments: makeFragments({
        design_system: null,
        running_brief: null,
        memory_digest: null,
      }),
    });
    expect(out).not.toContain("DESIGN");
    expect(out).not.toContain("BRIEF");
    expect(out).not.toContain("MEMORY");
    expect(out).toContain("RULES");
    expect(out).toContain("ACTIVE");
  });

  it("joins fragments with a single blank line", () => {
    const out = buildSystemPrompt({
      identity: makeIdentity(),
      template: {
        id: "two_slot",
        slots: ["system_rules", "tool_intro"],
      },
      fragments: makeFragments(),
    });
    expect(out).toBe("RULES\n\nTOOLS");
  });

  it("prepends templateHeader when supplied", () => {
    const out = buildSystemPrompt({
      identity: makeIdentity(),
      template: {
        id: "one_slot",
        slots: ["system_rules"],
      },
      fragments: makeFragments(),
      options: { templateHeader: "HEADER" },
    });
    expect(out).toBe("HEADER\n\nRULES");
  });

  it("ignores empty templateHeader", () => {
    const out = buildSystemPrompt({
      identity: makeIdentity(),
      template: { id: "one_slot", slots: ["system_rules"] },
      fragments: makeFragments(),
      options: { templateHeader: "   " },
    });
    expect(out).toBe("RULES");
  });

  it("scrubs ASCII control characters by default but preserves tab and newline", () => {
    const dirty = `RULES${String.fromCharCode(0x07)}!${String.fromCharCode(0x7f)}\t<TAB>\nNEWLINE`;
    const out = buildSystemPrompt({
      identity: makeIdentity(),
      template: { id: "scrub_test", slots: ["system_rules"] },
      fragments: {
        ...makeFragments(),
        system_rules: { kind: "system_rules", text: dirty },
      },
    });
    expect(out).not.toContain(String.fromCharCode(0x07));
    expect(out).not.toContain(String.fromCharCode(0x7f));
    expect(out).toContain("\t<TAB>");
    expect(out).toContain("\nNEWLINE");
    expect(out).toContain("RULES!");
  });

  it("does not scrub when scrubControlChars=false", () => {
    const dirty = `RULES${String.fromCharCode(0x07)}!`;
    const out = buildSystemPrompt({
      identity: makeIdentity(),
      template: { id: "noscrub", slots: ["system_rules"] },
      fragments: {
        ...makeFragments(),
        system_rules: { kind: "system_rules", text: dirty },
      },
      options: { scrubControlChars: false },
    });
    expect(out).toContain(String.fromCharCode(0x07));
  });

  it("throws when identity is invalid", () => {
    expect(() =>
      buildSystemPrompt({
        identity: { orgId: "", employeeId: "emp1", userId: "u" } as never,
        template: DEFAULT_EMPLOYEE_TEMPLATE,
        fragments: makeFragments(),
      }),
    ).toThrow();
  });

  it("throws when a fragment kind does not match its slot", () => {
    expect(() =>
      buildSystemPrompt({
        identity: makeIdentity(),
        template: { id: "mismatch", slots: ["system_rules"] },
        fragments: {
          ...makeFragments(),
          system_rules: {
            kind: "tool_intro",
            text: "wrong",
            toolNames: [],
          } as unknown as PromptFragment,
        },
      }),
    ).toThrow();
  });

  it("throws when a fragment fails its schema", () => {
    expect(() =>
      buildSystemPrompt({
        identity: makeIdentity(),
        template: { id: "bad", slots: ["system_rules"] },
        fragments: {
          ...makeFragments(),
          system_rules: { kind: "system_rules", text: "" } as PromptFragment,
        },
      }),
    ).toThrow();
  });

  it("trims surrounding whitespace from the final result", () => {
    const out = buildSystemPrompt({
      identity: makeIdentity(),
      template: { id: "one_slot", slots: ["system_rules"] },
      fragments: {
        ...makeFragments(),
        system_rules: { kind: "system_rules", text: "  padded  " },
      },
    });
    // Note: the fragment text is `  padded  ` with internal whitespace;
    // join() preserves it, then trim() strips only the result's edges.
    expect(out.startsWith(" ")).toBe(false);
    expect(out.endsWith(" ")).toBe(false);
    expect(out).toContain("padded");
  });
});
