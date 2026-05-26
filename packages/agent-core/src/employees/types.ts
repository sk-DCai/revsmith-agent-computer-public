// Phase 08 Chunk 1: employee runtime configuration shape.
//
// Validated programmer input boundary for `createEmployeeRuntime`. Mirrors the
// product-facing employee identity used across runtime composition: the same
// `(orgId, employeeId)` pair is later baked into memory scopes (Phase 07),
// identity contexts (this chunk), prompt fragments (Chunk 2), and credential
// requests (Chunk 4).

import { z } from "zod";

const NonEmptyString = z.string().min(1);

/**
 * Runtime configuration for a single RevSmith employee.
 *
 * `displayName` and `role` are prompt-visible strings and bounded to avoid
 * accidentally embedding multi-kilobyte payloads in system prompts. `persona`
 * is an optional employee-authored description fragment (also bounded).
 * `defaultModelHint` and `defaultChannelBindingId` are advisory and consumed by
 * Chunks 3 and 9 respectively.
 */
export const EmployeeRuntimeConfigSchema = z.object({
  orgId: NonEmptyString,
  employeeId: NonEmptyString,
  displayName: NonEmptyString.max(200),
  role: z.string().max(200),
  persona: z.string().max(4000).optional(),
  defaultModelHint: z.string().max(256).optional(),
  defaultChannelBindingId: z.string().max(256).optional(),
});

export type EmployeeRuntimeConfig = z.infer<typeof EmployeeRuntimeConfigSchema>;
