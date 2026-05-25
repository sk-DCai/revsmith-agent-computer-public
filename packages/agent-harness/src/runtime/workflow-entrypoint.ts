// Plain factory; consumers attach `"use workflow"` in their workflow file (Phase 08).
import { type Result, err } from "neverthrow";
import type { z } from "zod";
import { type CancellationToken, createCancellationToken } from "./cancellation.js";
import { type HarnessError, toHarnessError } from "./errors.js";
import { type AgentRunId } from "./run-config.js";

export type EmitEventFn = (eventType: string, payload: unknown) => void;

export interface WorkflowEntrypointContext {
  readonly agentRunId: AgentRunId;
  readonly cancellation: CancellationToken;
  readonly emitEvent: EmitEventFn;
}

export interface CreateWorkflowEntrypointOptions<TInput, TOutput> {
  readonly name: string;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly runFn: (
    input: TInput,
    ctx: WorkflowEntrypointContext,
  ) => Promise<Result<TOutput, HarnessError>>;
  readonly agentRunId: AgentRunId;
  readonly emitEvent?: EmitEventFn;
  readonly cancellation?: CancellationToken;
}

export interface WorkflowEntrypoint<TInput, TOutput> {
  readonly name: string;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  invoke(input: unknown): Promise<Result<TOutput, HarnessError>>;
}

function normalizePath(path: ReadonlyArray<PropertyKey>): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

function validationErrorFrom(issues: ReadonlyArray<z.core.$ZodIssue>): HarnessError {
  const first = issues[0];
  return {
    kind: "validation_error",
    path: first ? normalizePath(first.path) : [],
    message: first ? first.message : "validation failed",
  };
}

export function createWorkflowEntrypoint<TInput, TOutput>(
  opts: CreateWorkflowEntrypointOptions<TInput, TOutput>,
): WorkflowEntrypoint<TInput, TOutput> {
  const noopEmit: EmitEventFn = () => undefined;
  const emit = opts.emitEvent ?? noopEmit;
  const cancellation = opts.cancellation ?? createCancellationToken();

  return {
    name: opts.name,
    inputSchema: opts.inputSchema,
    outputSchema: opts.outputSchema,
    async invoke(input: unknown): Promise<Result<TOutput, HarnessError>> {
      const inputParsed = opts.inputSchema.safeParse(input);
      if (!inputParsed.success) {
        return err(validationErrorFrom(inputParsed.error.issues));
      }

      const ctx: WorkflowEntrypointContext = {
        agentRunId: opts.agentRunId,
        cancellation,
        emitEvent: emit,
      };

      let result: Result<TOutput, HarnessError>;
      try {
        result = await opts.runFn(inputParsed.data, ctx);
      } catch (cause: unknown) {
        return err(toHarnessError(cause));
      }

      if (result.isErr()) {
        return result;
      }

      const outputParsed = opts.outputSchema.safeParse(result.value);
      if (!outputParsed.success) {
        return err(validationErrorFrom(outputParsed.error.issues));
      }
      return result;
    },
  };
}
