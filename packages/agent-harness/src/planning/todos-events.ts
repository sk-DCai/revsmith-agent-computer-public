// Planning -> event-log projector.
//
// Per docs/contracts/event-log-contract.md, `todos.updated` carries the full
// post-write todos list. This module re-exports the canonical event-log
// payload schema under a distinct planning name to avoid a duplicate symbol
// in `src/index.ts` (mirroring the `HookInterruptCreatedPayloadSchema`
// renaming convention from Chunk 4), and exposes a pure projector that turns
// a `TodosState` into a payload ready for `appendRunEvent({ type:
// "todos.updated", payload: ... })`.

import { z } from "zod";
import { TodosUpdatedPayloadSchema } from "../events/event-types.js";
import type { TodosState } from "./todos-state.js";

// Convenience pass-through under a planning-namespaced name; the canonical
// schema lives in `events/event-types.ts` and is also re-exported by `index.ts`
// under its original name. This alias keeps the planning import surface
// self-contained without colliding on re-export.
export const PlanningTodosUpdatedPayloadSchema = TodosUpdatedPayloadSchema;

export type PlanningTodosUpdatedPayload = z.infer<
  typeof PlanningTodosUpdatedPayloadSchema
>;

/**
 * Pure projector: maps a TodosState into the event-log payload for
 * `todos.updated`. The payload's `todos` field maps 1:1 from state.todos.
 * No side effects.
 */
export function projectTodosUpdated(
  state: TodosState,
): PlanningTodosUpdatedPayload {
  return {
    todos: state.todos.map((t) => ({
      id: t.id,
      text: t.text,
      status: t.status,
      ...(t.blockedReason === undefined ? {} : { blockedReason: t.blockedReason }),
    })),
  };
}
