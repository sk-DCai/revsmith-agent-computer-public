// Planning Todo schema and types.
//
// Per docs/contracts/agent-harness-contract.md, the harness owns the planning
// todo list shape used by `write_todos` and the `todos.updated` event. The
// list is replace-only: each `write_todos` call submits the full list. This
// matches the behavior the replan §7.9 contract describes and keeps the
// projector at the event-log edge trivially diffable.
//
// `blockedReason` is required when `status === "blocked"` so a UI can render a
// non-empty reason; it is optional and ignored for every other status. The
// constraint is enforced as a refine to keep a single source of truth.

import { z } from "zod";

export const TodoStatusSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
  "cancelled",
  "blocked",
]);

export type TodoStatus = z.infer<typeof TodoStatusSchema>;

export const TodoSchema = z
  .object({
    id: z.string().min(1),
    text: z.string().min(1).max(2000),
    status: TodoStatusSchema,
    blockedReason: z.string().max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.status === "blocked") {
      const reason = value.blockedReason;
      if (reason === undefined || reason.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["blockedReason"],
          message: "blockedReason is required when status is 'blocked'",
        });
      }
    }
  });

export type Todo = z.infer<typeof TodoSchema>;
