import { describe, expect, it } from "vitest";
import {
  CodexApprovalBroker,
  type CodexApprovalBrokerClock,
  CodexApprovalWaitError,
} from "./codex-approval-broker.js";

function makeControllableClock(): {
  clock: CodexApprovalBrokerClock;
  flushTimers: () => void;
} {
  let nextHandle = 1;
  const timers = new Map<number, () => void>();
  return {
    clock: {
      setTimeout: (fn: () => void) => {
        const handle = nextHandle++;
        timers.set(handle, fn);
        return handle as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (handle) => {
        timers.delete(handle as unknown as number);
      },
    },
    flushTimers: () => {
      const fns = [...timers.values()];
      timers.clear();
      for (const fn of fns) fn();
    },
  };
}

describe("CodexApprovalBroker", () => {
  it("resolves a pending wait with the out-of-band accept decision", async () => {
    const broker = new CodexApprovalBroker();
    const wait = broker.waitForDecision("a1");
    expect(broker.stateOf("a1")).toBe("pending");
    broker.resolve("a1", "accept");
    await expect(wait).resolves.toEqual({
      approvalId: "a1",
      state: "accepted",
      decision: "accept",
    });
    expect(broker.stateOf("a1")).toBe("accepted");
  });

  it("maps each decision to its terminal state", async () => {
    const broker = new CodexApprovalBroker();
    const cases = [
      ["accept", "accepted"],
      ["accept_for_session", "accepted_for_session"],
      ["decline", "declined"],
      ["cancel", "cancelled"],
    ] as const;
    for (const [decision, state] of cases) {
      const id = `id_${decision}`;
      const wait = broker.waitForDecision(id);
      broker.resolve(id, decision);
      await expect(wait).resolves.toEqual({
        approvalId: id,
        state,
        decision,
      });
    }
  });

  it("times out to expired + cancel and clears the timer", async () => {
    const { clock, flushTimers } = makeControllableClock();
    const broker = new CodexApprovalBroker(clock);
    const wait = broker.waitForDecision("t1", { timeoutMs: 1000 });
    flushTimers();
    await expect(wait).resolves.toEqual({
      approvalId: "t1",
      state: "expired",
      decision: "cancel",
    });
    expect(broker.stateOf("t1")).toBe("expired");
  });

  it("orphanAll rejects every pending waiter and returns the orphaned ids", async () => {
    const broker = new CodexApprovalBroker();
    const wait1 = broker.waitForDecision("o1");
    const wait2 = broker.waitForDecision("o2");
    const orphaned = broker.orphanAll();
    expect([...orphaned].sort()).toEqual(["o1", "o2"]);
    await expect(wait1).rejects.toBeInstanceOf(CodexApprovalWaitError);
    await expect(wait2).rejects.toMatchObject({ reason: "orphaned" });
    expect(broker.stateOf("o1")).toBe("orphaned");
  });

  it("orphanAll leaves already-settled records untouched", async () => {
    const broker = new CodexApprovalBroker();
    const wait = broker.waitForDecision("s1");
    broker.resolve("s1", "accept");
    await wait;
    const orphaned = broker.orphanAll();
    expect(orphaned).toEqual([]);
    expect(broker.stateOf("s1")).toBe("accepted");
  });

  it("is idempotent: the first terminal transition wins, later ones are no-ops", async () => {
    const broker = new CodexApprovalBroker();
    const wait = broker.waitForDecision("i1");
    broker.resolve("i1", "accept");
    broker.resolve("i1", "decline"); // late, ignored
    broker.cancel("i1"); // late, ignored
    await expect(wait).resolves.toMatchObject({ state: "accepted" });
    expect(broker.stateOf("i1")).toBe("accepted");
  });

  it("supports resolve-before-wait (out-of-band decision races ahead of the callback)", async () => {
    const broker = new CodexApprovalBroker();
    broker.resolve("r1", "decline");
    expect(broker.stateOf("r1")).toBe("declined");
    await expect(broker.waitForDecision("r1")).resolves.toEqual({
      approvalId: "r1",
      state: "declined",
      decision: "decline",
    });
  });

  it("rejects a wait on an already-orphaned id", async () => {
    const broker = new CodexApprovalBroker();
    broker.waitForDecision("x1").catch(() => {});
    broker.orphanAll();
    await expect(broker.waitForDecision("x1")).rejects.toMatchObject({
      reason: "orphaned",
    });
  });

  it("reports pending ids for the orphan sweep", () => {
    const broker = new CodexApprovalBroker();
    broker.waitForDecision("p1").catch(() => {});
    broker.waitForDecision("p2").catch(() => {});
    broker.resolve("p2", "accept");
    expect(broker.pendingApprovalIds()).toEqual(["p1"]);
  });

  it("cancel settles a pending wait with the cancel decision", async () => {
    const broker = new CodexApprovalBroker();
    const wait = broker.waitForDecision("c1");
    broker.cancel("c1");
    await expect(wait).resolves.toEqual({
      approvalId: "c1",
      state: "cancelled",
      decision: "cancel",
    });
  });
});
