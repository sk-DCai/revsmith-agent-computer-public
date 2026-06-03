import type { CodexAppServerRequestHandlers } from "ai-sdk-provider-codex-cli";
import { describe, expect, it, vi } from "vitest";
import {
  CodexApprovalBroker,
  type CodexApprovalBrokerClock,
} from "./codex-approval-broker.js";
import {
  type CodexApprovalCreateArgs,
  type CodexApprovalPersistencePort,
  type CodexApprovalResolveArgs,
  createCodexApprovalServerRequests,
  sweepOrphanedApprovalsOnBoot,
} from "./codex-approval-handler.js";

// ---------------------------------------------------------------------------
// HERMETIC: no real Codex CLI, no real Convex. We mock the persistence sink (a
// plain async closure set the host would wire to internal.approvals.*) and
// drive the in-memory broker directly to stand in for the out-of-band UI. The
// clock is injectable so timeouts are deterministic (no wall-clock waits).
// ---------------------------------------------------------------------------

// The provider's per-callback request types are package-internal; derive them
// off the exported handler signatures (same approach as the handler module).
type RequiredHandlers = Required<CodexAppServerRequestHandlers>;
type AppServerCommandExecutionApprovalRequest = Parameters<
  RequiredHandlers["onCommandExecutionApproval"]
>[0];
type AppServerFileChangeApprovalRequest = Parameters<
  RequiredHandlers["onFileChangeApproval"]
>[0];
type AppServerSkillApprovalRequest = Parameters<
  RequiredHandlers["onSkillApproval"]
>[0];

/** A controllable clock: timers fire only when `flushTimers()` is called. */
function makeControllableClock(): {
  clock: CodexApprovalBrokerClock;
  flushTimers: () => void;
  pendingTimerCount: () => number;
} {
  let nextHandle = 1;
  const timers = new Map<number, () => void>();
  const clock: CodexApprovalBrokerClock = {
    setTimeout: (fn: () => void) => {
      const handle = nextHandle++;
      timers.set(handle, fn);
      return handle as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as unknown as number);
    },
  };
  return {
    clock,
    flushTimers: () => {
      const fns = [...timers.values()];
      timers.clear();
      for (const fn of fns) fn();
    },
    pendingTimerCount: () => timers.size,
  };
}

/** A spying persistence sink that records create/resolve/expire/orphan calls. */
function makeRecordingPersistence(): {
  port: CodexApprovalPersistencePort;
  creates: CodexApprovalCreateArgs[];
  resolves: CodexApprovalResolveArgs[];
  expires: CodexApprovalResolveArgs[];
  orphans: string[];
} {
  const creates: CodexApprovalCreateArgs[] = [];
  const resolves: CodexApprovalResolveArgs[] = [];
  const expires: CodexApprovalResolveArgs[] = [];
  const orphans: string[] = [];
  const port: CodexApprovalPersistencePort = {
    create: async (args) => {
      creates.push(args);
    },
    resolve: async (args) => {
      resolves.push(args);
    },
    expire: async (args) => {
      expires.push(args);
    },
    orphan: async ({ approvalId }) => {
      orphans.push(approvalId);
    },
  };
  return { port, creates, resolves, expires, orphans };
}

function commandRequest(
  approvalId: string,
  jsonRpcId: number | string = 7,
): AppServerCommandExecutionApprovalRequest {
  return {
    id: jsonRpcId,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread_abc",
      turnId: "turn_def",
      itemId: approvalId,
      approvalId,
      reason: "writable command",
      command: "rm -rf build",
      cwd: "/workspace",
    },
  };
}

function fileChangeRequest(
  approvalId: string,
): AppServerFileChangeApprovalRequest {
  return {
    id: 11,
    method: "item/fileChange/requestApproval",
    params: {
      threadId: "thread_abc",
      turnId: "turn_def",
      itemId: approvalId,
      reason: "apply patch",
    },
  };
}

function skillRequest(approvalId: string): AppServerSkillApprovalRequest {
  return {
    id: 13,
    method: "skill/requestApproval",
    params: { itemId: approvalId, skillName: "deploy" },
  };
}

describe("createCodexApprovalServerRequests", () => {
  it("short approval accepted: persists row INSIDE the handler, then returns { decision: 'accept' }", async () => {
    const broker = new CodexApprovalBroker();
    const persistence = makeRecordingPersistence();
    const handlers = createCodexApprovalServerRequests({ broker, persistence: persistence.port });

    const approvalId = "call_accept_1";
    const handlerPromise = handlers.onCommandExecutionApproval?.(
      commandRequest(approvalId),
    );

    // The durable row MUST exist before the decision is known: let the handler's
    // synchronous create + waitForDecision register, then assert create fired
    // BEFORE any resolution and BEFORE we resolve out of band.
    await vi.waitFor(() => {
      expect(broker.stateOf(approvalId)).toBe("pending");
    });
    expect(persistence.creates).toHaveLength(1);
    expect(persistence.creates[0]?.correlation).toMatchObject({
      kind: "command_execution",
      approvalId,
      jsonRpcId: "7",
      threadId: "thread_abc",
      turnId: "turn_def",
      command: "rm -rf build",
      cwd: "/workspace",
      reason: "writable command",
      toolName: "exec",
    });
    expect(persistence.resolves).toHaveLength(0);

    // Out-of-band UI approves.
    broker.resolve(approvalId, "accept");

    await expect(handlerPromise).resolves.toEqual({ decision: "accept" });
    expect(persistence.resolves).toHaveLength(1);
    expect(persistence.resolves[0]?.outcome.state).toBe("accepted");
    expect(persistence.expires).toHaveLength(0);
  });

  it("acceptForSession maps the broker accept_for_session to { decision: 'acceptForSession' }", async () => {
    const broker = new CodexApprovalBroker();
    const persistence = makeRecordingPersistence();
    const handlers = createCodexApprovalServerRequests({ broker, persistence: persistence.port });
    const approvalId = "call_session_1";
    const handlerPromise = handlers.onCommandExecutionApproval?.(
      commandRequest(approvalId),
    );
    await vi.waitFor(() => expect(broker.stateOf(approvalId)).toBe("pending"));
    broker.resolve(approvalId, "accept_for_session");
    await expect(handlerPromise).resolves.toEqual({ decision: "acceptForSession" });
    expect(persistence.resolves[0]?.outcome.state).toBe("accepted_for_session");
  });

  it("short approval declined: returns { decision: 'decline' } and records the resolution", async () => {
    const broker = new CodexApprovalBroker();
    const persistence = makeRecordingPersistence();
    const handlers = createCodexApprovalServerRequests({ broker, persistence: persistence.port });

    const approvalId = "call_decline_1";
    const handlerPromise = handlers.onCommandExecutionApproval?.(
      commandRequest(approvalId),
    );
    await vi.waitFor(() => expect(broker.stateOf(approvalId)).toBe("pending"));
    expect(persistence.creates).toHaveLength(1);

    broker.resolve(approvalId, "decline");

    await expect(handlerPromise).resolves.toEqual({ decision: "decline" });
    expect(persistence.resolves).toHaveLength(1);
    expect(persistence.resolves[0]?.outcome.state).toBe("declined");
    expect(persistence.expires).toHaveLength(0);
  });

  it("approval TIMEOUT: broker expires the wait, handler returns { decision: 'cancel' } and persists via the expire sink", async () => {
    const { clock, flushTimers, pendingTimerCount } = makeControllableClock();
    const broker = new CodexApprovalBroker(clock);
    const persistence = makeRecordingPersistence();
    const handlers = createCodexApprovalServerRequests({
      broker,
      persistence: persistence.port,
      timeoutMs: 120_000,
    });

    const approvalId = "call_timeout_1";
    const handlerPromise = handlers.onCommandExecutionApproval?.(
      commandRequest(approvalId),
    );
    await vi.waitFor(() => {
      expect(broker.stateOf(approvalId)).toBe("pending");
      expect(pendingTimerCount()).toBe(1);
    });
    expect(persistence.creates).toHaveLength(1);

    // No out-of-band decision — the timeout fires.
    flushTimers();

    await expect(handlerPromise).resolves.toEqual({ decision: "cancel" });
    expect(broker.stateOf(approvalId)).toBe("expired");
    // Timeout uses the EXPIRE sink, never the resolve sink.
    expect(persistence.expires).toHaveLength(1);
    expect(persistence.expires[0]?.outcome.state).toBe("expired");
    expect(persistence.resolves).toHaveLength(0);
  });

  it("restart during pending: orphan sweep fences the broker, marks the row orphaned, and the stale JSON-RPC id is NOT answerable", async () => {
    const broker = new CodexApprovalBroker();
    const persistence = makeRecordingPersistence();
    const onError = vi.fn();
    const handlers = createCodexApprovalServerRequests({
      broker,
      persistence: persistence.port,
      onError,
    });

    const approvalId = "call_orphan_1";
    const handlerPromise = handlers.onCommandExecutionApproval?.(
      commandRequest(approvalId, "rpc-99"),
    );
    await vi.waitFor(() => expect(broker.stateOf(approvalId)).toBe("pending"));
    expect(persistence.creates).toHaveLength(1);

    // Simulate RevSmith boot / connection loss: fence in-flight approvals.
    const sweep = await sweepOrphanedApprovalsOnBoot({
      broker,
      persistence: persistence.port,
      onError,
    });

    expect(sweep.orphanedApprovalIds).toEqual([approvalId]);
    expect(broker.stateOf(approvalId)).toBe("orphaned");
    expect(persistence.orphans).toEqual([approvalId]);

    // The blocking handler unblocks without answering the dead JSON-RPC id with
    // a positive decision — the safe `cancel` fallback, and NO resolve write.
    await expect(handlerPromise).resolves.toEqual({ decision: "cancel" });
    expect(persistence.resolves).toHaveLength(0);
    expect(persistence.expires).toHaveLength(0);
    // The orphan was surfaced (never silently swallowed).
    expect(onError).toHaveBeenCalled();

    // The stale JSON-RPC id is NOT answerable: a late out-of-band resolve is a
    // no-op (the record is terminally orphaned), so the handler cannot flip.
    broker.resolve(approvalId, "accept");
    expect(broker.stateOf(approvalId)).toBe("orphaned");
  });

  it("file-change approval maps onto the FileChange { decision } string union", async () => {
    const broker = new CodexApprovalBroker();
    const persistence = makeRecordingPersistence();
    const handlers = createCodexApprovalServerRequests({ broker, persistence: persistence.port });
    const approvalId = "call_file_1";
    const handlerPromise = handlers.onFileChangeApproval?.(
      fileChangeRequest(approvalId),
    );
    await vi.waitFor(() => expect(broker.stateOf(approvalId)).toBe("pending"));
    expect(persistence.creates[0]?.correlation.kind).toBe("file_change");
    broker.resolve(approvalId, "accept");
    await expect(handlerPromise).resolves.toEqual({ decision: "accept" });
  });

  it("skill approval maps accept -> 'approve' and decline -> 'decline' (skill-only vocabulary)", async () => {
    const broker = new CodexApprovalBroker();
    const persistence = makeRecordingPersistence();
    const handlers = createCodexApprovalServerRequests({ broker, persistence: persistence.port });

    const approveId = "call_skill_approve";
    const approvePromise = handlers.onSkillApproval?.(skillRequest(approveId));
    await vi.waitFor(() => expect(broker.stateOf(approveId)).toBe("pending"));
    expect(persistence.creates[0]?.correlation).toMatchObject({
      kind: "skill",
      approvalId: approveId,
      toolName: "deploy",
    });
    broker.resolve(approveId, "accept");
    await expect(approvePromise).resolves.toEqual({ decision: "approve" });

    const declineId = "call_skill_decline";
    const declinePromise = handlers.onSkillApproval?.(skillRequest(declineId));
    await vi.waitFor(() => expect(broker.stateOf(declineId)).toBe("pending"));
    broker.resolve(declineId, "decline");
    await expect(declinePromise).resolves.toEqual({ decision: "decline" });
  });

  it("propagates a persistence.create failure (never executes an op whose intent was not recorded)", async () => {
    const broker = new CodexApprovalBroker();
    const onError = vi.fn();
    const failingCreate: CodexApprovalPersistencePort = {
      create: async () => {
        throw new Error("convex create failed");
      },
      resolve: async () => {},
      expire: async () => {},
    };
    const handlers = createCodexApprovalServerRequests({
      broker,
      persistence: failingCreate,
      onError,
    });
    await expect(
      handlers.onCommandExecutionApproval?.(commandRequest("call_create_fail")),
    ).rejects.toThrow("convex create failed");
    // Never reached the wait: nothing pending in the broker.
    expect(broker.stateOf("call_create_fail")).toBeUndefined();
  });

  it("a failed resolve write does not flip the already-decided answer", async () => {
    const broker = new CodexApprovalBroker();
    const onError = vi.fn();
    const port: CodexApprovalPersistencePort = {
      create: async () => {},
      resolve: async () => {
        throw new Error("convex resolve failed");
      },
      expire: async () => {},
    };
    const handlers = createCodexApprovalServerRequests({ broker, persistence: port, onError });
    const approvalId = "call_resolve_fail";
    const handlerPromise = handlers.onCommandExecutionApproval?.(
      commandRequest(approvalId),
    );
    await vi.waitFor(() => expect(broker.stateOf(approvalId)).toBe("pending"));
    broker.resolve(approvalId, "accept");
    // Decision still returned despite the resolve-write failure; error surfaced.
    await expect(handlerPromise).resolves.toEqual({ decision: "accept" });
    expect(onError).toHaveBeenCalled();
  });
});
