// Phase 13 (Chunk 6 / DP-13-g): edit-proposal descriptor.
//
// When a Phase 06 mutation tool returns
// `Err({code:"interrupt_required", interrupt: payload})`, the harness
// has already applied `redactToolArgsForDisplay` to the payload — we
// can safely route the redacted args + caller-supplied `previewBytes`
// (current file contents) into a `<DiffPreview>`.
//
// `buildEditProposalDescriptor` is pure: it does not fetch, it does not
// invoke an approval engine, it does not mutate anything. The agent-host
// owns the byte read; this helper composes the diff descriptor for UI
// display.
//
// Modes:
//   - `write`       → caller supplies the new full file content; the
//                     existing content (`previewBytes`) is the "before".
//   - `edit`        → in-place edit; same shape as `write`.
//   - `apply_patch` → the patch tool already produced the resulting
//                     content; the helper just packages it.
//   - `delete`      → "after" is empty; before = previewBytes.

import { z } from "zod";
import { err, ok, type Result } from "../memory/write/result.js";

export const EDIT_PROPOSAL_MODES = [
  "write",
  "edit",
  "apply_patch",
  "delete",
] as const;
export const EditProposalModeSchema = z.enum(EDIT_PROPOSAL_MODES);
export type EditProposalMode = z.infer<typeof EditProposalModeSchema>;

export const MAX_EDIT_PROPOSAL_BYTES = 1 * 1024 * 1024;

const PathSchema = z.string().min(1).max(2048);
const LanguageSchema = z.string().min(1).max(64).optional();
const ToolCallIdSchema = z.string().min(1).max(128).optional();

export const EditProposalDescriptorSchema = z
  .object({
    path: PathSchema,
    mode: EditProposalModeSchema,
    before: z.string(),
    after: z.string(),
    language: LanguageSchema,
    toolCallId: ToolCallIdSchema,
  })
  .strict();

export type EditProposalDescriptor = z.infer<
  typeof EditProposalDescriptorSchema
>;

// Subset of the Phase 06 interrupt payload shape we depend on. The
// harness already redacts secrets — we re-validate here so a future
// shape change is caught at the boundary.
//
// `rawArgs` uses `.passthrough()` (not `.strict()`) because the harness
// redactor adds tool-specific fields like `sha`, `expectedSha256`,
// `encoding`, and per-mode metadata that we don't enumerate here. We
// only require `path`; everything else is optional and any extra keys
// are ignored.
const InterruptPayloadShapeSchema = z
  .object({
    toolName: z.string().min(1).optional(),
    toolCallId: ToolCallIdSchema,
    rawArgs: z
      .object({
        path: PathSchema.optional(),
        files: z
          .array(
            z
              .object({
                path: PathSchema,
                action: z.string().min(1).max(64).optional(),
                fromPath: PathSchema.optional(),
              })
              .passthrough(),
          )
          .optional(),
        // For write/edit/apply_patch the harness redactor replaces big
        // bodies with `{bytes: number}` summary or echoes the new
        // content under `content`. We accept either shape.
        content: z.string().optional(),
        bytes: z.number().int().nonnegative().optional(),
      })
      .passthrough(),
  })
  .strict();

// The harness `redactToolArgsForDisplay` replaces strings longer than
// `DEFAULT_MAX_STRING_LEN` (200 chars) with the literal `<truncated:N>`
// marker. A truncated body is NEVER a valid `after` for the diff: the
// user would approve a diff that does not reflect the actual proposed
// change. The marker pattern is specific enough that false positives on
// real file content are negligible.
const TRUNCATED_MARKER_PATTERN = /^<truncated:\d+>$/;

export type EditProposalError =
  | { readonly kind: "invalid_payload"; readonly message: string }
  | { readonly kind: "preview_too_large"; readonly bytes: number }
  | { readonly kind: "after_too_large"; readonly bytes: number }
  | { readonly kind: "missing_after"; readonly message: string }
  | {
      readonly kind: "truncated_after";
      readonly message: string;
    };

export interface BuildEditProposalInput {
  readonly mode: EditProposalMode;
  /** Phase 06 redacted interrupt payload. Shape validated at the boundary. */
  readonly interruptPayload: unknown;
  /**
   * Current file contents. The caller is the agent-host (or apps/web
   * fallback); this helper does not fetch.
   */
  readonly previewBytes: string;
  /**
   * For `apply_patch` mode the caller supplies the resulting content
   * (the patch tool already computed it). For `write` / `edit` the
   * helper falls back to `interruptPayload.rawArgs.content` if present.
   */
  readonly afterContent?: string;
  /**
   * Required when a multi-file `apply_patch` approval is rendered one
   * file at a time. If omitted, the helper uses `rawArgs.path` or the
   * single entry in `rawArgs.files`.
   */
  readonly path?: string;
  readonly language?: string;
}

export function buildEditProposalDescriptor(
  input: BuildEditProposalInput,
): Result<EditProposalDescriptor, EditProposalError> {
  const parsed = InterruptPayloadShapeSchema.safeParse(input.interruptPayload);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const fieldPath = first ? first.path.map(String).join(".") : "";
    return err({
      kind: "invalid_payload",
      message: first
        ? `invalid edit-proposal interrupt payload${
            fieldPath ? ` at ${fieldPath}` : ""
          }: ${first.message}`
        : "invalid edit-proposal interrupt payload",
    });
  }

  if (input.previewBytes.length > MAX_EDIT_PROPOSAL_BYTES) {
    return err({
      kind: "preview_too_large",
      bytes: input.previewBytes.length,
    });
  }

  const before = input.previewBytes;
  const path = resolveProposalPath(parsed.data.rawArgs, input.path);
  if (!path.ok) {
    return path;
  }

  let after: string;
  let afterSource: "delete" | "afterContent" | "rawArgs.content";
  if (input.mode === "delete") {
    after = "";
    afterSource = "delete";
  } else if (input.afterContent !== undefined) {
    after = input.afterContent;
    afterSource = "afterContent";
  } else if (typeof parsed.data.rawArgs.content === "string") {
    after = parsed.data.rawArgs.content;
    afterSource = "rawArgs.content";
  } else {
    return err({
      kind: "missing_after",
      message: `mode=${input.mode} requires afterContent or rawArgs.content`,
    });
  }

  // The harness redactor truncates large strings to `<truncated:N>`. A
  // truncated body falling through as `after` would render a diff that
  // does not reflect the real proposed change — and the user would
  // unwittingly approve it. Reject only when the marker came from the
  // redacted payload; caller-supplied `afterContent` is trusted by
  // construction.
  if (
    afterSource === "rawArgs.content" &&
    TRUNCATED_MARKER_PATTERN.test(after)
  ) {
    return err({
      kind: "truncated_after",
      message:
        "rawArgs.content was truncated by the redactor; caller must supply afterContent for an accurate diff",
    });
  }

  if (after.length > MAX_EDIT_PROPOSAL_BYTES) {
    return err({ kind: "after_too_large", bytes: after.length });
  }

  const descriptor: EditProposalDescriptor = {
    path: path.value,
    mode: input.mode,
    before,
    after,
    language: input.language,
    toolCallId: parsed.data.toolCallId,
  };
  return ok(descriptor);
}

function resolveProposalPath(
  rawArgs: z.infer<typeof InterruptPayloadShapeSchema>["rawArgs"],
  requestedPath: string | undefined,
): Result<string, EditProposalError> {
  if (requestedPath !== undefined) {
    const parsed = PathSchema.safeParse(requestedPath);
    if (parsed.success) {
      return ok(parsed.data);
    }
    return err({
      kind: "invalid_payload",
      message: `invalid edit-proposal requested path: ${parsed.error.issues[0]?.message ?? "invalid path"}`,
    });
  }
  if (rawArgs.path !== undefined) {
    return ok(rawArgs.path);
  }
  if (rawArgs.files?.length === 1) {
    return ok(rawArgs.files[0]?.path ?? "");
  }
  if (rawArgs.files && rawArgs.files.length > 1) {
    return err({
      kind: "invalid_payload",
      message:
        "multi-file apply_patch payload requires BuildEditProposalInput.path",
    });
  }
  return err({
    kind: "invalid_payload",
    message: "invalid edit-proposal interrupt payload at rawArgs.path",
  });
}
