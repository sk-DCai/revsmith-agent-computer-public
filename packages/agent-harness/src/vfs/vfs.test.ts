// Tests: VFS composite router, noop backend, result-ref schemas, in-memory
// ref store.

import { ok } from "neverthrow";
import { describe, expect, it } from "vitest";
import {
  AgentRunIdSchema,
} from "../runtime/run-config.js";
import {
  createCompositeBackend,
  createNoopVfsBackend,
} from "./composite-backend.js";
import type { VfsBackend } from "./protocol.js";
import {
  ResultRefSchema,
  ResultRefStorageSchema,
  createInMemoryResultRefStore,
} from "./result-ref-types.js";

const RUN_ID = AgentRunIdSchema.parse("run_vfs_1");

describe("createCompositeBackend", () => {
  it("dispatches by longest matching prefix", async () => {
    const calls: string[] = [];
    const makeBackend = (label: string): VfsBackend => ({
      async ls(path: string) {
        calls.push(`${label}:ls:${path}`);
        return ok({ entries: [] });
      },
      async stat(path: string) {
        calls.push(`${label}:stat:${path}`);
        return ok({ path: "/x", kind: "file" as const });
      },
      async read(path: string) {
        calls.push(`${label}:read:${path}`);
        return ok({ path: "/x", refId: "r", byteSize: 0 });
      },
      async write() {
        return ok(undefined);
      },
      async edit() {
        return ok(undefined);
      },
      async glob() {
        return ok({ paths: [], truncated: false });
      },
      async grep() {
        return ok({ hits: [], truncated: false });
      },
    });
    const composite = createCompositeBackend({
      "/workspace": makeBackend("ws"),
      "/workspace/tasks": makeBackend("ws-tasks"),
      "/scratch": makeBackend("scratch"),
    });
    await composite.ls("/workspace/tasks/file.txt");
    await composite.ls("/workspace/other.txt");
    await composite.ls("/scratch/tmp");
    expect(calls).toEqual([
      "ws-tasks:ls:/workspace/tasks/file.txt",
      "ws:ls:/workspace/other.txt",
      "scratch:ls:/scratch/tmp",
    ]);
  });

  it("rejects unknown root with validation_error", async () => {
    const composite = createCompositeBackend({});
    const out = await composite.ls("/nowhere/file");
    expect(out.isErr()).toBe(true);
    if (out.isErr()) {
      expect(out.error.kind).toBe("validation_error");
    }
  });

  it("rejects traversal before dispatching to a routed backend", async () => {
    let calls = 0;
    const backend: VfsBackend = {
      async ls() {
        calls += 1;
        return ok({ entries: [] });
      },
      async stat() {
        calls += 1;
        return ok({ path: "/workspace/file.txt", kind: "file" as const });
      },
      async read() {
        calls += 1;
        return ok({ path: "/workspace/file.txt", byteSize: 0 });
      },
      async write() {
        calls += 1;
        return ok(undefined);
      },
      async edit() {
        calls += 1;
        return ok(undefined);
      },
      async glob() {
        calls += 1;
        return ok({ paths: [], truncated: false });
      },
      async grep() {
        calls += 1;
        return ok({ hits: [], truncated: false });
      },
    };
    const composite = createCompositeBackend({ "/workspace": backend });
    const read = await composite.read("/workspace/../../.ssh/id_rsa");
    const write = await composite.write({
      path: "/workspace/../secret",
      bytes: new Uint8Array(),
      exclusive: false,
    });
    expect(read.isErr()).toBe(true);
    expect(write.isErr()).toBe(true);
    expect(calls).toBe(0);
  });
});

describe("createNoopVfsBackend", () => {
  it("every method returns tool_error not_implemented", async () => {
    const noop = createNoopVfsBackend();
    const calls = [
      noop.ls("/x"),
      noop.read("/x"),
      noop.write({ path: "/x", bytes: new Uint8Array(), exclusive: false }),
      noop.edit({
        path: "/x",
        operations: [{ range: { start: 0, end: 0 }, replacement: "" }],
      }),
      noop.glob({ base: "/x", pattern: "*", limit: 10 }),
      noop.grep({ base: "/x", pattern: "x", isRegex: false, limit: 10 }),
    ];
    const results = await Promise.all(calls);
    for (const r of results) {
      expect(r.isErr()).toBe(true);
      if (r.isErr() && r.error.kind === "tool_error") {
        expect(r.error.code).toBe("not_implemented");
      }
    }
  });
});

describe("ResultRefStorageSchema", () => {
  it("parses every storage kind fixture", () => {
    const fixtures = [
      { kind: "local_state", agentHostId: "agent_1", localRefId: "ref_1" },
      { kind: "convex_storage", storageId: "stor_1" },
      { kind: "cloud_blob", key: "bucket/k1" },
      { kind: "desktop_file", grantId: "grant_1", path: "/abs/path" },
    ];
    for (const f of fixtures) {
      expect(ResultRefStorageSchema.safeParse(f).success).toBe(true);
    }
    expect(
      ResultRefStorageSchema.safeParse({ kind: "unknown" }).success,
    ).toBe(false);
  });
});

describe("ResultRefSchema", () => {
  it("accepts a populated record", () => {
    const parsed = ResultRefSchema.safeParse({
      refId: "r_1",
      storage: { kind: "local_state", agentHostId: "h", localRefId: "r" },
      mediaType: "text/plain",
      byteSize: 12,
      previewText: "hello",
      previewKind: "text",
      redactionStatus: "none",
      provenance: { toolName: "echo_tool", createdAt: "2026-05-25T00:00:00.000Z" },
      promotionState: "local_only",
    });
    expect(parsed.success).toBe(true);
  });

  it("defaults previewKind/redactionStatus/promotionState", () => {
    const parsed = ResultRefSchema.safeParse({
      refId: "r_1",
      storage: { kind: "convex_storage", storageId: "s_1" },
      provenance: { createdAt: "2026-05-25T00:00:00.000Z" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.previewKind).toBe("text");
      expect(parsed.data.redactionStatus).toBe("none");
      expect(parsed.data.promotionState).toBe("local_only");
    }
  });
});

describe("createInMemoryResultRefStore", () => {
  it("create + read round-trips bytes", async () => {
    const store = createInMemoryResultRefStore();
    const created = await store.create({
      kind: "local_state",
      contentType: "text/plain",
      bytes: "hello world",
      previewText: "hello world",
      previewKind: "text",
      agentRunId: RUN_ID,
    });
    expect(created.isOk()).toBe(true);
    if (!created.isOk()) return;
    const read = await store.read(created.value.refId);
    expect(read.isOk()).toBe(true);
    if (read.isOk()) {
      const decoded = new TextDecoder().decode(read.value.bytes);
      expect(decoded).toBe("hello world");
      expect(read.value.mediaType).toBe("text/plain");
    }
  });

  it("preview returns the configured kind", async () => {
    const store = createInMemoryResultRefStore();
    const created = await store.create({
      kind: "local_state",
      bytes: new Uint8Array([1, 2, 3]),
      previewText: "<binary:3 bytes>",
      previewKind: "binary",
      agentRunId: RUN_ID,
    });
    expect(created.isOk()).toBe(true);
    if (!created.isOk()) return;
    const preview = await store.preview(created.value.refId);
    expect(preview.isOk()).toBe(true);
    if (preview.isOk()) {
      expect(preview.value.previewKind).toBe("binary");
      expect(preview.value.previewText).toBe("<binary:3 bytes>");
    }
  });

  it("read returns tool_error not_found for unknown ref", async () => {
    const store = createInMemoryResultRefStore();
    const r = await store.read("does-not-exist");
    expect(r.isErr()).toBe(true);
    if (r.isErr() && r.error.kind === "tool_error") {
      expect(r.error.code).toBe("not_found");
    }
  });

  it("promote replaces storage record", async () => {
    const store = createInMemoryResultRefStore();
    const created = await store.create({
      kind: "local_state",
      bytes: "x",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const promoted = await store.promote(created.value.refId, {
      kind: "convex_storage",
      storageId: "s_new",
    });
    expect(promoted.isOk()).toBe(true);
    if (promoted.isOk()) {
      expect(promoted.value.storage.kind).toBe("convex_storage");
    }
  });

  it("getMetadata returns the owning agentRunId and shape without the body", async () => {
    const store = createInMemoryResultRefStore();
    const created = await store.create({
      kind: "local_state",
      contentType: "application/json",
      bytes: '{"k":"v"}',
      previewText: '{"k":"v"}',
      previewKind: "struct",
      agentRunId: RUN_ID,
    });
    expect(created.isOk()).toBe(true);
    if (!created.isOk()) return;
    const meta = await store.getMetadata(created.value.refId);
    expect(meta.isOk()).toBe(true);
    if (meta.isOk()) {
      expect(meta.value.agentRunId).toBe(RUN_ID);
      expect(meta.value.mediaType).toBe("application/json");
      expect(meta.value.byteSize).toBe(
        new TextEncoder().encode('{"k":"v"}').byteLength,
      );
      expect(meta.value.previewKind).toBe("struct");
      expect(meta.value.promotionState).toBe("local_only");
      // The metadata output must not carry body bytes.
      expect("bytes" in meta.value).toBe(false);
    }
  });

  it("getMetadata reflects promotion_state after promote()", async () => {
    const store = createInMemoryResultRefStore();
    const created = await store.create({
      kind: "local_state",
      bytes: "x",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    await store.promote(created.value.refId, {
      kind: "convex_storage",
      storageId: "s_new",
    });
    const meta = await store.getMetadata(created.value.refId);
    expect(meta.isOk()).toBe(true);
    if (meta.isOk()) {
      expect(meta.value.promotionState).toBe("promoted");
    }
  });

  it("getMetadata distinguishes refs owned by different runs", async () => {
    const store = createInMemoryResultRefStore();
    const otherRunId = AgentRunIdSchema.parse("run_vfs_other");
    const mine = await store.create({
      kind: "local_state",
      bytes: "mine",
      agentRunId: RUN_ID,
    });
    const theirs = await store.create({
      kind: "local_state",
      bytes: "theirs",
      agentRunId: otherRunId,
    });
    if (!mine.isOk() || !theirs.isOk()) throw new Error("create failed");
    const myMeta = await store.getMetadata(mine.value.refId);
    const theirMeta = await store.getMetadata(theirs.value.refId);
    expect(myMeta.isOk() && myMeta.value.agentRunId).toBe(RUN_ID);
    expect(theirMeta.isOk() && theirMeta.value.agentRunId).toBe(otherRunId);
  });

  it("getMetadata returns tool_error not_found for unknown ref", async () => {
    const store = createInMemoryResultRefStore();
    const r = await store.getMetadata("does-not-exist");
    expect(r.isErr()).toBe(true);
    if (r.isErr() && r.error.kind === "tool_error") {
      expect(r.error.code).toBe("not_found");
    }
  });
});
