// Tests: normalizeToolResult byte limits + ref offload.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createInMemorySeqAllocator } from "../events/event-seq.js";
import { createInMemoryEventLedger } from "../events/local-event-ledger.js";
import { createCancellationToken } from "../runtime/cancellation.js";
import {
  AgentRunIdSchema,
  AgentThreadIdSchema,
} from "../runtime/run-config.js";
import { createNoopVfsBackend } from "../vfs/composite-backend.js";
import { createInMemoryResultRefStore } from "../vfs/result-ref-types.js";
import {
  MAX_INLINE_STRUCT_FIELDS,
  MAX_INLINE_TEXT_BYTES,
  normalizeToolResult,
} from "./result-normalizer.js";
import { buildToolDescriptor } from "./tool-contract.js";
import type { ToolExecutionContext } from "./tool-execution-context.js";

const RUN_ID = AgentRunIdSchema.parse("run_norm_1");
const THREAD_ID = AgentThreadIdSchema.parse("thread_norm_1");

function buildCtx(): ToolExecutionContext {
  return {
    agentRunId: RUN_ID,
    agentThreadId: THREAD_ID,
    seq: 0,
    toolCallId: "tc_1",
    cancellation: createCancellationToken(),
    ledger: createInMemoryEventLedger(),
    allocator: createInMemorySeqAllocator(),
    vfs: createNoopVfsBackend(),
    resultRefStore: createInMemoryResultRefStore(),
    actor: { id: "user_1" },
    source: "harness",
  };
}

function descriptorMetadata() {
  const built = buildToolDescriptor({
    name: "any_tool",
    description: "test",
    approvalRef: "approval:default",
    runtimeLocation: "workflow_step",
    toolClass: "local_compute",
    accessMode: "read",
    display: { title: "x", category: "x", cardKind: "x" },
    resultPolicy: { inlinePreferred: true, redactionRules: [] },
    inputSchema: z.unknown(),
    outputSchema: z.unknown(),
  });
  if (built.isErr()) throw new Error("descriptor build failed");
  return built.value.metadata;
}

describe("normalizeToolResult", () => {
  it("passes small string through inline with no refs", async () => {
    const ctx = buildCtx();
    const out = await normalizeToolResult({
      raw: "hello",
      descriptor: descriptorMetadata(),
      ctx,
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.modelVisible).toBe("hello");
      expect(out.value.uiVisible).toBe("hello");
      expect(out.value.refs.length).toBe(0);
      expect(out.value.previewKind).toBe("text");
    }
  });

  it("offloads large string to a ref and bounds modelVisible", async () => {
    const ctx = buildCtx();
    const big = "a".repeat(MAX_INLINE_TEXT_BYTES + 1024);
    const out = await normalizeToolResult({
      raw: big,
      descriptor: descriptorMetadata(),
      ctx,
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.refs.length).toBe(1);
      expect(out.value.refs[0]?.refId.length).toBeGreaterThan(0);
      expect(typeof out.value.modelVisible).toBe("string");
      const mv = out.value.modelVisible as string;
      expect(mv.length).toBeLessThanOrEqual(MAX_INLINE_TEXT_BYTES);
    }
  });

  it("offloads objects with too many fields", async () => {
    const ctx = buildCtx();
    const obj: Record<string, number> = {};
    for (let i = 0; i < MAX_INLINE_STRUCT_FIELDS + 5; i += 1) {
      obj[`k${i}`] = i;
    }
    const out = await normalizeToolResult({
      raw: obj,
      descriptor: descriptorMetadata(),
      ctx,
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.refs.length).toBe(1);
      expect(out.value.previewKind).toBe("struct");
    }
  });

  it("passes small object through inline", async () => {
    const ctx = buildCtx();
    const obj = { a: 1, b: 2 };
    const out = await normalizeToolResult({
      raw: obj,
      descriptor: descriptorMetadata(),
      ctx,
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.refs.length).toBe(0);
      expect(out.value.modelVisible).toEqual(obj);
    }
  });

  it("redacts secret-looking values before inline model and UI exposure", async () => {
    const ctx = buildCtx();
    const raw = {
      access_token: "ghp_abcdefghijklmnopqrstuvwxyz123456",
      sessionId: "session-secret",
      nested: { authorization: "Bearer abcdefghijklmnopqrstuvwxyz" },
    };
    const metadata = {
      ...descriptorMetadata(),
      resultPolicy: { inlinePreferred: true, redactionRules: ["sessionId"] },
    };
    const out = await normalizeToolResult({ raw, descriptor: metadata, ctx });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.modelVisible).toEqual({
        access_token: "<redacted>",
        sessionId: "<redacted>",
        nested: { authorization: "<redacted>" },
      });
      expect(out.value.uiVisible).toEqual(out.value.modelVisible);
    }
  });

  it("always offloads Uint8Array binary with <binary:N bytes> preview", async () => {
    const ctx = buildCtx();
    const bytes = new Uint8Array([0, 1, 2, 3, 4]);
    const out = await normalizeToolResult({
      raw: bytes,
      descriptor: descriptorMetadata(),
      ctx,
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.refs.length).toBe(1);
      expect(out.value.previewKind).toBe("binary");
      expect(out.value.preview).toBe("<binary:5 bytes>");
    }
  });

  it("inlines null and undefined with empty preview", async () => {
    const ctx = buildCtx();
    const outNull = await normalizeToolResult({
      raw: null,
      descriptor: descriptorMetadata(),
      ctx,
    });
    const outUndef = await normalizeToolResult({
      raw: undefined,
      descriptor: descriptorMetadata(),
      ctx,
    });
    expect(outNull.isOk()).toBe(true);
    expect(outUndef.isOk()).toBe(true);
    if (outNull.isOk()) {
      expect(outNull.value.refs.length).toBe(0);
      expect(outNull.value.preview).toBe("");
    }
    if (outUndef.isOk()) {
      expect(outUndef.value.refs.length).toBe(0);
    }
  });

  it("respects caller-overridden limits", async () => {
    const ctx = buildCtx();
    const tinyLimit = 8;
    const out = await normalizeToolResult({
      raw: "a string that exceeds the tiny limit easily",
      descriptor: descriptorMetadata(),
      ctx,
      limits: { maxInlineTextBytes: tinyLimit, maxPreviewTextBytes: 4 },
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.refs.length).toBe(1);
      const mv = out.value.modelVisible as string;
      expect(mv.length).toBeLessThanOrEqual(tinyLimit);
    }
  });

  it("offloads a few-field object that crosses the byte threshold AND bounds modelVisible (H-2 regression)", async () => {
    const ctx = buildCtx();
    // Few keys (3 fields), but a single value pushes the JSON well past the
    // LOSSY_TRUNCATION_THRESHOLD_BYTES default. Pre-fix, modelVisible would
    // have been the full summary (= the full raw object) inline.
    const huge = "z".repeat(20_000);
    const raw = { id: "x", note: "ok", body: huge };
    const out = await normalizeToolResult({
      raw,
      descriptor: descriptorMetadata(),
      ctx,
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.refs.length).toBe(1);
      const mv = out.value.modelVisible;
      // Either the bounded string (post-fix) or, defensively, the summary
      // serialized form must not be the full raw object.
      expect(JSON.stringify(mv).length).toBeLessThanOrEqual(
        MAX_INLINE_TEXT_BYTES + 256,
      );
    }
  });
});
