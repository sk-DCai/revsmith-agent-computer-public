import { err, ok } from "neverthrow";
import { describe, expect, it, vi } from "vitest";
import { AgentRunIdSchema } from "../runtime/run-config.js";
import { buildIsolatedContext } from "./context-isolation.js";
import { createNotImplementedRunner, spawnSubagent } from "./spawn.js";
import {
  SubagentResultSchema,
  SubagentRunIdSchema,
  SubagentSpawnInputSchema,
} from "./subagent-types.js";

const PARENT_ID = AgentRunIdSchema.parse("run_parent_1");
const CHILD_ID = SubagentRunIdSchema.parse("subrun_child_1");

const validInput = {
  parentAgentRunId: PARENT_ID,
  instructions: "summarize the deal",
  relevantContext: "context blob",
  allowedToolNames: ["read_file", "search"],
  inheritedRefIds: ["ref_1"],
};

describe("SubagentSpawnInputSchema", () => {
  it("accepts a valid input", () => {
    expect(SubagentSpawnInputSchema.safeParse(validInput).success).toBe(true);
  });

  it("rejects empty instructions", () => {
    expect(
      SubagentSpawnInputSchema.safeParse({ ...validInput, instructions: "" })
        .success,
    ).toBe(false);
  });

  it("rejects more than 100 allowed tools", () => {
    const tooMany = Array.from({ length: 101 }, (_, i) => `tool_${i}`);
    expect(
      SubagentSpawnInputSchema.safeParse({
        ...validInput,
        allowedToolNames: tooMany,
      }).success,
    ).toBe(false);
  });

  it("defaults inheritedRefIds to an empty array", () => {
    const parsed = SubagentSpawnInputSchema.safeParse({
      parentAgentRunId: PARENT_ID,
      instructions: "go",
      allowedToolNames: [],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.inheritedRefIds).toEqual([]);
    }
  });
});

describe("SubagentResultSchema", () => {
  it("accepts a valid result", () => {
    const parsed = SubagentResultSchema.safeParse({
      subagentRunId: CHILD_ID,
      summary: "done",
      resultRefIds: ["ref_x"],
      durationMs: 12,
      terminated: false,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects negative durationMs", () => {
    const parsed = SubagentResultSchema.safeParse({
      subagentRunId: CHILD_ID,
      summary: "done",
      resultRefIds: [],
      durationMs: -1,
      terminated: false,
    });
    expect(parsed.success).toBe(false);
  });

  it("defaults resultRefIds to an empty array", () => {
    const parsed = SubagentResultSchema.safeParse({
      subagentRunId: CHILD_ID,
      summary: "done",
      durationMs: 0,
      terminated: false,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.resultRefIds).toEqual([]);
    }
  });
});

describe("createNotImplementedRunner", () => {
  it("returns tool_error with code not_implemented", async () => {
    const runner = createNotImplementedRunner();
    const parsed = SubagentSpawnInputSchema.parse(validInput);
    const result = await runner(parsed);
    expect(result.isErr()).toBe(true);
    if (result.isErr() && result.error.kind === "tool_error") {
      expect(result.error.code).toBe("not_implemented");
    } else {
      expect.fail("expected tool_error");
    }
  });
});

describe("spawnSubagent", () => {
  it("returns validation_error on bad input", async () => {
    const runner = vi.fn();
    const result = await spawnSubagent({ broken: true }, runner);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it("delegates valid input to the runner", async () => {
    const success = {
      subagentRunId: CHILD_ID,
      summary: "done",
      resultRefIds: [],
      durationMs: 42,
      terminated: false,
    };
    const runner = vi.fn(async () => ok(success));
    const result = await spawnSubagent(validInput, runner);
    expect(result.isOk()).toBe(true);
    expect(runner).toHaveBeenCalledOnce();
    if (result.isOk()) {
      expect(result.value.summary).toBe("done");
    }
  });

  it("propagates runner errors verbatim", async () => {
    const runner = vi.fn(async () =>
      err({
        kind: "tool_error" as const,
        toolName: "spawn_subagent",
        code: "boom",
        message: "kaboom",
      }),
    );
    const result = await spawnSubagent(validInput, runner);
    expect(result.isErr()).toBe(true);
    if (result.isErr() && result.error.kind === "tool_error") {
      expect(result.error.code).toBe("boom");
    } else {
      expect.fail("expected tool_error");
    }
  });

  it("rejects malformed runner output as validation_error", async () => {
    const runner = vi.fn(async () =>
      ok({
        // missing subagentRunId, missing terminated, etc.
        summary: "incomplete",
      } as never),
    );
    const result = await spawnSubagent(validInput, runner);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });
});

describe("buildIsolatedContext", () => {
  it("includes only the documented fields", () => {
    const parsed = SubagentSpawnInputSchema.parse(validInput);
    const ctx = buildIsolatedContext(parsed, CHILD_ID);
    const keys = Object.keys(ctx).sort();
    expect(keys).toEqual(
      [
        "allowedToolNames",
        "inheritedRefIds",
        "instructions",
        "parentAgentRunId",
        "relevantContext",
        "subagentRunId",
      ].sort(),
    );
  });

  it("does not leak unrelated keys from input", () => {
    const polluted = {
      ...validInput,
      // Extras a misbehaving caller might add via `as unknown`:
      parentTodos: [{ id: "should_not_appear" }],
      parentMemory: { secret: "shh" },
    };
    // Parse via Zod with strict-like behavior: schema strips extras by default.
    const parsed = SubagentSpawnInputSchema.parse(polluted);
    const ctx = buildIsolatedContext(parsed, CHILD_ID);
    expect("parentTodos" in ctx).toBe(false);
    expect("parentMemory" in ctx).toBe(false);
  });

  it("allowedToolNames is frozen", () => {
    const parsed = SubagentSpawnInputSchema.parse(validInput);
    const ctx = buildIsolatedContext(parsed, CHILD_ID);
    expect(Object.isFrozen(ctx.allowedToolNames)).toBe(true);
    expect(Object.isFrozen(ctx)).toBe(true);
  });

  it("omits relevantContext when absent on input", () => {
    const parsed = SubagentSpawnInputSchema.parse({
      parentAgentRunId: PARENT_ID,
      instructions: "go",
      allowedToolNames: [],
    });
    const ctx = buildIsolatedContext(parsed, CHILD_ID);
    expect("relevantContext" in ctx).toBe(false);
  });
});
