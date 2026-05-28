// Tests for the agent-host stdout line schemas (DP-14-f).

import { describe, expect, it } from "vitest";
import {
  agentHostLineSchema,
  agentHostResponseLineSchema,
  agentHostStreamEventLineSchema,
  parseAgentHostLine,
} from "./index.js";

describe("agentHostResponseLineSchema", () => {
  it("accepts a successful response line", () => {
    expect(
      agentHostResponseLineSchema.safeParse({
        kind: "response",
        id: "rpc-1",
        ok: true,
        result: { foo: "bar" },
      }).success,
    ).toBe(true);
  });

  it("accepts a failure response line with an error message", () => {
    expect(
      agentHostResponseLineSchema.safeParse({
        kind: "response",
        id: "rpc-1",
        ok: false,
        error: { message: "boom", kind: "tool_error" },
      }).success,
    ).toBe(true);
  });

  it("rejects a response line missing the id", () => {
    expect(
      agentHostResponseLineSchema.safeParse({
        kind: "response",
        ok: true,
      }).success,
    ).toBe(false);
  });
});

describe("agentHostStreamEventLineSchema", () => {
  it("accepts a stream event line", () => {
    expect(
      agentHostStreamEventLineSchema.safeParse({
        kind: "event",
        agentRunId: "run-1",
        event: { type: "tool.started", toolName: "fs_write" },
      }).success,
    ).toBe(true);
  });

  it("rejects an event line missing the agentRunId", () => {
    expect(
      agentHostStreamEventLineSchema.safeParse({
        kind: "event",
        event: { type: "tool.started" },
      }).success,
    ).toBe(false);
  });

  it("rejects an event line with an empty agentRunId", () => {
    expect(
      agentHostStreamEventLineSchema.safeParse({
        kind: "event",
        agentRunId: "",
        event: {},
      }).success,
    ).toBe(false);
  });
});

describe("parseAgentHostLine", () => {
  it("discriminates a response line", () => {
    const line = parseAgentHostLine({
      kind: "response",
      id: "rpc-1",
      ok: true,
      result: 42,
    });
    expect(line.kind).toBe("response");
  });

  it("discriminates an event line", () => {
    const line = parseAgentHostLine({
      kind: "event",
      agentRunId: "run-1",
      event: { type: "run.started" },
    });
    expect(line.kind).toBe("event");
  });

  it("throws on an unknown kind", () => {
    expect(() => parseAgentHostLine({ kind: "heartbeat" })).toThrow();
  });

  it("throws on a missing kind", () => {
    expect(() =>
      parseAgentHostLine({ id: "rpc-1", ok: true }),
    ).toThrow();
  });
});

describe("agentHostLineSchema discriminated union", () => {
  it("safeParse fails for an unknown kind", () => {
    expect(
      agentHostLineSchema.safeParse({ kind: "vendor_error" }).success,
    ).toBe(false);
  });
});
