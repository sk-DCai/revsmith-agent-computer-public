import { describe, expect, it } from "vitest";
import { classifyRisk } from "../risk-rules.js";

describe("classifyRisk", () => {
  it("returns no-risk for approvalRef:none", () => {
    const out = classifyRisk({
      toolName: "ls",
      actionType: "ls",
      approvalRef: "none",
      validatedArgs: { path: "/work" },
    });
    expect(out.reasonCode).toBe("approval_ref_none");
    expect(out.audit).toBe(false);
    expect(out.forceAlwaysInterrupt).toBe(false);
  });

  it("classifies fs.write as medium file_write", () => {
    const out = classifyRisk({
      toolName: "write_file",
      actionType: "local_file.write",
      approvalRef: "fs.write",
      validatedArgs: { path: "/work/x.csv" },
    });
    expect(out).toMatchObject({
      category: "file_write",
      riskLevel: "medium",
      reasonCode: "file_write_default",
      audit: true,
      forceAlwaysInterrupt: false,
    });
  });

  it("upgrades fs.write to file_delete with always-interrupt for delete actions", () => {
    const out = classifyRisk({
      toolName: "delete",
      actionType: "local_file.delete",
      approvalRef: "fs.write",
      validatedArgs: { paths: ["/a", "/b"] },
    });
    expect(out).toMatchObject({
      category: "file_delete",
      riskLevel: "high",
      reasonCode: "file_delete_default",
      audit: true,
      forceAlwaysInterrupt: true,
    });
  });

  it("classifies fs.edit as file_write/medium with file_edit reason", () => {
    const out = classifyRisk({
      toolName: "edit_file",
      actionType: "local_file.edit",
      approvalRef: "fs.edit",
      validatedArgs: { path: "/work/x.csv" },
    });
    expect(out.category).toBe("file_write");
    expect(out.reasonCode).toBe("file_edit_default");
  });

  it("classifies folder access via fs.write actions", () => {
    const out = classifyRisk({
      toolName: "folder_access",
      actionType: "folder_access",
      approvalRef: "fs.write",
      validatedArgs: { path: "/work" },
    });
    expect(out.category).toBe("folder_access");
    expect(out.reasonCode).toBe("folder_access_default");
  });

  describe("shell.exec", () => {
    it("classifies read-only as low/shell_command", () => {
      const out = classifyRisk({
        toolName: "bash",
        actionType: "local_shell.run",
        approvalRef: "shell.exec",
        validatedArgs: { command: "ls", readOnly: true },
      });
      expect(out).toMatchObject({
        category: "shell_command",
        riskLevel: "low",
        reasonCode: "shell_read_only",
        audit: true, // mutation_categories includes shell_command
      });
    });

    it("classifies network egress as high + force-interrupt even when readOnly", () => {
      const out = classifyRisk({
        toolName: "bash",
        actionType: "local_shell.run",
        approvalRef: "shell.exec",
        validatedArgs: { command: "curl http://x", network: "egress", readOnly: true },
      });
      expect(out.riskLevel).toBe("high");
      expect(out.reasonCode).toBe("shell_egress_required");
      expect(out.forceAlwaysInterrupt).toBe(true);
    });

    it("classifies dependency install separately", () => {
      const out = classifyRisk({
        toolName: "python_install",
        actionType: "local_shell.python_install",
        approvalRef: "shell.exec",
        validatedArgs: { packages: ["pandas"] },
      });
      expect(out.category).toBe("dependency_install");
      expect(out.reasonCode).toBe("shell_dependency_install");
    });

    it("default shell mutate is medium", () => {
      const out = classifyRisk({
        toolName: "bash",
        actionType: "local_shell.run",
        approvalRef: "shell.exec",
        validatedArgs: { command: "rm /a" },
      });
      expect(out.riskLevel).toBe("medium");
      expect(out.reasonCode).toBe("shell_mutate_default");
    });
  });

  describe("composio.call", () => {
    it("read intent → low/saas_read_only", () => {
      const out = classifyRisk({
        toolName: "composio_gmail_read",
        actionType: "composio.call",
        approvalRef: "composio.call",
        validatedArgs: { intent: "read" },
      });
      expect(out.riskLevel).toBe("low");
      expect(out.reasonCode).toBe("saas_read_only");
    });

    it("send intent → high but not always-interrupt", () => {
      const out = classifyRisk({
        toolName: "composio_gmail_send",
        actionType: "composio.call",
        approvalRef: "composio.call",
        validatedArgs: { intent: "send" },
      });
      expect(out.riskLevel).toBe("high");
      expect(out.reasonCode).toBe("saas_send_default");
      expect(out.forceAlwaysInterrupt).toBe(false);
    });

    it("delete intent → high + always-interrupt", () => {
      const out = classifyRisk({
        toolName: "composio_gmail_delete",
        actionType: "composio.call",
        approvalRef: "composio.call",
        validatedArgs: { intent: "delete" },
      });
      expect(out.riskLevel).toBe("high");
      expect(out.reasonCode).toBe("saas_delete_default");
      expect(out.forceAlwaysInterrupt).toBe(true);
    });

    it("missing intent defaults to medium write", () => {
      const out = classifyRisk({
        toolName: "composio_unknown",
        actionType: "composio.call",
        approvalRef: "composio.call",
        validatedArgs: {},
      });
      expect(out.riskLevel).toBe("medium");
      expect(out.reasonCode).toBe("saas_write_default");
    });
  });

  it("mcp.call defaults to high saas_write", () => {
    const out = classifyRisk({
      toolName: "mcp_tool",
      actionType: "mcp.call",
      approvalRef: "mcp.call",
      validatedArgs: {},
    });
    expect(out.riskLevel).toBe("high");
    expect(out.reasonCode).toBe("mcp_call_default");
  });

  it("memory.write → memory_write engine-only", () => {
    const out = classifyRisk({
      toolName: "memory_write",
      actionType: "memory.write",
      approvalRef: "memory.write",
      validatedArgs: { content: "..." },
    });
    expect(out.category).toBe("memory_write");
    expect(out.audit).toBe(true);
  });

  it("artifact.promote → artifact_promote engine-only", () => {
    const out = classifyRisk({
      toolName: "promote_artifact",
      actionType: "artifact.promote",
      approvalRef: "artifact.promote",
      validatedArgs: { artifactId: "a1" },
    });
    expect(out.category).toBe("artifact_promote");
    expect(out.audit).toBe(true);
  });

  it.each(["artifact.export", "artifact.share", "artifact.edit"] as const)(
    "%s → artifact_promote engine-only",
    (approvalRef) => {
      const out = classifyRisk({
        toolName: approvalRef.replace(".", "_"),
        actionType: approvalRef,
        approvalRef,
        validatedArgs: { artifactId: "a1" },
      });
      expect(out.category).toBe("artifact_promote");
      expect(out.audit).toBe(true);
    },
  );

  it("task.create → task_create engine-only with low risk", () => {
    const out = classifyRisk({
      toolName: "create_task",
      actionType: "task.create",
      approvalRef: "task.create",
      validatedArgs: { title: "x" },
    });
    expect(out.category).toBe("task_create");
    expect(out.riskLevel).toBe("low");
    // task_create is NOT in MUTATION_CATEGORIES → audit=false (low risk).
    expect(out.audit).toBe(false);
  });
});
