// `task.lifecycle` — task state updates sourced from OpenClaw via the bridge.
//
// Ported shape from:
//   old repo: `src/app/api/webhooks/openclaw/route.ts`
//             (taskCreatedSchema / taskCompletedSchema / taskFailedSchema,
//              discriminated on `event`)
//   old repo: `src/lib/engine/task-engine.ts`
//             (audit actions 'task.created' / 'task.started' / 'task.failed'
//              / 'task.completed')
//   new repo: `apps/web/convex/tasks.ts` (`internalUpdate`, `internalSetSessionKey`)
//
// The old webhook carried three events (created / completed / failed). The new
// bridge additionally surfaces `started` and `cancelled` so the UI can reflect
// in-flight state without polling.
//
// Schema shape: one top-level event (`type: "task.lifecycle"`) with an inner
// `phase` discriminator. Consumers narrow with `switch (event.phase)`.

import { z } from "zod";

// Matches `taskPriorityValidator` in convex/tasks.ts and the old webhook.
export const taskPrioritySchema = z.union([
  z.literal("low"),
  z.literal("normal"),
  z.literal("high"),
  z.literal("urgent"),
]);

// `task.created` — bridge saw the agent invoke the revsmith-tasks plugin.
// Shape mirrors old webhook's `task.created` branch. The bridge already knows
// the orgId (from the sandbox it owns); the old route derived orgId by
// joining employeeId → Employee. Convex re-validates.
const taskCreatedPhaseSchema = z.object({
  phase: z.literal("created"),
  title: z.string().min(1).max(200),
  description: z.string().optional(),
  priority: taskPrioritySchema.optional(),
  // OpenClaw session key — links the task to an active chat/conversation.
  sessionKey: z.string().min(1),
  employeeId: z.string().min(1),
  orgId: z.string().min(1),
  // Optional OpenClaw-side identifiers the plugin may surface immediately.
  openclawFlowId: z.string().optional(),
  openclawTaskId: z.string().optional(),
});

// `task.started` — agent has moved the task into in_progress. Not present in
// the old webhook; added because Convex `internalUpdate` supports it and the
// UI benefits from the lifecycle hint.
const taskStartedPhaseSchema = z.object({
  phase: z.literal("started"),
  // Convex task id. Bridge resolves this from the sessionKey on its side
  // before emitting (keeps Convex lookups O(1)).
  taskId: z.string().min(1),
  openclawFlowId: z.string().optional(),
  openclawTaskId: z.string().optional(),
  startedAt: z.string().datetime().optional(),
});

// `task.completed` — successful terminal. Mirrors old webhook branch.
const taskCompletedPhaseSchema = z.object({
  phase: z.literal("completed"),
  taskId: z.string().min(1),
  // Plain-text summary the agent emitted. Stored on the task row's `result`.
  summary: z.string().min(1),
  // TODO: the old repo also accepted `output` + `artifacts` via
  // `tasks.updateResult`. Decide whether the bridge should forward those here
  // or keep them on a separate `file.uploaded` stream. Leaving as optional
  // pass-through for now.
  output: z.unknown().optional(),
  artifacts: z.array(z.unknown()).optional(),
  completedAt: z.string().datetime().optional(),
});

// `task.failed` — terminal failure. Mirrors old webhook branch.
const taskFailedPhaseSchema = z.object({
  phase: z.literal("failed"),
  taskId: z.string().min(1),
  reason: z.string().optional(),
  // TODO: old repo allowed structured error details under metadata; confirm
  // shape once bridge error plumbing lands.
  errorDetails: z.record(z.string(), z.unknown()).optional(),
  failedAt: z.string().datetime().optional(),
});

// `task.cancelled` — not in the old webhook; added because the convex-side
// `taskStatusValidator` accepts it and cancellation may originate at the
// agent (plugin aborted, sandbox terminated mid-run).
const taskCancelledPhaseSchema = z.object({
  phase: z.literal("cancelled"),
  taskId: z.string().min(1),
  reason: z.string().optional(),
  cancelledAt: z.string().datetime().optional(),
});

export const taskLifecyclePhaseSchema = z.discriminatedUnion("phase", [
  taskCreatedPhaseSchema,
  taskStartedPhaseSchema,
  taskCompletedPhaseSchema,
  taskFailedPhaseSchema,
  taskCancelledPhaseSchema,
]);

// Top-level event object. Carries the outer `type` literal plus the nested
// phase payload under `payload`, so the outer bridge event union can keep a
// flat `type` discriminator while phase narrowing stays intact.
export const taskLifecycleSchema = z.object({
  type: z.literal("task.lifecycle"),
  payload: taskLifecyclePhaseSchema,
});

export type TaskLifecycleEvent = z.infer<typeof taskLifecycleSchema>;
export type TaskLifecyclePhase = z.infer<typeof taskLifecyclePhaseSchema>;
export type TaskPriorityValue = z.infer<typeof taskPrioritySchema>;
