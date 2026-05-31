import { describe, expect, it, vi } from "vitest";
import {
  createConvexWorkflowHookPort,
  toResultApi,
} from "./convex-workflow-hook-port";
import type { HookToken } from "./workflow-hook-port";

const refs = {
  recordSuspension: { __ref: "recordSuspension" },
  recordResume: { __ref: "recordResume" },
};

// HookToken is a branded string; brand bare strings for the resume requests.
const token = (value: string): HookToken => value as HookToken;

describe("createConvexWorkflowHookPort", () => {
  it("create() records the suspension via the injected runMutation", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const port = createConvexWorkflowHookPort({ runMutation, refs });

    const result = await port.create({
      orgId: "org_1",
      kind: "approval",
      interruptId: "int_1",
      payload: { toolName: "shell" },
    });

    expect(result).toEqual({ hookToken: "int_1", interruptId: "int_1" });
    expect(runMutation).toHaveBeenCalledWith(refs.recordSuspension, {
      orgId: "org_1",
      kind: "approval",
      interruptId: "int_1",
      hookToken: "int_1",
      payload: { toolName: "shell" },
    });
  });

  it("resume() records the decision + triggers the event via runMutation", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const port = createConvexWorkflowHookPort({ runMutation, refs });

    const result = await port.resume({
      hookToken: token("int_1"),
      idempotencyKey: "idem_1",
      actor: { id: "user_1", role: "admin" },
      payload: { decision: "approved" },
    });

    expect(result).toEqual({ resumed: true });
    expect(runMutation).toHaveBeenCalledWith(refs.recordResume, {
      hookToken: "int_1",
      idempotencyKey: "idem_1",
      actor: { id: "user_1", role: "admin" },
      payload: { decision: "approved" },
    });
  });

  it("create() validates input at the seam (rejects empty orgId)", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const port = createConvexWorkflowHookPort({ runMutation, refs });

    await expect(
      port.create({
        orgId: "",
        kind: "approval",
        interruptId: "int_1",
        payload: {},
      }),
    ).rejects.toBeDefined();
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("toResultApi maps a thrown error into err(...)", async () => {
    const runMutation = vi.fn().mockRejectedValue(new Error("boom"));
    const api = toResultApi(createConvexWorkflowHookPort({ runMutation, refs }));

    const result = await api.resume({
      hookToken: token("int_1"),
      idempotencyKey: "idem_1",
      actor: { id: "user_1" },
      payload: {},
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("boom");
    }
  });

  it("toResultApi wraps a successful suspend in ok(...)", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const api = toResultApi(createConvexWorkflowHookPort({ runMutation, refs }));

    const result = await api.suspend({
      orgId: "org_1",
      kind: "user_input",
      interruptId: "int_42",
      payload: { prompt: "name?" },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({
        hookToken: "int_42",
        interruptId: "int_42",
      });
    }
  });
});
