// Tests for the agent-host control-plane IPC schemas.

import { describe, expect, it } from "vitest";
import {
  agentHostCheckpointSnapshotRequestSchema,
  agentHostCheckpointSnapshotResponseSchema,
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
