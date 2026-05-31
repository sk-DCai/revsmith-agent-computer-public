// Phase W2a — Convex-backed WorkflowHookPort.
//
// W2a replaces the Vercel Workflow-SDK `defineHook`/`resumeHook` durable
// suspend with Convex Workflow events + Convex run-record state. This file is
// the Convex-backed implementation of the LOCKED `WorkflowHookPort` interface
// (see ./workflow-hook-port.ts). The loop calls the port; this impl records
// the run-record state transition and (on resume) triggers the Convex event
// that wakes the suspended workflow's `step.awaitEvent`.
//
// Dependency direction (PLAN.md Phase W0 / DP-11-a): agent-core MUST NOT import
// `@revsmith/convex` — convex already depends on agent-core, and importing back
// would create a cycle. So, exactly like `convex-projection-writer.ts`, this
// factory takes the Convex mutation refs + a `runMutation` callback as OPAQUE
// injected values. The caller (in packages/convex or the harness) wires the
// real Convex client / `ctx.runMutation`. agent-core stays runtime-neutral.
//
// Mechanism mapping (PLAN.md Phase W2a):
//   suspend → record the suspension: flip the run-record to `suspended`
//             (markSuspended) + persist the hook token so the resume side can
//             correlate. The actual durable block is the workflow handler's
//             `step.awaitEvent(...)`; this port only records the state.
//   resume  → record the decision + emit the workflow event (sendEvent), which
//             wakes `step.awaitEvent`. Both are injected mutations so this file
//             stays free of any Convex import.

import type { Result } from "../shared/result";
import { err, ok } from "../shared/result";
import type {
  WorkflowHookCreateRequest,
  WorkflowHookCreateResult,
  WorkflowHookPort,
  WorkflowHookResumeRequest,
  WorkflowHookResumeResult,
} from "./workflow-hook-port";
import {
  WorkflowHookCreateRequestSchema,
  WorkflowHookResumeRequestSchema,
} from "./workflow-hook-port";

/**
 * Opaque handle to a Convex mutation reference. agent-core never constructs or
 * inspects these — it only forwards them to the injected `runMutation`. The
 * concrete type lives in `@revsmith/convex` (`FunctionReference`), but
 * agent-core stays runtime-neutral by treating it as `unknown`. (Same contract
 * as `ConvexMutationRef` in `convex-projection-writer.ts`.)
 */
export type ConvexMutationRef = unknown;

/**
 * The Convex `runMutation` surface, narrowed to what the hook port needs.
 * Matches both `ConvexClient.mutation` and an action/mutation `ctx.runMutation`.
 */
export type ConvexRunMutation = (
  ref: ConvexMutationRef,
  args: Record<string, unknown>,
) => Promise<unknown>;

/**
 * The mutation refs the hook port needs injected. `recordSuspension` flips the
 * run to `suspended` + persists the token; `recordResume` records the decision
 * and emits the workflow event that wakes `step.awaitEvent`.
 */
export interface ConvexWorkflowHookMutationRefs {
  readonly recordSuspension: ConvexMutationRef;
  readonly recordResume: ConvexMutationRef;
}

/**
 * Inputs required to build a Convex-backed WorkflowHookPort.
 */
export interface ConvexWorkflowHookPortDeps {
  readonly runMutation: ConvexRunMutation;
  readonly refs: ConvexWorkflowHookMutationRefs;
}

/**
 * Build a Convex-backed `WorkflowHookPort` from injected deps.
 *
 * `create` records the suspension (run → `suspended`, token persisted) and
 * returns the hook token the loop hands back to its caller. `resume` records
 * the decision and triggers the Convex event via the injected `recordResume`
 * mutation (which, in packages/convex, calls `workflow.sendEvent(...)`).
 *
 * Both paths funnel through the injected `runMutation`, so this module never
 * imports `@revsmith/convex` — keeping the W0 dependency direction intact.
 */
export function createConvexWorkflowHookPort(
  deps: ConvexWorkflowHookPortDeps,
): WorkflowHookPort {
  return {
    async create(
      request: WorkflowHookCreateRequest,
    ): Promise<WorkflowHookCreateResult> {
      // Validate at the seam boundary (untrusted caller input).
      const parsed = WorkflowHookCreateRequestSchema.parse(request);
      // The hook token is the durable correlation key between the suspended
      // workflow and the eventual resume. We use the interruptId as the token
      // shape here; the concrete persistence is the injected mutation's job.
      // `hookToken` is the branded `HookToken` (see workflow-hook-port.ts) —
      // cast the validated string into the brand, same as the in-memory port.
      const hookToken =
        parsed.interruptId as WorkflowHookCreateResult["hookToken"];
      await deps.runMutation(deps.refs.recordSuspension, {
        orgId: parsed.orgId,
        kind: parsed.kind,
        interruptId: parsed.interruptId,
        hookToken,
        payload: parsed.payload,
      });
      return { hookToken, interruptId: parsed.interruptId };
    },

    async resume(
      request: WorkflowHookResumeRequest,
    ): Promise<WorkflowHookResumeResult> {
      // Validate at the seam boundary (untrusted caller input).
      const parsed = WorkflowHookResumeRequestSchema.parse(request);
      await deps.runMutation(deps.refs.recordResume, {
        hookToken: parsed.hookToken,
        idempotencyKey: parsed.idempotencyKey,
        actor: parsed.actor,
        payload: parsed.payload,
      });
      return { resumed: true };
    },
  };
}

/**
 * Result-typed variants of the port operations for callers inside the loop that
 * prefer the no-throw `Result` convention (mirrors the projection writer).
 * These wrap the throwing port methods and map any error into `err(...)`.
 */
export interface ConvexWorkflowHookPortResultApi {
  suspend(
    request: WorkflowHookCreateRequest,
  ): Promise<Result<WorkflowHookCreateResult, string>>;
  resume(
    request: WorkflowHookResumeRequest,
  ): Promise<Result<WorkflowHookResumeResult, string>>;
}

/**
 * Adapt a `WorkflowHookPort` into the `Result`-typed surface. Keeps the loop's
 * error handling exception-free across the runtime-neutral seam.
 */
export function toResultApi(
  port: WorkflowHookPort,
): ConvexWorkflowHookPortResultApi {
  return {
    async suspend(request) {
      try {
        return ok(await port.create(request));
      } catch (error) {
        return err(error instanceof Error ? error.message : String(error));
      }
    },
    async resume(request) {
      try {
        return ok(await port.resume(request));
      } catch (error) {
        return err(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
