// Tests for Phase 14 Chunk 1 agent-host IPC schemas (DP-14-a).

import { describe, expect, it } from "vitest";
import {
  agentHostCancelRunRequestSchema,
  agentHostCancelRunResponseSchema,
  agentHostCreateResultRefRequestSchema,
  agentHostCreateResultRefResponseSchema,
  agentHostExecuteToolRequestSchema,
  agentHostExecuteToolResponseSchema,
  agentHostFlushProjectionRequestSchema,
  agentHostFlushProjectionResponseSchema,
  agentHostIpcMethods,
  agentHostListLocalMessagesRequestSchema,
  agentHostListLocalMessagesResponseSchema,
  localMessageRowSchema,
  parseAgentHostListLocalMessagesRequest,
  parseAgentHostListLocalMessagesResponse,
  agentHostPromoteResultRefRequestSchema,
  agentHostPromoteResultRefResponseSchema,
  agentHostReadVfsRequestSchema,
  agentHostReadVfsResponseSchema,
  agentHostStartRunRequestSchema,
  agentHostStartRunResponseSchema,
  agentHostWriteVfsRequestSchema,
  agentHostWriteVfsResponseSchema,
  MAX_VFS_READ_BYTES,
  resultRefStorageSchema,
  workspaceGrantSchema,
} from "./index.js";

const validGrant = {
  workspaceGrantId: "grant-1",
  nodeId: "node-1",
  rootDir: "/Users/dev/projects/foo",
  permissions: { read: true, write: true, shell: false },
};

describe("agentHostIpcMethods", () => {
  it("uses dot.case method names matching the locked contract", () => {
    expect(agentHostIpcMethods.startRun).toBe("agentHost.startRun");
    expect(agentHostIpcMethods.cancelRun).toBe("agentHost.cancelRun");
    expect(agentHostIpcMethods.executeTool).toBe("agentHost.executeTool");
    expect(agentHostIpcMethods.readVfs).toBe("agentHost.readVfs");
    expect(agentHostIpcMethods.writeVfs).toBe("agentHost.writeVfs");
    expect(agentHostIpcMethods.createResultRef).toBe(
      "agentHost.createResultRef",
    );
    expect(agentHostIpcMethods.promoteResultRef).toBe(
      "agentHost.promoteResultRef",
    );
    expect(agentHostIpcMethods.flushProjection).toBe(
      "agentHost.flushProjection",
    );
  });
});

describe("workspaceGrantSchema", () => {
  it("accepts a complete grant payload", () => {
    expect(workspaceGrantSchema.safeParse(validGrant).success).toBe(true);
  });

  it("rejects missing permissions field", () => {
    const result = workspaceGrantSchema.safeParse({
      workspaceGrantId: "g",
      nodeId: "n",
      rootDir: "/x",
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty rootDir", () => {
    const result = workspaceGrantSchema.safeParse({
      ...validGrant,
      rootDir: "",
    });
    expect(result.success).toBe(false);
  });
});

describe("resultRefStorageSchema", () => {
  it("accepts each storage variant", () => {
    expect(
      resultRefStorageSchema.safeParse({
        kind: "local_state",
        agentHostId: "host-1",
        localRefId: "ref-1",
      }).success,
    ).toBe(true);
    expect(
      resultRefStorageSchema.safeParse({
        kind: "convex_storage",
        storageId: "kg2abc",
      }).success,
    ).toBe(true);
    expect(
      resultRefStorageSchema.safeParse({ kind: "cloud_blob", key: "blob/1" })
        .success,
    ).toBe(true);
    expect(
      resultRefStorageSchema.safeParse({
        kind: "desktop_file",
        grantId: "g1",
        path: "/x/y",
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown kind", () => {
    expect(
      resultRefStorageSchema.safeParse({ kind: "memory", id: "x" }).success,
    ).toBe(false);
  });
});

describe("agentHostStartRunRequestSchema", () => {
  // Pre-Phase 16 Work Item 2 extended the schema with `userPrompt`,
  // `inputMessageId`, and `hasAttachments`. Existing fixtures get the
  // new required fields added here so the schema accepts them.
  const valid = {
    agentRunId: "run-1",
    agentThreadId: "thread-1",
    conversationId: "conv-1",
    // P2: the authenticated tenant the run is scoped to. Stamped by the desktop
    // main process from the signed-in auth state before this schema parses.
    orgId: "org-1",
    employeeId: "emp-1",
    modelRoute: "anthropic/claude-3-5-sonnet",
    grants: [validGrant],
    skills: ["plan", "code"],
    memoryRefs: [],
    userPrompt: "hi",
    inputMessageId: "msg-in-1",
    hasAttachments: false,
  };

  it("accepts a representative valid payload", () => {
    expect(agentHostStartRunRequestSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects when orgId is missing", () => {
    const { orgId: _omit, ...rest } = valid;
    expect(agentHostStartRunRequestSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects when orgId is empty", () => {
    expect(
      agentHostStartRunRequestSchema.safeParse({ ...valid, orgId: "" }).success,
    ).toBe(false);
  });

  it("accepts an optional workflowRunId", () => {
    expect(
      agentHostStartRunRequestSchema.safeParse({
        ...valid,
        workflowRunId: "wf-1",
      }).success,
    ).toBe(true);
  });

  it("rejects when agentRunId is missing", () => {
    const { agentRunId: _omit, ...rest } = valid;
    expect(agentHostStartRunRequestSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects when agentRunId is empty", () => {
    expect(
      agentHostStartRunRequestSchema.safeParse({ ...valid, agentRunId: "" })
        .success,
    ).toBe(false);
  });

  it("rejects when skills exceed the 100-item cap", () => {
    const skills = Array.from({ length: 101 }, (_, i) => `skill-${i}`);
    expect(
      agentHostStartRunRequestSchema.safeParse({ ...valid, skills }).success,
    ).toBe(false);
  });

  it("rejects when memoryRefs exceed the 100-item cap", () => {
    const memoryRefs = Array.from({ length: 101 }, (_, i) => `mem-${i}`);
    expect(
      agentHostStartRunRequestSchema.safeParse({ ...valid, memoryRefs })
        .success,
    ).toBe(false);
  });
});

describe("agentHostStartRunResponseSchema", () => {
  it("accepts a success response", () => {
    expect(
      agentHostStartRunResponseSchema.safeParse({
        ok: true,
        runHandle: { agentRunId: "run-1", startedAt: 1_700_000_000 },
      }).success,
    ).toBe(true);
  });

  it("accepts a failure response", () => {
    expect(
      agentHostStartRunResponseSchema.safeParse({
        ok: false,
        error: { kind: "tool_error", message: "boom" },
      }).success,
    ).toBe(true);
  });

  it("rejects a success without runHandle", () => {
    expect(
      agentHostStartRunResponseSchema.safeParse({ ok: true }).success,
    ).toBe(false);
  });

  it("rejects a startedAt that is negative", () => {
    expect(
      agentHostStartRunResponseSchema.safeParse({
        ok: true,
        runHandle: { agentRunId: "run-1", startedAt: -1 },
      }).success,
    ).toBe(false);
  });
});

describe("agentHostCancelRunRequestSchema", () => {
  it("accepts a valid cancel payload", () => {
    expect(
      agentHostCancelRunRequestSchema.safeParse({
        agentRunId: "run-1",
        reason: "user pressed cancel",
      }).success,
    ).toBe(true);
  });

  it("rejects oversized reason text", () => {
    expect(
      agentHostCancelRunRequestSchema.safeParse({
        agentRunId: "run-1",
        reason: "x".repeat(501),
      }).success,
    ).toBe(false);
  });

  it("supports alreadyTerminal in the success response", () => {
    expect(
      agentHostCancelRunResponseSchema.safeParse({
        ok: true,
        alreadyTerminal: true,
      }).success,
    ).toBe(true);
    expect(
      agentHostCancelRunResponseSchema.safeParse({ ok: true }).success,
    ).toBe(true);
  });
});

describe("agentHostExecuteToolRequestSchema", () => {
  const valid = {
    agentRunId: "run-1",
    seq: 0,
    toolName: "fs_write",
    input: { path: "/tmp/x" },
  };

  it("accepts a valid tool call", () => {
    expect(agentHostExecuteToolRequestSchema.safeParse(valid).success).toBe(
      true,
    );
  });

  it("accepts an approvalGrantToken", () => {
    expect(
      agentHostExecuteToolRequestSchema.safeParse({
        ...valid,
        approvalGrantToken: "tok-1",
      }).success,
    ).toBe(true);
  });

  it("rejects toolName that does not match the snake_case rule", () => {
    expect(
      agentHostExecuteToolRequestSchema.safeParse({
        ...valid,
        toolName: "Fs_Write",
      }).success,
    ).toBe(false);
  });

  it("rejects an oversized approvalGrantToken", () => {
    expect(
      agentHostExecuteToolRequestSchema.safeParse({
        ...valid,
        approvalGrantToken: "x".repeat(257),
      }).success,
    ).toBe(false);
  });

  it("rejects negative seq", () => {
    expect(
      agentHostExecuteToolRequestSchema.safeParse({ ...valid, seq: -1 })
        .success,
    ).toBe(false);
  });
});

describe("agentHostExecuteToolResponseSchema", () => {
  it("accepts an envelope on success", () => {
    expect(
      agentHostExecuteToolResponseSchema.safeParse({
        ok: true,
        envelope: { content: [], finishReason: "stop" },
      }).success,
    ).toBe(true);
  });

  it("accepts a failure with optional interrupt", () => {
    expect(
      agentHostExecuteToolResponseSchema.safeParse({
        ok: false,
        error: { kind: "interrupt_required", message: "approval needed" },
        interrupt: { interruptId: "int-1" },
      }).success,
    ).toBe(true);
  });
});

describe("agentHostReadVfsRequestSchema", () => {
  it("accepts a valid VFS read", () => {
    expect(
      agentHostReadVfsRequestSchema.safeParse({
        agentRunId: "run-1",
        vfsPath: "/scratch/foo.txt",
      }).success,
    ).toBe(true);
  });

  it("accepts an optional range", () => {
    expect(
      agentHostReadVfsRequestSchema.safeParse({
        agentRunId: "run-1",
        vfsPath: "/scratch/foo.txt",
        range: { offsetBytes: 0, byteLength: 1024 },
      }).success,
    ).toBe(true);
  });

  it("rejects a path that contains a .. segment", () => {
    expect(
      agentHostReadVfsRequestSchema.safeParse({
        agentRunId: "run-1",
        vfsPath: "/scratch/../etc/passwd",
      }).success,
    ).toBe(false);
  });

  it("rejects a path containing a null byte", () => {
    expect(
      agentHostReadVfsRequestSchema.safeParse({
        agentRunId: "run-1",
        vfsPath: "/scratch/foo\x00bar",
      }).success,
    ).toBe(false);
  });

  it("rejects a path that does not start with /", () => {
    expect(
      agentHostReadVfsRequestSchema.safeParse({
        agentRunId: "run-1",
        vfsPath: "scratch/foo.txt",
      }).success,
    ).toBe(false);
  });

  it("rejects a range byteLength exceeding the cap", () => {
    expect(
      agentHostReadVfsRequestSchema.safeParse({
        agentRunId: "run-1",
        vfsPath: "/scratch/foo.txt",
        range: { offsetBytes: 0, byteLength: MAX_VFS_READ_BYTES + 1 },
      }).success,
    ).toBe(false);
  });
});

describe("agentHostReadVfsResponseSchema", () => {
  it("accepts a text payload", () => {
    expect(
      agentHostReadVfsResponseSchema.safeParse({
        ok: true,
        kind: "text",
        bytes: "hello",
        byteSize: 5,
      }).success,
    ).toBe(true);
  });

  it("rejects a bytes payload exceeding the cap", () => {
    expect(
      agentHostReadVfsResponseSchema.safeParse({
        ok: true,
        kind: "text",
        bytes: "x".repeat(MAX_VFS_READ_BYTES + 1),
        byteSize: MAX_VFS_READ_BYTES + 1,
      }).success,
    ).toBe(false);
  });
});

describe("agentHostWriteVfsRequestSchema", () => {
  const valid = {
    agentRunId: "run-1",
    vfsPath: "/scratch/foo.txt",
    kind: "text" as const,
    bytes: "hello",
    approvalGrantToken: "tok-1",
  };

  it("accepts a valid write", () => {
    expect(agentHostWriteVfsRequestSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects a write missing the approvalGrantToken", () => {
    const { approvalGrantToken: _omit, ...rest } = valid;
    expect(agentHostWriteVfsRequestSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects an empty approvalGrantToken", () => {
    expect(
      agentHostWriteVfsRequestSchema.safeParse({
        ...valid,
        approvalGrantToken: "",
      }).success,
    ).toBe(false);
  });

  it("rejects an oversized bytes payload", () => {
    expect(
      agentHostWriteVfsRequestSchema.safeParse({
        ...valid,
        bytes: "x".repeat(MAX_VFS_READ_BYTES + 1),
      }).success,
    ).toBe(false);
  });

  it("rejects a path containing .. segments", () => {
    expect(
      agentHostWriteVfsRequestSchema.safeParse({
        ...valid,
        vfsPath: "/scratch/../etc/passwd",
      }).success,
    ).toBe(false);
  });

  it("supports a failure response with an interrupt", () => {
    expect(
      agentHostWriteVfsResponseSchema.safeParse({
        ok: false,
        error: { kind: "interrupt_required", message: "approval needed" },
        interrupt: { interruptId: "int-1" },
      }).success,
    ).toBe(true);
  });
});

describe("agentHostCreateResultRefRequestSchema", () => {
  const valid = {
    agentRunId: "run-1",
    kind: "tool_output",
    bytes: "hello",
    encoding: "text" as const,
  };

  it("accepts a valid create-ref payload", () => {
    expect(agentHostCreateResultRefRequestSchema.safeParse(valid).success).toBe(
      true,
    );
  });

  it("rejects an oversized bytes payload", () => {
    expect(
      agentHostCreateResultRefRequestSchema.safeParse({
        ...valid,
        bytes: "x".repeat(MAX_VFS_READ_BYTES + 1),
      }).success,
    ).toBe(false);
  });

  it("rejects an oversized previewText", () => {
    expect(
      agentHostCreateResultRefRequestSchema.safeParse({
        ...valid,
        previewText: "x".repeat(4097),
      }).success,
    ).toBe(false);
  });

  it("emits the local_state storage literal in the success response", () => {
    expect(
      agentHostCreateResultRefResponseSchema.safeParse({
        ok: true,
        refId: "ref-1",
        storage: "local_state",
      }).success,
    ).toBe(true);
    expect(
      agentHostCreateResultRefResponseSchema.safeParse({
        ok: true,
        refId: "ref-1",
        storage: "convex_storage",
      }).success,
    ).toBe(false);
  });
});

describe("agentHostPromoteResultRefRequestSchema", () => {
  it("accepts a promote payload with a valid storage target", () => {
    expect(
      agentHostPromoteResultRefRequestSchema.safeParse({
        agentRunId: "run-1",
        refId: "ref-1",
        target: { kind: "convex_storage", storageId: "stor-1" },
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown storage kind", () => {
    expect(
      agentHostPromoteResultRefRequestSchema.safeParse({
        agentRunId: "run-1",
        refId: "ref-1",
        target: { kind: "nope", storageId: "stor-1" },
      }).success,
    ).toBe(false);
  });

  it("returns the canonical storage on success", () => {
    expect(
      agentHostPromoteResultRefResponseSchema.safeParse({
        ok: true,
        refId: "ref-1",
        storage: { kind: "convex_storage", storageId: "stor-1" },
      }).success,
    ).toBe(true);
  });
});

describe("agentHostFlushProjectionRequestSchema", () => {
  it("accepts an empty payload", () => {
    expect(agentHostFlushProjectionRequestSchema.safeParse({}).success).toBe(
      true,
    );
  });

  it("accepts a maxBatch", () => {
    expect(
      agentHostFlushProjectionRequestSchema.safeParse({ maxBatch: 100 }).success,
    ).toBe(true);
  });

  it("rejects a maxBatch above the cap", () => {
    expect(
      agentHostFlushProjectionRequestSchema.safeParse({ maxBatch: 1001 })
        .success,
    ).toBe(false);
  });

  it("rejects a non-positive maxBatch", () => {
    expect(
      agentHostFlushProjectionRequestSchema.safeParse({ maxBatch: 0 }).success,
    ).toBe(false);
  });

  it("emits flushed/failed counts on success", () => {
    expect(
      agentHostFlushProjectionResponseSchema.safeParse({
        ok: true,
        flushed: 7,
        failed: 0,
      }).success,
    ).toBe(true);
    expect(
      agentHostFlushProjectionResponseSchema.safeParse({
        ok: true,
        flushed: 0,
        failed: 0,
        retryAfterMs: 1500,
      }).success,
    ).toBe(true);
  });
});

// P1 (message-persistence rebuild) — localMessages.listByConversation
describe("agentHostListLocalMessages schemas", () => {
  it("registers the dot.case method name", () => {
    expect(agentHostIpcMethods.listLocalMessages).toBe(
      "localMessages.listByConversation",
    );
  });

  it("accepts a valid request and rejects an empty conversationId", () => {
    expect(
      agentHostListLocalMessagesRequestSchema.safeParse({
        conversationId: "conv_1",
      }).success,
    ).toBe(true);
    expect(
      agentHostListLocalMessagesRequestSchema.safeParse({ conversationId: "" })
        .success,
    ).toBe(false);
    expect(
      agentHostListLocalMessagesRequestSchema.safeParse({}).success,
    ).toBe(false);
  });

  it("accepts a well-formed success response with rows", () => {
    const parsed = agentHostListLocalMessagesResponseSchema.safeParse({
      ok: true,
      messages: [
        {
          messageId: "m_1",
          conversationId: "conv_1",
          orgId: "org_1",
          employeeId: null,
          taskId: null,
          agentRunId: "run_1",
          role: "assistant",
          kind: "chat",
          channel: "dashboard",
          content: "hi",
          uiParts: [{ type: "text", text: "hi" }],
          requestId: "ui:m_1",
          externalMessageId: null,
          commitSeq: null,
          createdAt: "2026-05-30T00:00:00.000Z",
          updatedAt: "2026-05-30T00:00:00.000Z",
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a row with a role outside the union", () => {
    const parsed = localMessageRowSchema.safeParse({
      messageId: "m_1",
      conversationId: "conv_1",
      orgId: "org_1",
      employeeId: null,
      taskId: null,
      agentRunId: null,
      role: "bogus",
      kind: "chat",
      channel: "dashboard",
      content: "x",
      uiParts: [],
      requestId: null,
      externalMessageId: null,
      commitSeq: null,
      createdAt: "2026-05-30T00:00:00.000Z",
      updatedAt: "2026-05-30T00:00:00.000Z",
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts an error response", () => {
    expect(
      agentHostListLocalMessagesResponseSchema.safeParse({
        ok: false,
        error: { kind: "tool_error", message: "boom" },
      }).success,
    ).toBe(true);
  });

  it("round-trips through the parse helpers", () => {
    expect(
      parseAgentHostListLocalMessagesRequest({ conversationId: "conv_1" }),
    ).toEqual({ conversationId: "conv_1" });
    expect(
      parseAgentHostListLocalMessagesResponse({ ok: true, messages: [] }),
    ).toEqual({ ok: true, messages: [] });
  });
});
