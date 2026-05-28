// Runtime-neutral identity context shaping for the shared turn loop.
//
// The canonical RuntimeIdentityContext shape and builder live in
// `employees/identity-context.ts`. This module re-exports them so the
// turn-loop's public surface owns a single import path, and adds the
// `runtimeIdentityFromExperimentalContext` helper that narrows the AI SDK
// opaque `experimental_context` value back into a partial context.
//
// Moved + edited from apps/web/src/workflows/_lib/runtimeIdentityContext.ts.
// The original local copies of `RuntimeIdentityContext` and
// `buildRuntimeIdentityContext` were duplicates of the agent-core canonical
// definitions — removed in this move; the helper below is new behavior.

export {
  buildRuntimeIdentityContext,
  RuntimeIdentityContextSchema,
  type BuildRuntimeIdentityContextInput,
  type RuntimeIdentityContext,
} from "../employees/identity-context.js";

import type { RuntimeIdentityContext } from "../employees/identity-context.js";

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Narrow the opaque `experimental_context` value the AI SDK threads through
 * tool execution into a partial {@link RuntimeIdentityContext}. Empty or
 * missing fields drop out so tool runtimes can spread the result into their
 * own typed context without optional-chaining every field.
 */
export function runtimeIdentityFromExperimentalContext(
  value: unknown,
): Partial<RuntimeIdentityContext> {
  if (value === null || typeof value !== "object") {
    return {};
  }
  const record = value as Record<string, unknown>;
  const orgId = optionalString(record.orgId);
  const employeeId = optionalString(record.employeeId);
  const userId = optionalString(record.userId);
  const conversationId = optionalString(record.conversationId);
  const taskId = optionalString(record.taskId);
  return {
    ...(orgId !== undefined ? { orgId } : {}),
    ...(employeeId !== undefined ? { employeeId } : {}),
    ...(userId !== undefined ? { userId } : {}),
    ...(conversationId !== undefined ? { conversationId } : {}),
    ...(taskId !== undefined ? { taskId } : {}),
  };
}
