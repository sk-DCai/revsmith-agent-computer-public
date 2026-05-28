// Tests for the agent-host control-plane IPC schemas.

import { describe, expect, it } from "vitest";
import {
  agentHostCheckpointSnapshotRequestSchema,
  agentHostCheckpointSnapshotResponseSchema,
  agentHostPushConvexConfigRequestSchema,
  agentHostPushConvexConfigResponseSchema,
  agentHostShutdownRequestSchema,
  agentHostShutdownResponseSchema,
  agentHostUpdateGrantsRequestSchema,
  agentHostUpdateGrantsResponseSchema,
} from "./index.js";

const validGrant = {
  workspaceGrantId: "grant-1",
  nodeId: "node-1",
  rootDir: "/Users/dev/projects/foo",
  permissions: { read: true, write: true, shell: false },
};

describe("agentHostUpdateGrantsRequestSchema", () => {
  it("accepts an empty grant set", () => {
    expect(
      agentHostUpdateGrantsRequestSchema.safeParse({ grants: [] }).success,
    ).toBe(true);
  });

  it("accepts a populated grant set", () => {
    expect(
      agentHostUpdateGrantsRequestSchema.safeParse({ grants: [validGrant] })
        .success,
    ).toBe(true);
  });

  it("rejects when grants is not an array", () => {
    expect(
      agentHostUpdateGrantsRequestSchema.safeParse({ grants: validGrant })
        .success,
    ).toBe(false);
  });

  it("rejects an invalid permissions block in a grant", () => {
    expect(
      agentHostUpdateGrantsRequestSchema.safeParse({
        grants: [
          {
            ...validGrant,
            permissions: { read: true, write: "yes", shell: false },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("emits an ok shape for the success response", () => {
    expect(
      agentHostUpdateGrantsResponseSchema.safeParse({ ok: true }).success,
    ).toBe(true);
  });
});

describe("agentHostShutdownRequestSchema", () => {
  it("accepts an empty payload", () => {
    expect(agentHostShutdownRequestSchema.safeParse({}).success).toBe(true);
  });

  it("accepts a timeoutMs", () => {
    expect(
      agentHostShutdownRequestSchema.safeParse({ timeoutMs: 5_000 }).success,
    ).toBe(true);
  });

  it("rejects a timeoutMs above the cap", () => {
    expect(
      agentHostShutdownRequestSchema.safeParse({ timeoutMs: 60_001 }).success,
    ).toBe(false);
  });

  it("rejects a non-positive timeoutMs", () => {
    expect(
      agentHostShutdownRequestSchema.safeParse({ timeoutMs: 0 }).success,
    ).toBe(false);
  });

  it("emits an ok shape for the success response", () => {
    expect(agentHostShutdownResponseSchema.safeParse({ ok: true }).success).toBe(
      true,
    );
  });
});

describe("agentHostCheckpointSnapshotRequestSchema", () => {
  it("accepts a checkpoint payload", () => {
    expect(
      agentHostCheckpointSnapshotRequestSchema.safeParse({
        agentRunId: "run-1",
      }).success,
    ).toBe(true);
  });

  it("rejects an empty agentRunId", () => {
    expect(
      agentHostCheckpointSnapshotRequestSchema.safeParse({ agentRunId: "" })
        .success,
    ).toBe(false);
  });

  it("accepts an optional seq in the success response", () => {
    expect(
      agentHostCheckpointSnapshotResponseSchema.safeParse({
        ok: true,
        seq: 42,
      }).success,
    ).toBe(true);
    expect(
      agentHostCheckpointSnapshotResponseSchema.safeParse({ ok: true }).success,
    ).toBe(true);
  });

  it("rejects a negative seq", () => {
    expect(
      agentHostCheckpointSnapshotResponseSchema.safeParse({
        ok: true,
        seq: -1,
      }).success,
    ).toBe(false);
  });
});

describe("agentHostPushConvexConfigRequestSchema", () => {
  it("accepts both convexUrl and authToken", () => {
    expect(
      agentHostPushConvexConfigRequestSchema.safeParse({
        convexUrl: "https://example.convex.cloud",
        authToken: "tok-abc",
      }).success,
    ).toBe(true);
  });

  it("accepts URL-only (partial update before auth completes)", () => {
    expect(
      agentHostPushConvexConfigRequestSchema.safeParse({
        convexUrl: "https://example.convex.cloud",
      }).success,
    ).toBe(true);
  });

  it("accepts token-only (partial update after silent refresh)", () => {
    expect(
      agentHostPushConvexConfigRequestSchema.safeParse({
        authToken: "tok-abc",
      }).success,
    ).toBe(true);
  });

  it("accepts an empty payload (both fields optional)", () => {
    expect(
      agentHostPushConvexConfigRequestSchema.safeParse({}).success,
    ).toBe(true);
  });

  it("rejects a non-URL convexUrl string", () => {
    expect(
      agentHostPushConvexConfigRequestSchema.safeParse({
        convexUrl: "not-a-url",
      }).success,
    ).toBe(false);
  });

  it("accepts an http:// URL at schema level (dispatcher enforces https:// guard)", () => {
    // The Zod .url() validator accepts http:// — the https-only guard is
    // enforced in the dispatcher handler, not in the schema.
    expect(
      agentHostPushConvexConfigRequestSchema.safeParse({
        convexUrl: "http://example.convex.cloud",
      }).success,
    ).toBe(true);
  });

  it("rejects a convexUrl that exceeds 2048 characters", () => {
    expect(
      agentHostPushConvexConfigRequestSchema.safeParse({
        convexUrl: `https://example.convex.cloud/${"a".repeat(2048)}`,
      }).success,
    ).toBe(false);
  });

  it("rejects an authToken that exceeds 8192 characters", () => {
    expect(
      agentHostPushConvexConfigRequestSchema.safeParse({
        authToken: "a".repeat(8193),
      }).success,
    ).toBe(false);
  });

  it("emits an ok:true response shape", () => {
    expect(
      agentHostPushConvexConfigResponseSchema.safeParse({ ok: true }).success,
    ).toBe(true);
  });

  it("emits an ok:false response shape with a typed error", () => {
    expect(
      agentHostPushConvexConfigResponseSchema.safeParse({
        ok: false,
        error: { kind: "validation_error", message: "bad input" },
      }).success,
    ).toBe(true);
  });
});
