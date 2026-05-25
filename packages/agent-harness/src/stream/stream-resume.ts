// StreamResumeCursor + resumeStream helper.
//
// The harness exposes the cursor contract and a thin helper that calls the
// caller-supplied `runHandle.getReadable({ startIndex })`. We declare a
// structural minimum (`RunHandle`) so we do not import the Workflow SDK's
// `Run` class into our public type surface; the runtime layer wires the real
// vendor type at call sites.

import { type Result, err, ok } from "neverthrow";
import type { UIMessageChunk } from "ai";
import { toHarnessError } from "../runtime/errors.js";
import type { HarnessError } from "../runtime/errors.js";
import { AgentRunIdSchema } from "../runtime/run-config.js";
import { z } from "zod";

export const StreamResumeCursorSchema = z.object({
  agentRunId: AgentRunIdSchema,
  startIndex: z.number().int().nonnegative(),
});

export type StreamResumeCursor = z.infer<typeof StreamResumeCursorSchema>;

// Structural minimum that matches the vendor `Run.getReadable` shape from
// `workflow/api` (see node_modules/.pnpm/.../@workflow/core/dist/runtime/run.d.ts:140).
// We accept any `ReadableStream` whose chunks are `UIMessageChunk` so callers
// can wrap their own decoding layers if they need to.
export interface RunHandle {
  getReadable(options: { startIndex: number }): ReadableStream<UIMessageChunk>;
}

export interface ResumeStreamArgs {
  readonly run: RunHandle;
  readonly cursor: StreamResumeCursor;
}

export function resumeStream(
  args: ResumeStreamArgs,
): Result<ReadableStream<UIMessageChunk>, HarnessError> {
  const parsedCursor = StreamResumeCursorSchema.safeParse(args.cursor);
  if (!parsedCursor.success) {
    const first = parsedCursor.error.issues[0];
    return err({
      kind: "validation_error",
      path: first
        ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
        : [],
      message: first ? first.message : "invalid stream resume cursor",
    });
  }
  try {
    const stream = args.run.getReadable({
      startIndex: parsedCursor.data.startIndex,
    });
    return ok(stream);
  } catch (caught: unknown) {
    if (caught instanceof Error) {
      return err(
        toHarnessError({
          kind: "vendor_error",
          vendor: "workflow",
          message: caught.message,
          cause: caught.stack,
        }),
      );
    }
    return err(
      toHarnessError({
        kind: "vendor_error",
        vendor: "workflow",
        message: String(caught),
      }),
    );
  }
}
