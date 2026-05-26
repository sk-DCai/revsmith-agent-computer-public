import { describe, expect, it, vi } from "vitest";
import {
  IdempotencyKeySchema,
  LeaseHookTokenSchema,
  type LeaseBeginRequest,
} from "../lease-port.js";
import { runGated } from "../lease-policy.js";
import { createInMemoryLeasePort } from "../in-memory-lease-port.js";

function buildRequest(
  overrides: Partial<LeaseBeginRequest> = {},
): LeaseBeginRequest {
  return {
    orgId: "org_1",
    employeeId: "emp_1",
    toolName: "shell_run",
    actionType: "local_shell.run",
    intent: "run a script",
    riskLevel: "medium",
    displayArgs: "command: echo hi",
    argsHash: "deadbeef",
    idempotencyKey: IdempotencyKeySchema.parse("idem_1"),
    hookToken: LeaseHookTokenSchema.parse("hook_1"),
    ...overrides,
  };
}

describe("runGated", () => {
  it("returns requires_approval when begin is gated", async () => {
    const port = createInMemoryLeasePort();
    const executor = vi.fn(async () => "should_not_run");
    const out = await runGated({
      port,
      request: buildRequest(),
      leaseMs: 30_000,
      executor,
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.kind).toBe("requires_approval");
    }
    expect(executor).not.toHaveBeenCalled();
  });

  it("executes via claim → executor → complete on local-allow", async () => {
    const port = createInMemoryLeasePort();
    const req = buildRequest({ localDecision: "allow" });
    const executor = vi.fn(async () => ({ value: 42 }));
    const out = await runGated({
      port,
      request: req,
      leaseMs: 30_000,
      executor,
    });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.value.kind).toBe("executed");
      expect(out.value.value).toEqual({ value: 42 });
    }
    expect(executor).toHaveBeenCalledTimes(1);
    const row = port.inspect(req.idempotencyKey);
    expect(row?.status).toBe("succeeded");
  });

  it("returns cached on already_succeeded begin", async () => {
    const port = createInMemoryLeasePort();
    const req = buildRequest();
    port.setBeginOutcome(req.idempotencyKey, {
      state: "already_succeeded",
      idempotencyKey: req.idempotencyKey,
      result: "cached_value",
    });
    const executor = vi.fn(async () => "fresh_value");
    const out = await runGated({
      port,
      request: req,
      leaseMs: 30_000,
      executor,
    });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.value.kind).toBe("cached");
      expect(out.value.value).toBe("cached_value");
    }
    expect(executor).not.toHaveBeenCalled();
  });

  it("denies when local-decision says deny", async () => {
    const port = createInMemoryLeasePort();
    const req = buildRequest({
      localDecision: "deny",
      localReason: "blocked path",
    });
    const out = await runGated({
      port,
      request: req,
      leaseMs: 30_000,
      executor: async () => {
        throw new Error("should not run");
      },
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.kind).toBe("denied");
      expect(out.error).toMatchObject({ reason: "blocked path" });
    }
  });

  it("transitions to failed and frees the lease when executor throws", async () => {
    const port = createInMemoryLeasePort();
    const req = buildRequest({ localDecision: "allow" });
    const out = await runGated({
      port,
      request: req,
      leaseMs: 30_000,
      executor: async () => {
        throw new Error("disk full");
      },
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error.kind).toBe("failed");
      expect(out.error).toMatchObject({ reason: "disk full" });
    }
    const row = port.inspect(req.idempotencyKey);
    expect(row?.status).toBe("denied");
    expect(row?.leaseToken).toBeUndefined();
  });

  it("is idempotent across two begin calls with same key", async () => {
    const port = createInMemoryLeasePort();
    const req = buildRequest({ localDecision: "allow" });
    const executor = vi.fn(async () => "first");
    const a = await runGated({
      port,
      request: req,
      leaseMs: 30_000,
      executor,
    });
    expect(a.ok).toBe(true);
    // The Convex side returns "already_succeeded" on retry; we simulate
    // that by calling again with the same key — the in-memory port's
    // claim path returns already_succeeded once status === "succeeded".
    const b = await runGated({
      port,
      request: req,
      leaseMs: 30_000,
      executor,
    });
    expect(b.ok).toBe(true);
    if (b.ok) expect(b.value.kind).toBe("cached");
    expect(executor).toHaveBeenCalledTimes(1);
  });
});
