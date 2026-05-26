// Phase 08 Chunk 1: runtime identity context builder.
//
// Mirrors the behavior of `apps/web/src/workflows/_lib/runtimeIdentityContext.ts`
// (which stays in place as Phase 16 reference): `userId` defaults to
// `employeeId` when not supplied; optional `conversationId` and `taskId` are
// only included when present and non-empty. Nullish or empty inputs are
// treated as absent so callers can forward unvalidated request fields without
// branching.

import { z } from "zod";

const NonEmptyString = z.string().min(1);

export const RuntimeIdentityContextSchema = z.object({
  orgId: NonEmptyString,
  employeeId: NonEmptyString,
  userId: NonEmptyString,
  conversationId: NonEmptyString.optional(),
  taskId: NonEmptyString.optional(),
});

export type RuntimeIdentityContext = z.infer<typeof RuntimeIdentityContextSchema>;

/**
 * Input shape for {@link buildRuntimeIdentityContext}. `userId`,
 * `conversationId`, and `taskId` accept `null` so callers can pass through
 * unvalidated query/header values without coercing first.
 */
export interface BuildRuntimeIdentityContextInput {
  readonly orgId: string;
  readonly employeeId: string;
  readonly userId?: string | null;
  readonly conversationId?: string | null;
  readonly taskId?: string | null;
}

function presentString(value: string | null | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Builds a validated {@link RuntimeIdentityContext}.
 *
 * - `userId` defaults to `employeeId` when not supplied.
 * - `conversationId` and `taskId` are only included when present and non-empty.
 * - Throws via Zod when `orgId` or `employeeId` are empty (programmer error
 *   boundary).
 */
export function buildRuntimeIdentityContext(
  input: BuildRuntimeIdentityContextInput,
): RuntimeIdentityContext {
  const userId = presentString(input.userId) ?? input.employeeId;
  const conversationId = presentString(input.conversationId);
  const taskId = presentString(input.taskId);

  const draft = {
    orgId: input.orgId,
    employeeId: input.employeeId,
    userId,
    ...(conversationId !== undefined ? { conversationId } : {}),
    ...(taskId !== undefined ? { taskId } : {}),
  };

  return RuntimeIdentityContextSchema.parse(draft);
}
