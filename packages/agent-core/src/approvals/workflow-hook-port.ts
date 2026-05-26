// Phase 09 — workflow hook port.
//
// Per DP-09-c: agent-core never calls vendor `defineHook()` /
// `createHook()` / `resumeHook()` from `workflow/api`. Those calls
// require the `"use workflow"` directive and live in
// apps/agent-worker / apps/web. This port is the typed surface that
// agent-core consumes.

import { z } from "zod";
import {
  HookKindSchema,
  HookTokenSchema,
  type HookKind,
  type HookToken,
} from "@revsmith/agent-harness";

export const WorkflowHookCreateRequestSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    kind: HookKindSchema,
    interruptId: z.string().min(1).max(128),
    payload: z.unknown(),
  })
  .strict();
export type WorkflowHookCreateRequest = z.infer<
  typeof WorkflowHookCreateRequestSchema
>;

export const WorkflowHookCreateResultSchema = z
  .object({
    hookToken: HookTokenSchema,
    interruptId: z.string().min(1).max(128),
  })
  .strict();
export type WorkflowHookCreateResult = z.infer<
  typeof WorkflowHookCreateResultSchema
>;

export const WorkflowHookResumeRequestSchema = z
  .object({
    hookToken: HookTokenSchema,
    idempotencyKey: z.string().min(1).max(256),
    actor: z.object({
      id: z.string().min(1).max(128),
      role: z.string().min(1).max(64).optional(),
    }),
    payload: z.unknown(),
  })
  .strict();
export type WorkflowHookResumeRequest = z.infer<
  typeof WorkflowHookResumeRequestSchema
>;

export const WorkflowHookResumeResultSchema = z
  .object({
    resumed: z.boolean(),
  })
  .strict();
export type WorkflowHookResumeResult = z.infer<
  typeof WorkflowHookResumeResultSchema
>;

/**
 * WorkflowHookPort — typed wrapper around vendor Workflow hooks.
 *
 * `create` is invoked from inside a `"use workflow"` file and returns
 * the vendor `hookToken`. `resume` is invoked from a server route /
 * action that receives the user's approval/input/etc. decision.
 *
 * Resume adapters must use `idempotencyKey` and `actor` to perform the
 * durable authorization/idempotency write before, or atomically with,
 * the vendor resume call.
 */
export interface WorkflowHookPort {
  create(request: WorkflowHookCreateRequest): Promise<WorkflowHookCreateResult>;
  resume(request: WorkflowHookResumeRequest): Promise<WorkflowHookResumeResult>;
}

// Re-export the harness types here so consumers of agent-core's
// approvals public API don't have to also import @revsmith/agent-harness
// to get HookKind / HookToken. agent-core depends on agent-harness already.
export type { HookKind, HookToken };
export { HookKindSchema, HookTokenSchema };
