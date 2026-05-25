// Planning todos state and replace-only reducer.
//
// Per docs/phases/working/PHASE_04_WORKING.md (Chunk 5) and replan §7.9, the
// planning subsystem is replace-only: every `write_todos` call submits the
// full list, and there is at most ONE `write_todos` call per turn. This module
// ships:
//   - `TodosStateSchema` capped at 100 entries with unique ids, with a
//     monotonic non-negative `revision` counter.
//   - `applyWriteTodos(prev, next)` - pure, immutable reducer that returns a
//     new state with the list replaced and `revision` bumped.
//   - `createEmptyTodosState()` - zero-revision empty state.
//   - `assertSingleWriteTodosPerTurn(turnState)` - per-turn guard returning
//     `tool_error` with code `"multiple_write_todos_in_turn"` if a second
//     write is attempted.
//
// All validation failures use Zod paths flattened to (string|number)[].

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";
import { TodoSchema, type Todo } from "./todo.js";

export const TodosStateSchema = z
  .object({
    todos: z.array(TodoSchema).max(100),
    revision: z.number().int().nonnegative(),
  })
  .refine(
    (value) => {
      const ids = new Set<string>();
      for (const t of value.todos) {
        if (ids.has(t.id)) {
          return false;
        }
        ids.add(t.id);
      }
      return true;
    },
    {
      message: "todos.id must be unique within the list",
      path: ["todos"],
    },
  );

export type TodosState = z.infer<typeof TodosStateSchema>;

function normalizePath(
  path: ReadonlyArray<PropertyKey>,
): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

export function createEmptyTodosState(): TodosState {
  return { todos: [], revision: 0 };
}

/**
 * Replace-only reducer. Validates `next` via Zod array of `TodoSchema` and a
 * uniqueness check, then returns a NEW state with the list replaced and the
 * revision bumped. Does not mutate `prev`.
 */
export function applyWriteTodos(
  prev: TodosState,
  next: ReadonlyArray<Todo>,
): Result<TodosState, HarnessError> {
  const candidate = {
    todos: [...next],
    revision: prev.revision + 1,
  };
  const parsed = TodosStateSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? normalizePath(first.path) : [],
      message: first ? first.message : "invalid todos list",
    });
  }
  return ok(parsed.data);
}

/**
 * Per replan §7.9, only one `write_todos` call is allowed per turn. The host
 * runtime maintains a counter and calls this guard before processing a new
 * write. On the second write within a turn, returns a typed `tool_error` so
 * the caller can surface it to the model and to the UI without throwing.
 */
export function assertSingleWriteTodosPerTurn(turnState: {
  readonly writeCount: number;
}): Result<void, HarnessError> {
  if (turnState.writeCount > 0) {
    return err({
      kind: "tool_error",
      toolName: "write_todos",
      code: "multiple_write_todos_in_turn",
      message:
        "write_todos was already called this turn; only one write per turn is allowed",
    });
  }
  return ok(undefined);
}
