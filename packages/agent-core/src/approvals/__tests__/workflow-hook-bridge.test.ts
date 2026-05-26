import { describe, expect, it } from "vitest";
import { createInMemoryWorkflowHookPort } from "../in-memory-workflow-hook-port.js";
import { createWorkflowHookBridge } from "../workflow-hook-bridge.js";

describe("createWorkflowHookBridge", () => {
  it("creates an approval hook with the right name and kind", async () => {
    const port = createInMemoryWorkflowHookPort();
    const bridge = createWorkflowHookBridge({ port });

    const result = await bridge.create({
      orgId: "org_1",
      kind: "approval",
      interruptId: "int_1",
      payload: {
        interruptId: "int_1",
        intent: "edit invoices",
        category: "file_write",
        riskLevel: "medium",
        actionType: "local_file.write",
        toolName: "write_file",
        displayArgs: { folder: "/work" },
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.envelope.kind).toBe("approval");
      expect(result.value.envelope.interruptId).toBe("int_1");
      expect(typeof result.value.hookToken).toBe("string");
    }
    const def = bridge.hookFor("approval");
    expect(def.name).toBe("revsmith.interrupt.approval");
  });

  it("rejects payloads that fail kind-specific schema", async () => {
    const port = createInMemoryWorkflowHookPort();
    const bridge = createWorkflowHookBridge({ port });
    const result = await bridge.create({
      orgId: "org_1",
      kind: "approval",
      interruptId: "int_2",
      // Missing required fields (intent, category, etc.).
      payload: { interruptId: "int_2" },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation_error");
    }
  });

  it("creates user_input, connection_required, desktop_required, external_event hooks", async () => {
    const port = createInMemoryWorkflowHookPort();
    const bridge = createWorkflowHookBridge({ port });
    const a = await bridge.create({
      orgId: "o",
      kind: "user_input",
      interruptId: "i_a",
      payload: {
        interruptId: "i_a",
        prompt: "Which folder?",
        expectedKind: "text",
      },
    });
    const b = await bridge.create({
      orgId: "o",
      kind: "connection_required",
      interruptId: "i_b",
      payload: {
        interruptId: "i_b",
        appSlug: "gmail",
        requiredScopes: ["mail.send"],
      },
    });
    const c = await bridge.create({
      orgId: "o",
      kind: "desktop_required",
      interruptId: "i_c",
      payload: {
        interruptId: "i_c",
        capabilities: ["file"],
        requiredGrantIds: ["wg_1"],
      },
    });
    const d = await bridge.create({
      orgId: "o",
      kind: "external_event",
      interruptId: "i_d",
      payload: {
        interruptId: "i_d",
        expectedEventName: "stripe.invoice.paid",
        waitKey: "wait_1",
      },
    });
    expect([a, b, c, d].every((r) => r.ok)).toBe(true);
    expect(port.creates().length).toBe(4);
  });

  it("surfaces vendor errors as a typed vendor_error", async () => {
    const port = createInMemoryWorkflowHookPort();
    // Override create to throw.
    const wrapped = {
      ...port,
      create: async () => {
        throw new Error("workflow_offline");
      },
    };
    const bridge = createWorkflowHookBridge({ port: wrapped });
    const result = await bridge.create({
      orgId: "o",
      kind: "user_input",
      interruptId: "i_x",
      payload: {
        interruptId: "i_x",
        prompt: "?",
        expectedKind: "text",
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("vendor_error");
      expect(result.error.message).toBe("workflow_offline");
    }
  });
});
