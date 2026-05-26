import { describe, expect, it } from "vitest";
import { formatApprovalCopy, substituteHome } from "../interrupt-formatter.js";

describe("formatApprovalCopy", () => {
  it("file_write with kind", () => {
    const copy = formatApprovalCopy({
      category: "file_write",
      employeeName: "Sara",
      folder: "May Invoices",
      fileCount: 12,
      kind: "invoice",
    });
    expect(copy.title).toBe(
      "Sara wants to edit 12 invoice files in May Invoices.",
    );
    expect(copy.body).toBeUndefined();
  });

  it("file_write singular file", () => {
    const copy = formatApprovalCopy({
      category: "file_write",
      employeeName: "Sara",
      folder: "May",
      fileCount: 1,
    });
    expect(copy.title).toBe("Sara wants to edit 1 file in May.");
  });

  it("file_delete plural", () => {
    const copy = formatApprovalCopy({
      category: "file_delete",
      employeeName: "Sara",
      folder: "May Invoices",
      fileCount: 24,
    });
    expect(copy.title).toBe("Sara wants to delete 24 files in May Invoices.");
  });

  it("folder_access substitutes ~", () => {
    const copy = formatApprovalCopy({
      category: "folder_access",
      employeeName: "Sara",
      path: "/Users/example/Downloads/Brand Assets",
    });
    expect(copy.title).toBe(
      "Sara needs access to ~/Downloads/Brand Assets to finish this.",
    );
  });

  it("shell_command appends terminal period to reason", () => {
    const copy = formatApprovalCopy({
      category: "shell_command",
      employeeName: "Sara",
      folder: "/work",
      reason: "clean the CSV and write a corrected copy",
    });
    expect(copy.title).toBe("Sara wants to run a command in /work.");
    expect(copy.body).toBe(
      "Reason: clean the CSV and write a corrected copy.",
    );
    expect(copy.showDetailLabel).toBe("Show command");
  });

  it("dependency_install joins packages with oxford comma", () => {
    const copy = formatApprovalCopy({
      category: "dependency_install",
      employeeName: "Sara",
      packageList: ["pandas", "openpyxl", "numpy"],
      reason: "clean this spreadsheet",
    });
    expect(copy.title).toBe(
      "Sara needs to install pandas, openpyxl, and numpy to clean this spreadsheet.",
    );
    expect(copy.showDetailLabel).toBe("Show packages");
  });

  it("dependency_install handles empty list", () => {
    const copy = formatApprovalCopy({
      category: "dependency_install",
      employeeName: "Sara",
      packageList: [],
      reason: "complete this task",
    });
    expect(copy.title).toBe(
      "Sara needs to install the requested packages to complete this task.",
    );
  });

  it("saas_write phrasing", () => {
    const copy = formatApprovalCopy({
      category: "saas_write",
      employeeName: "Sara",
      action: "send this invoice email",
      service: "Gmail",
      account: "saad@northwind.co",
    });
    expect(copy.title).toBe(
      "Sara wants to send this invoice email from your Gmail account (saad@northwind.co).",
    );
  });

  it("falls back to default persona on empty employeeName", () => {
    const copy = formatApprovalCopy({
      category: "file_write",
      employeeName: "",
      folder: "x",
      fileCount: 1,
    });
    expect(copy.title.startsWith("Sara")).toBe(true);
  });
});

describe("substituteHome", () => {
  it("substitutes /Users/<name> on macOS-style paths", () => {
    expect(substituteHome("/Users/example/Downloads")).toBe("~/Downloads");
  });
  it("substitutes /home/<name> on linux-style paths", () => {
    expect(substituteHome("/home/example/work")).toBe("~/work");
  });
  it("leaves bare relative paths alone", () => {
    expect(substituteHome("docs/foo")).toBe("docs/foo");
  });
});
