import { describe, expect, it } from "vitest";
import { derivedReuseKey } from "../reuse-key.js";

describe("derivedReuseKey", () => {
  describe("shell_command", () => {
    it("groups bash by command family by default", () => {
      const key = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: { command: "ls -la", cwd: "/work" },
      });
      expect(key).toEqual({
        category: "shell_command",
        commandFamily: "ls",
        groupingKey: "command_family:ls",
      });
    });

    it("strips path prefixes and lowercases the family", () => {
      const key = derivedReuseKey({
        toolName: "shell_run",
        actionType: "local_shell.run",
        input: { command: "/usr/bin/PYTHON3 -m foo", cwd: "/work" },
      });
      expect(key?.commandFamily).toBe("python3");
      expect(key?.groupingKey).toBe("command_family:python3");
    });

    it("groups grep by folder so cross-folder reuse fails", () => {
      const inA = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: { command: "grep foo *.txt", cwd: "/a" },
      });
      const inB = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: { command: "grep foo *.txt", cwd: "/b" },
      });
      expect(inA?.groupingKey).toBe("grep:/a");
      expect(inB?.groupingKey).toBe("grep:/b");
    });

    it("groups rg by folder under the same grep:<folder> namespace", () => {
      const key = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: { command: "rg --hidden foo", cwd: "/work" },
      });
      // rg shares the grep grouping namespace per approvalGate.ts §9.3.
      expect(key?.groupingKey).toBe("grep:/work");
    });

    it("groups grep with empty cwd to _default_", () => {
      const key = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: { command: "grep foo bar.txt" },
      });
      expect(key?.groupingKey).toBe("grep:_default_");
    });

    it("groups python script by script path", () => {
      const key = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: { command: "python3 scripts/clean.py" },
      });
      expect(key?.groupingKey).toBe("python_script:scripts/clean.py");
    });

    it("incorporates a content digest when scriptContent is supplied", () => {
      const a = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: {
          command: "python3 scripts/clean.py",
          scriptContent: "print('a')",
        },
      });
      const b = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: {
          command: "python3 scripts/clean.py",
          scriptContent: "print('b')",
        },
      });
      expect(a?.groupingKey).toMatch(/^python_script:scripts\/clean\.py:[0-9a-f]{8}$/);
      expect(a?.groupingKey).not.toBe(b?.groupingKey);
    });

    it("does not extract a script path for `python -m foo.bar`", () => {
      const key = derivedReuseKey({
        toolName: "bash",
        actionType: "bash",
        input: { command: "python3 -m mypackage.cli arg1" },
      });
      expect(key?.groupingKey).toBe("command_family:python3");
    });
  });

  describe("dependency_install", () => {
    it("sorts and normalizes package names into the grouping key", () => {
      const key = derivedReuseKey({
        toolName: "python_install",
        actionType: "local_shell.python_install",
        input: { packages: ["pandas==2.1", "OpenPyXL"] },
      });
      expect(key).toEqual({
        category: "dependency_install",
        commandFamily: "python",
        groupingKey: "python:openpyxl,pandas",
      });
    });

    it("omits groupingKey when no packages are supplied", () => {
      const key = derivedReuseKey({
        toolName: "python_install",
        actionType: "local_shell.python_install",
        input: { packages: [] },
      });
      expect(key).toEqual({
        category: "dependency_install",
        commandFamily: "python",
      });
    });
  });

  describe("file_delete", () => {
    it("never produces a groupingKey", () => {
      const key = derivedReuseKey({
        toolName: "delete",
        actionType: "local_file.delete",
        input: { paths: ["/a", "/b"] },
      });
      expect(key).toEqual({ category: "file_delete" });
    });
  });

  describe("file_write", () => {
    it("prefers workspaceGrantId when supplied", () => {
      const key = derivedReuseKey({
        toolName: "write",
        actionType: "local_file.write",
        input: { folder: "/work" },
        workspaceGrantId: "wg_123",
      });
      expect(key).toEqual({
        category: "file_write",
        groupingKey: "workspace_grant:wg_123",
      });
    });

    it("falls back to folder grouping when no grant id is provided", () => {
      const key = derivedReuseKey({
        toolName: "write",
        actionType: "local_file.write",
        input: { folder: "/work" },
      });
      expect(key).toEqual({
        category: "file_write",
        groupingKey: "folder:/work",
      });
    });

    it("recovers folder from a single path arg", () => {
      const key = derivedReuseKey({
        toolName: "write",
        actionType: "local_file.write",
        input: { path: "/work/leads.csv" },
      });
      expect(key?.groupingKey).toBe("folder:/work");
    });
  });

  describe("folder_access", () => {
    it("uses folder_path:<path>", () => {
      const key = derivedReuseKey({
        toolName: "folder_access",
        actionType: "folder_access",
        input: { path: "/work/Brand Assets" },
      });
      expect(key).toEqual({
        category: "folder_access",
        groupingKey: "folder_path:/work/Brand Assets",
      });
    });
  });

  describe("saas_write", () => {
    it("uses {account}:{action}", () => {
      const key = derivedReuseKey({
        toolName: "composio_send_email",
        actionType: "composio_send_email",
        input: {
          toolkit: "gmail",
          account: "saad@northwind.co",
          action: "send",
        },
      });
      expect(key).toEqual({
        category: "saas_write",
        groupingKey: "saad@northwind.co:send",
      });
    });

    it("matches via the toolkit field even when the tool name is not prefixed", () => {
      const key = derivedReuseKey({
        toolName: "send_message",
        actionType: "send_message",
        input: { toolkit: "slack", account: "U123", action: "post" },
      });
      expect(key?.category).toBe("saas_write");
      expect(key?.groupingKey).toBe("U123:post");
    });
  });

  it("returns undefined for unrecognized tools", () => {
    expect(
      derivedReuseKey({
        toolName: "todo_write",
        actionType: "write_todos",
        input: { todos: [] },
      }),
    ).toBeUndefined();
  });
});
