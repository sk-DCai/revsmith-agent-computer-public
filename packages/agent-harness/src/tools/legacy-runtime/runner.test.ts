// Tests for the re-homed legacy tool runner (Phase 16 M1).
//
// Ported from `packages/tool-runtime/src/runner.test.ts` (node:test) to vitest,
// the harness test runner. The in-memory file ops come from
// `@revsmith/tool-runtime` (a value import on an edge agent-harness already
// owns; tool-runtime is NOT deleted in M1, so importing its in-memory test
// helper here is fine). M2 deletes the old tool-runtime runner + its node:test
// copy of this file.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createInMemoryFileOperations } from "@revsmith/tool-runtime";
import { err, ok, type ResultShape, type Tool, type ToolCtx } from "./types.js";
import { runTool } from "./runner.js";
import { CollectingEmitter, buildEmit } from "./stream.js";

interface Inp {
  msg: string;
}
interface Out {
  echoed: string;
}

function makeTool(
  run: (input: Inp, ctx: ToolCtx) => Promise<ResultShape<Out>>,
): Tool<Inp, Out> {
  return {
    name: "Echo",
    label: "Echo",
    family: "meta",
    description: "echoes",
    searchHint: "echo",
    aliases: ["echo"],
    inputSchema: z.object({ msg: z.string() }) as unknown as z.ZodType<Inp>,
    outputSchema: z.object({ echoed: z.string() }) as unknown as z.ZodType<Out>,
    risk: "read",
    needsApproval: { kind: "never" },
    isConcurrencySafe: true,
    isReadOnly: true,
    maxResultSizeChars: 1024,
    userFacingName: () => "Echo",
    displayFor: (input) => ({
      kind: "generic",
      label: "Echo",
      summary: input.msg,
    }),
    run,
  };
}

function makeCtx(signal?: AbortSignal): Omit<ToolCtx, "emit"> {
  return {
    signal: signal ?? new AbortController().signal,
    orgId: "org",
    employeeId: "emp",
    userId: "user",
    files: createInMemoryFileOperations(),
  };
}

describe("runTool (legacy-runtime, re-homed)", () => {
  it("emits start and result on success", async () => {
    const emitter = new CollectingEmitter();
    const tool = makeTool(async (i) => ok({ echoed: i.msg }));
    const r = await runTool(
      "id-1",
      tool,
      { msg: "hi" },
      makeCtx(),
      buildEmit(emitter),
    );
    expect(r.ok).toBe(true);
    expect(emitter.events.length).toBe(2);
    expect(emitter.events[0]?.kind).toBe("tool.start");
    expect(emitter.events[1]?.kind).toBe("tool.result");
  });

  it("normalizes thrown errors to internal", async () => {
    const emitter = new CollectingEmitter();
    const tool = makeTool(async () => {
      throw new Error("boom");
    });
    const r = await runTool(
      "id-2",
      tool,
      { msg: "x" },
      makeCtx(),
      buildEmit(emitter),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("internal");
      expect(r.error.message).toBe("boom");
    }
  });

  it("emits validation result on bad input without calling run", async () => {
    const emitter = new CollectingEmitter();
    let called = false;
    const tool = makeTool(async () => {
      called = true;
      return ok({ echoed: "" });
    });
    const r = await runTool(
      "id-3",
      tool,
      { msg: 123 },
      makeCtx(),
      buildEmit(emitter),
    );
    expect(called).toBe(false);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("validation");
  });

  it("normalizes aborted signal to aborted code", async () => {
    const emitter = new CollectingEmitter();
    const ac = new AbortController();
    const tool = makeTool(async () => {
      ac.abort();
      throw new Error("interrupted");
    });
    const r = await runTool(
      "id-4",
      tool,
      { msg: "x" },
      makeCtx(ac.signal),
      buildEmit(emitter),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("aborted");
  });

  it("respects err() returned by tool", async () => {
    const emitter = new CollectingEmitter();
    const tool = makeTool(async () =>
      err<Out>({ code: "not_found", message: "nope" }),
    );
    const r = await runTool(
      "id-5",
      tool,
      { msg: "x" },
      makeCtx(),
      buildEmit(emitter),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("not_found");
  });

  // Phase 2 / Track 2 Step 3 — 10 MB inline cap. Tools that legitimately
  // produce big outputs must write a resultRef themselves; this is the safety
  // net for anything that slips through.
  it("truncates results that exceed the 10 MB inline cap", async () => {
    const emitter = new CollectingEmitter();
    // 11 MB string — comfortably over the 10 MB cap.
    const oversizedPayload = "x".repeat(11 * 1024 * 1024);
    const tool = makeTool(async () => ok({ echoed: oversizedPayload }));
    const r = await runTool(
      "id-cap",
      tool,
      { msg: "x" },
      makeCtx(),
      buildEmit(emitter),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.truncation).toBeTruthy();
      expect(r.truncation?.reason).toBe("size");
      const sentinel = r.data as unknown as {
        truncated: boolean;
        reason: string;
        tool: string;
      };
      expect(sentinel.truncated).toBe(true);
      expect(sentinel.reason).toBe("inline_result_cap_exceeded");
      expect(sentinel.tool).toBe("Echo");
    }
  });

  it("does not touch results that stay under the cap", async () => {
    const emitter = new CollectingEmitter();
    const tool = makeTool(async () => ok({ echoed: "small payload" }));
    const r = await runTool(
      "id-cap-ok",
      tool,
      { msg: "x" },
      makeCtx(),
      buildEmit(emitter),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.echoed).toBe("small payload");
      expect(r.truncation).toBeUndefined();
    }
  });
});
