import { describe, expect, it, vi } from "vitest";

import {
  createLocalFileCapabilityDispatcher,
  type AgentRuntimeConvexCall,
} from "./local-file-capability-dispatcher.js";
import { parseLocalFileReadResult } from "./local-file-read.js";

// `AgentRuntimeConvexCall` is generic (`<T>(path, body) => Promise<T>`), which
// `vi.fn` cannot model directly; mock against a concrete monomorphic signature
// and cast at the injection point.
type MockConvexCall = (path: string, body: unknown) => Promise<unknown>;

const ctx = {
  orgId: "org_1",
  employeeId: "emp_1",
  conversationId: "conv_1",
  taskId: "task_1",
  nodeId: "node_1",
  workspaceGrantId: "grant_1",
};

describe("local file capability dispatcher", () => {
  it("enqueues a file capability request and polls until the bridge result is complete", async () => {
    const convexCall = vi
      .fn<MockConvexCall>()
      .mockResolvedValueOnce({
        requestId: "req_1",
        request: { _id: "req_1", status: "pending" },
      })
      .mockResolvedValueOnce({
        request: {
          _id: "req_1",
          status: "completed",
          result: {
            path: "notes/a.txt",
            contentBase64: Buffer.from("hello").toString("base64"),
            size: 5,
            sha256: "hash_read",
          },
        },
      })
      .mockResolvedValue(undefined);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const dispatcher = createLocalFileCapabilityDispatcher({
      ctx,
      convexCallImpl: convexCall as unknown as AgentRuntimeConvexCall,
      sleep,
      now: () => 1_000,
      idFactory: () => "id_1",
    });

    const result = await dispatcher.dispatch({
      method: "local_file.read",
      params: { path: "notes/a.txt" },
    });

    expect(result).toMatchObject({
      path: "notes/a.txt",
      contentBase64: Buffer.from("hello").toString("base64"),
    });
    expect(convexCall).toHaveBeenNthCalledWith(
      1,
      "/api/agent-runtime/capabilityRequests/enqueue",
      expect.objectContaining({
        orgId: "org_1",
        employeeId: "emp_1",
        conversationId: "conv_1",
        taskId: "task_1",
        nodeId: "node_1",
        workspaceGrantId: "grant_1",
        capabilityKind: "file_operations",
        method: "local_file.read",
        params: { path: "notes/a.txt" },
        // Runtime-neutral key: no Vercel Workflow step metadata is consulted, so
        // the dispatcher uses the idFactory-based fallback (the only branch the
        // Next route ever exercised).
        idempotencyKey: "local-file:id_1:1",
        unclaimedExpiresAt: 301_000,
      }),
    );
    expect(convexCall).toHaveBeenNthCalledWith(
      2,
      "/api/agent-runtime/capabilityRequests/get",
      { orgId: "org_1", requestId: "req_1" },
    );
    expect(sleep).not.toHaveBeenCalled();
  });

  it("throws coded bridge errors for terminal failed requests", async () => {
    const convexCall = vi
      .fn<MockConvexCall>()
      .mockResolvedValueOnce({
        request: {
          _id: "req_1",
          status: "failed",
          error: { code: "permission_denied", message: "No grant", retryable: false },
        },
      });
    const dispatcher = createLocalFileCapabilityDispatcher({
      ctx,
      convexCallImpl: convexCall as unknown as AgentRuntimeConvexCall,
    });

    await expect(
      dispatcher.dispatch({
        method: "local_file.stat",
        params: { path: "secret.txt" },
      }),
    ).rejects.toMatchObject({ code: "permission_denied", retryable: false });
  });
});

describe("parseLocalFileReadResult", () => {
  it("passes through a valid read payload and requires a path", () => {
    const parsed = parseLocalFileReadResult({
      path: "notes/a.txt",
      contentBase64: "aGVsbG8=",
      offsetBytes: 2,
      bytesRead: 3,
      size: 11,
      truncated: true,
    });
    expect(parsed).toMatchObject({
      path: "notes/a.txt",
      contentBase64: "aGVsbG8=",
      offsetBytes: 2,
      bytesRead: 3,
      size: 11,
      truncated: true,
    });
  });

  it("throws a coded error when the payload is not a record", () => {
    expect(() => parseLocalFileReadResult("nope")).toThrowError(
      /invalid payload/,
    );
  });

  it("throws a coded error when the payload has no path", () => {
    expect(() => parseLocalFileReadResult({ contentBase64: "aGk=" })).toThrowError(
      /no path/,
    );
  });
});
