import { describe, expect, it } from "vitest";
import { TodosUpdatedPayloadSchema } from "../events/event-types.js";
import { TodoSchema, type Todo } from "./todo.js";
import {
  applyWriteTodos,
  assertSingleWriteTodosPerTurn,
  createEmptyTodosState,
  TodosStateSchema,
} from "./todos-state.js";
import { projectTodosUpdated } from "./todos-events.js";

describe("TodoSchema", () => {
  it("accepts a well-formed todo", () => {
    const parsed = TodoSchema.safeParse({
      id: "t1",
      text: "do the thing",
      status: "pending",
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects blank text", () => {
    const parsed = TodoSchema.safeParse({
      id: "t1",
      text: "",
      status: "pending",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects text longer than 2000 chars", () => {
    const parsed = TodoSchema.safeParse({
      id: "t1",
      text: "x".repeat(2001),
      status: "pending",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects status 'blocked' without blockedReason", () => {
    const parsed = TodoSchema.safeParse({
      id: "t1",
      text: "do it",
      status: "blocked",
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts status 'blocked' with blockedReason", () => {
    const parsed = TodoSchema.safeParse({
      id: "t1",
      text: "do it",
      status: "blocked",
      blockedReason: "waiting on review",
    });
    expect(parsed.success).toBe(true);
  });
});

describe("TodosStateSchema", () => {
  it("rejects duplicate ids", () => {
    const parsed = TodosStateSchema.safeParse({
      todos: [
        { id: "t1", text: "a", status: "pending" },
        { id: "t1", text: "b", status: "pending" },
      ],
      revision: 1,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects more than 100 todos", () => {
    const tooMany = Array.from({ length: 101 }, (_, i) => ({
      id: `t${i}`,
      text: "x",
      status: "pending" as const,
    }));
    const parsed = TodosStateSchema.safeParse({ todos: tooMany, revision: 1 });
    expect(parsed.success).toBe(false);
  });

  it("accepts an empty list at revision 0", () => {
    const parsed = TodosStateSchema.safeParse({ todos: [], revision: 0 });
    expect(parsed.success).toBe(true);
  });
});

describe("applyWriteTodos", () => {
  it("replaces the todos list and bumps revision", () => {
    const prev = createEmptyTodosState();
    const next: Todo[] = [
      { id: "t1", text: "first", status: "pending" },
    ];
    const result = applyWriteTodos(prev, next);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.todos).toEqual(next);
      expect(result.value.revision).toBe(1);
    }
  });

  it("does not mutate prev", () => {
    const prev: ReturnType<typeof createEmptyTodosState> = {
      todos: [{ id: "t0", text: "old", status: "pending" }],
      revision: 5,
    };
    const prevSnapshot = JSON.stringify(prev);
    const result = applyWriteTodos(prev, [
      { id: "t1", text: "new", status: "pending" },
    ]);
    expect(result.isOk()).toBe(true);
    expect(JSON.stringify(prev)).toBe(prevSnapshot);
  });

  it("returns validation_error on bad next list", () => {
    const prev = createEmptyTodosState();
    // Two todos with same id.
    const bad: Todo[] = [
      { id: "dup", text: "a", status: "pending" },
      { id: "dup", text: "b", status: "pending" },
    ];
    const result = applyWriteTodos(prev, bad);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });
});

describe("assertSingleWriteTodosPerTurn", () => {
  it("ok at writeCount=0", () => {
    const result = assertSingleWriteTodosPerTurn({ writeCount: 0 });
    expect(result.isOk()).toBe(true);
  });

  it("tool_error at writeCount=1 with code multiple_write_todos_in_turn", () => {
    const result = assertSingleWriteTodosPerTurn({ writeCount: 1 });
    expect(result.isErr()).toBe(true);
    if (result.isErr() && result.error.kind === "tool_error") {
      expect(result.error.code).toBe("multiple_write_todos_in_turn");
      expect(result.error.toolName).toBe("write_todos");
    } else {
      expect.fail("expected tool_error");
    }
  });
});

describe("projectTodosUpdated", () => {
  it("payload roundtrips through TodosUpdatedPayloadSchema", () => {
    const state = {
      todos: [
        { id: "t1", text: "alpha", status: "pending" as const },
        {
          id: "t2",
          text: "beta",
          status: "blocked" as const,
          blockedReason: "waiting",
        },
      ],
      revision: 1,
    };
    const payload = projectTodosUpdated(state);
    const parsed = TodosUpdatedPayloadSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.todos).toHaveLength(2);
      expect(parsed.data.todos[1]?.blockedReason).toBe("waiting");
    }
  });

  it("omits blockedReason when undefined", () => {
    const state = {
      todos: [{ id: "t1", text: "alpha", status: "pending" as const }],
      revision: 1,
    };
    const payload = projectTodosUpdated(state);
    expect("blockedReason" in payload.todos[0]!).toBe(false);
  });
});
