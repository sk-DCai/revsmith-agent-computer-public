import { describe, expect, it } from "vitest";
import {
  buildEditProposalDescriptor,
  MAX_EDIT_PROPOSAL_BYTES,
} from "../edit-proposal.js";

const baseInterrupt = {
  toolName: "edit_file",
  toolCallId: "tc-7",
  rawArgs: {
    path: "/workspace/notes.md",
    content: "# new\nbody\n",
  },
};

describe("buildEditProposalDescriptor", () => {
  it("builds an edit descriptor from an interrupt payload + previewBytes", () => {
    const result = buildEditProposalDescriptor({
      mode: "edit",
      interruptPayload: baseInterrupt,
      previewBytes: "# old\nbody\n",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.path).toBe("/workspace/notes.md");
    expect(result.value.before).toBe("# old\nbody\n");
    expect(result.value.after).toBe("# new\nbody\n");
    expect(result.value.toolCallId).toBe("tc-7");
  });

  it("handles apply_patch with caller-supplied afterContent", () => {
    const result = buildEditProposalDescriptor({
      mode: "apply_patch",
      interruptPayload: {
        toolName: "apply_patch",
        toolCallId: "tc-8",
        rawArgs: {
          files: [{ path: "/workspace/code.ts", action: "modify" }],
          bytes: 256,
        },
      },
      previewBytes: "before",
      afterContent: "after",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.mode).toBe("apply_patch");
    expect(result.value.before).toBe("before");
    expect(result.value.after).toBe("after");
  });

  it("handles real multi-file apply_patch payloads when caller selects a path", () => {
    const result = buildEditProposalDescriptor({
      mode: "apply_patch",
      interruptPayload: {
        toolName: "apply_patch",
        toolCallId: "tc-8b",
        rawArgs: {
          files: [
            { path: "/workspace/a.ts", action: "modify" },
            { path: "/workspace/b.ts", action: "create" },
          ],
        },
      },
      path: "/workspace/b.ts",
      previewBytes: "",
      afterContent: "new file",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.path).toBe("/workspace/b.ts");
    expect(result.value.after).toBe("new file");
  });

  it("rejects multi-file apply_patch payloads without a selected path", () => {
    const result = buildEditProposalDescriptor({
      mode: "apply_patch",
      interruptPayload: {
        toolName: "apply_patch",
        toolCallId: "tc-8c",
        rawArgs: {
          files: [
            { path: "/workspace/a.ts", action: "modify" },
            { path: "/workspace/b.ts", action: "create" },
          ],
        },
      },
      previewBytes: "before",
      afterContent: "after",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("invalid_payload");
  });

  it("handles delete mode by setting after to empty string", () => {
    const result = buildEditProposalDescriptor({
      mode: "delete",
      interruptPayload: {
        toolName: "delete",
        toolCallId: "tc-9",
        rawArgs: { path: "/workspace/old.md" },
      },
      previewBytes: "soon to be gone",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.before).toBe("soon to be gone");
    expect(result.value.after).toBe("");
  });

  it("handles write mode by reading rawArgs.content", () => {
    const result = buildEditProposalDescriptor({
      mode: "write",
      interruptPayload: {
        toolName: "write_file",
        toolCallId: "tc-10",
        rawArgs: {
          path: "/workspace/new.md",
          content: "fresh body",
        },
      },
      previewBytes: "",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.before).toBe("");
    expect(result.value.after).toBe("fresh body");
  });

  it("returns missing_after when neither afterContent nor rawArgs.content is present", () => {
    const result = buildEditProposalDescriptor({
      mode: "edit",
      interruptPayload: {
        toolName: "edit_file",
        toolCallId: "tc-11",
        rawArgs: { path: "/workspace/x.md", bytes: 32 },
      },
      previewBytes: "before",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("missing_after");
  });

  it("rejects malformed payloads", () => {
    const result = buildEditProposalDescriptor({
      mode: "edit",
      interruptPayload: { rawArgs: {} },
      previewBytes: "x",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("invalid_payload");
  });

  it("rejects oversize previewBytes", () => {
    const huge = "a".repeat(MAX_EDIT_PROPOSAL_BYTES + 1);
    const result = buildEditProposalDescriptor({
      mode: "edit",
      interruptPayload: baseInterrupt,
      previewBytes: huge,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("preview_too_large");
  });

  it("rejects a truncated rawArgs.content marker as after", () => {
    const result = buildEditProposalDescriptor({
      mode: "write",
      interruptPayload: {
        toolName: "write_file",
        toolCallId: "tc-trunc",
        rawArgs: {
          path: "/workspace/big.md",
          content: "<truncated:204800>",
        },
      },
      previewBytes: "before",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("truncated_after");
  });

  it("accepts a truncated marker when afterContent is supplied", () => {
    // Caller-supplied afterContent is trusted by construction; the
    // truncated check only applies to rawArgs.content fallthrough.
    const result = buildEditProposalDescriptor({
      mode: "write",
      interruptPayload: {
        toolName: "write_file",
        toolCallId: "tc-trunc-2",
        rawArgs: {
          path: "/workspace/big.md",
          content: "<truncated:204800>",
        },
      },
      previewBytes: "before",
      afterContent: "real new content",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.after).toBe("real new content");
  });

  it("ignores extra harness-supplied fields on rawArgs (passthrough)", () => {
    const result = buildEditProposalDescriptor({
      mode: "edit",
      interruptPayload: {
        toolName: "edit_file",
        toolCallId: "tc-extra",
        rawArgs: {
          path: "/workspace/notes.md",
          content: "new",
          // Extra fields the harness redactor may legitimately attach.
          sha: "abc123",
          expectedSha256: "def456",
          encoding: "utf-8",
        },
      },
      previewBytes: "old",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.after).toBe("new");
  });

  it("includes the offending field path in invalid_payload errors", () => {
    const result = buildEditProposalDescriptor({
      mode: "edit",
      interruptPayload: {
        rawArgs: {},
      },
      previewBytes: "x",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("invalid_payload");
    if (result.error.kind !== "invalid_payload") return;
    expect(result.error.message).toMatch(/rawArgs\.path/);
  });

  it("rejects oversize afterContent", () => {
    const huge = "a".repeat(MAX_EDIT_PROPOSAL_BYTES + 1);
    const result = buildEditProposalDescriptor({
      mode: "apply_patch",
      interruptPayload: {
        toolName: "apply_patch",
        toolCallId: "tc-x",
        rawArgs: { path: "/workspace/x.md", bytes: 100 },
      },
      previewBytes: "x",
      afterContent: huge,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("after_too_large");
  });
});
