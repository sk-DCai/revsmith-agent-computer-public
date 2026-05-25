// Plain factory; consumers attach `"use workflow"` in their workflow file (Phase 08).
import { type Result, err, ok } from "neverthrow";
import type { z } from "zod";
import { appendRunEvent } from "../events/append-run-event.js";
import type { AgentRunEventSource } from "../events/event-envelope.js";
import type { SeqAllocator } from "../events/event-seq.js";
import type { AgentRunEventData } from "../events/event-types.js";
import type { LocalEventLedger } from "../events/local-event-ledger.js";
import { CancelReasonSchema, type CancellationToken, createCancellationToken } from "./cancellation.js";
import { type HarnessError, toHarnessError } from "./errors.js";
import { type AgentRunConfig, type AgentRunId } from "./run-config.js";

export interface WorkflowEntrypointContext {
  readonly agentRunId: AgentRunId;
  readonly cancellation: CancellationToken;
}

export interface CreateWorkflowEntrypointOptions<TInput, TOutput> {
  readonly name: string;
  readonly runConfig: AgentRunConfig;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly runFn: (
    input: TInput,
    ctx: WorkflowEntrypointContext,
  ) => Promise<Result<TOutput, HarnessError>>;
  readonly ledger: LocalEventLedger;
  readonly allocator: SeqAllocator;
  readonly source: AgentRunEventSource;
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
  const cancellation = opts.cancellation ?? createCancellationToken();

  const appendLifecycle = async (
    data: Extract<
      AgentRunEventData,
      | { type: "run.started" }
      | { type: "run.completed" }
      | { type: "run.failed" }
      | { type: "run.cancelled" }
    >,
  ): Promise<Result<void, HarnessError>> => {
    const appended = await appendRunEvent({
      ledger: opts.ledger,
      allocator: opts.allocator,
      source: opts.source,
      partial: {
        agentRunId: opts.runConfig.agentRunId,
        data,
      },
    });
    if (appended.isErr()) return err(appended.error);
    return ok(undefined);
  };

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
        agentRunId: opts.runConfig.agentRunId,
        cancellation,
      };

      const startedAt = performance.now();
      const started = await appendLifecycle({
        type: "run.started",
        payload: { config: opts.runConfig },
      });
      if (started.isErr()) return err(started.error);

      let result: Result<TOutput, HarnessError>;
      try {
        result = await opts.runFn(inputParsed.data, ctx);
      } catch (cause: unknown) {
        const error = toHarnessError(cause);
        await appendLifecycle({ type: "run.failed", payload: { error } });
        return err(error);
      }

      if (result.isErr()) {
        const error = result.error;
        if (error.kind === "cancelled") {
          const reason = CancelReasonSchema.parse(error.reason);
          await appendLifecycle({
            type: "run.cancelled",
            payload: { reason },
          });
        } else {
          await appendLifecycle({ type: "run.failed", payload: { error } });
        }
        return result;
      }

      const outputParsed = opts.outputSchema.safeParse(result.value);
      if (!outputParsed.success) {
        const error = validationErrorFrom(outputParsed.error.issues);
        await appendLifecycle({ type: "run.failed", payload: { error } });
        return err(error);
      }
      const completed = await appendLifecycle({
        type: "run.completed",
        payload: {
          durationMs: performance.now() - startedAt,
          finalMessageCount: 0,
        },
      });
      if (completed.isErr()) return err(completed.error);
      return result;
    },
  };
}
