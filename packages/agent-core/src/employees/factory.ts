// Phase 08 Chunk 1: employee runtime factory.
//
// `createEmployeeRuntime` validates an `EmployeeRuntimeConfig` at the
// programmer-input boundary and returns a small, composable runtime object
// that downstream chunks (prompts, model routing, credentials, projection,
// channel routing) consume to derive employee-scoped values without
// re-threading `(orgId, employeeId)` through every call site.

import { namespace, type MemoryScope } from "../memory/scope.js";
import {
  buildRuntimeIdentityContext,
  type RuntimeIdentityContext,
} from "./identity-context.js";
import {
  EmployeeRuntimeConfigSchema,
  type EmployeeRuntimeConfig,
} from "./types.js";

/**
 * Subset of identity inputs callers may override per-invocation. `orgId` and
 * `employeeId` are always taken from the runtime config and never accepted
 * here.
 */
export interface EmployeeIdentityOverrides {
  readonly userId?: string | null;
  readonly conversationId?: string | null;
  readonly taskId?: string | null;
}

/**
 * Composable runtime returned by {@link createEmployeeRuntime}. Pure;
 * holds the validated config and exposes two derivers used by every downstream
 * chunk.
 */
export interface EmployeeRuntime {
  readonly config: EmployeeRuntimeConfig;
  /**
   * Delegates to {@link namespace} from the memory scope module. Provided as a
   * convenience so callers don't re-import the scope module just to build keys.
   */
  readonly memoryNamespace: (scope: MemoryScope) => string;
  /**
   * Builds a {@link RuntimeIdentityContext} with this employee's
   * `orgId`/`employeeId` baked in. Overrides may supply `userId`,
   * `conversationId`, and `taskId`; absent fields fall back to the same
   * defaults as {@link buildRuntimeIdentityContext}.
   */
  readonly buildIdentity: (
    overrides?: EmployeeIdentityOverrides,
  ) => RuntimeIdentityContext;
}

/**
 * Validates the config (throws on invalid input — programmer-error boundary)
 * and returns an {@link EmployeeRuntime}.
 */
export function createEmployeeRuntime(
  config: EmployeeRuntimeConfig,
): EmployeeRuntime {
  const validated = EmployeeRuntimeConfigSchema.parse(config);

  return {
    config: validated,
    memoryNamespace: (scope: MemoryScope) => namespace(scope),
    buildIdentity: (overrides?: EmployeeIdentityOverrides) =>
      buildRuntimeIdentityContext({
        orgId: validated.orgId,
        employeeId: validated.employeeId,
        userId: overrides?.userId ?? undefined,
        conversationId: overrides?.conversationId ?? undefined,
        taskId: overrides?.taskId ?? undefined,
      }),
  };
}
