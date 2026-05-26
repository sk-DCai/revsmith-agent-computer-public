import { describe, expect, it } from "vitest";
import {
  createPromptRegistry,
  DEFAULT_EMPLOYEE_TEMPLATE,
  PromptTemplateSchema,
  type PromptTemplate,
} from "../prompt-registry.js";

describe("DEFAULT_EMPLOYEE_TEMPLATE", () => {
  it("has the locked id and full slot list in order", () => {
    expect(DEFAULT_EMPLOYEE_TEMPLATE.id).toBe("revsmith_default_employee");
    expect(DEFAULT_EMPLOYEE_TEMPLATE.slots).toEqual([
      "system_rules",
      "design_system",
      "tool_intro",
      "memory_digest",
      "running_brief",
      "active_work",
      "pending_approvals",
      "context_tail",
    ]);
  });

  it("parses cleanly via the template schema", () => {
    expect(() =>
      PromptTemplateSchema.parse(DEFAULT_EMPLOYEE_TEMPLATE),
    ).not.toThrow();
  });
});

describe("PromptTemplateSchema", () => {
  it("rejects duplicate slots", () => {
    expect(() =>
      PromptTemplateSchema.parse({
        id: "dup",
        slots: ["system_rules", "system_rules"],
      }),
    ).toThrow();
  });

  it("rejects empty slots", () => {
    expect(() =>
      PromptTemplateSchema.parse({
        id: "empty",
        slots: [],
      }),
    ).toThrow();
  });

  it("rejects an unknown fragment kind", () => {
    expect(() =>
      PromptTemplateSchema.parse({
        id: "bad",
        slots: ["not_a_kind"],
      }),
    ).toThrow();
  });

  it("rejects ids that are not lowercase letters/digits/underscores/hyphens", () => {
    expect(() =>
      PromptTemplateSchema.parse({
        id: "Has Space",
        slots: ["system_rules"],
      }),
    ).toThrow();
    expect(() =>
      PromptTemplateSchema.parse({
        id: "UPPER",
        slots: ["system_rules"],
      }),
    ).toThrow();
  });

  it("accepts snake_case and kebab-case ids", () => {
    expect(() =>
      PromptTemplateSchema.parse({
        id: "snake_case_id",
        slots: ["system_rules"],
      }),
    ).not.toThrow();
    expect(() =>
      PromptTemplateSchema.parse({
        id: "kebab-case-id",
        slots: ["system_rules"],
      }),
    ).not.toThrow();
  });
});

describe("createPromptRegistry", () => {
  const sampleA: PromptTemplate = {
    id: "alpha",
    description: "first",
    slots: ["system_rules", "tool_intro"],
  };
  const sampleB: PromptTemplate = {
    id: "beta",
    slots: ["system_rules"],
  };

  it("registers and retrieves a template", () => {
    const reg = createPromptRegistry();
    reg.register(sampleA);
    expect(reg.get("alpha")).toEqual(sampleA);
  });

  it("returns undefined for unknown ids", () => {
    const reg = createPromptRegistry();
    expect(reg.get("missing")).toBeUndefined();
  });

  it("throws when an id is registered twice", () => {
    const reg = createPromptRegistry();
    reg.register(sampleA);
    expect(() => reg.register(sampleA)).toThrow(/already registered/);
  });

  it("accepts initial templates", () => {
    const reg = createPromptRegistry([sampleA, sampleB]);
    expect(reg.get("alpha")?.id).toBe("alpha");
    expect(reg.get("beta")?.id).toBe("beta");
  });

  it("rejects duplicates in the initial template list", () => {
    expect(() => createPromptRegistry([sampleA, sampleA])).toThrow();
  });

  it("returns templates sorted by id from list()", () => {
    const reg = createPromptRegistry();
    reg.register(sampleB);
    reg.register(sampleA);
    expect(reg.list().map((t) => t.id)).toEqual(["alpha", "beta"]);
  });

  it("returns a frozen list snapshot", () => {
    const reg = createPromptRegistry([sampleA]);
    const list = reg.list();
    expect(Object.isFrozen(list)).toBe(true);
    expect(() => {
      (list as PromptTemplate[]).push(sampleB);
    }).toThrow();
  });

  it("returns frozen templates whose slots cannot be mutated", () => {
    const reg = createPromptRegistry([sampleA]);
    const fetched = reg.get("alpha");
    expect(fetched).toBeDefined();
    if (fetched === undefined) return;
    expect(Object.isFrozen(fetched)).toBe(true);
    expect(Object.isFrozen(fetched.slots)).toBe(true);
  });
});
