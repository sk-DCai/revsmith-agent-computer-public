// Phase 03: implement Convex-backed adapter at packages/convex/src/memory/...
//
// Pure memory-scope shape + namespace builder. The eight scope kinds mirror
// `apps/web/convex/_lib/memoryScope.ts` verbatim (DP-07-d, DP-07-g) so Phase 03
// can move data without rewrites. The Zod discriminated union lets callers at
// trust boundaries validate scope payloads coming off the wire (tool inputs,
// workflow events, channel adapters).

import { z } from "zod";

/**
 * Discriminated union of every durable memory scope. Order, kind names, and
 * field names must match `apps/web/convex/_lib/memoryScope.ts`.
 */
export type MemoryScope =
  | { kind: "org"; orgId: string }
  | { kind: "employee"; orgId: string; employeeId: string }
  | { kind: "user"; orgId: string; userId: string }
  | { kind: "project"; orgId: string; projectId: string }
  | { kind: "channel"; orgId: string; channelBindingId: string }
  | { kind: "conversation"; orgId: string; conversationId: string }
  | { kind: "employeeDigests"; orgId: string; employeeId: string }
  | { kind: "task"; orgId: string; taskId: string };

const NonEmptyString = z.string().min(1);

export const OrgScopeSchema = z.object({
  kind: z.literal("org"),
  orgId: NonEmptyString,
});

export const EmployeeScopeSchema = z.object({
  kind: z.literal("employee"),
  orgId: NonEmptyString,
  employeeId: NonEmptyString,
});

export const UserScopeSchema = z.object({
  kind: z.literal("user"),
  orgId: NonEmptyString,
  userId: NonEmptyString,
});

export const ProjectScopeSchema = z.object({
  kind: z.literal("project"),
  orgId: NonEmptyString,
  projectId: NonEmptyString,
});

export const ChannelScopeSchema = z.object({
  kind: z.literal("channel"),
  orgId: NonEmptyString,
  channelBindingId: NonEmptyString,
});

export const ConversationScopeSchema = z.object({
  kind: z.literal("conversation"),
  orgId: NonEmptyString,
  conversationId: NonEmptyString,
});

export const EmployeeDigestsScopeSchema = z.object({
  kind: z.literal("employeeDigests"),
  orgId: NonEmptyString,
  employeeId: NonEmptyString,
});

export const TaskScopeSchema = z.object({
  kind: z.literal("task"),
  orgId: NonEmptyString,
  taskId: NonEmptyString,
});

/**
 * Zod-typed discriminated union mirroring the {@link MemoryScope} TS union.
 * Use at every trust boundary that accepts a scope from outside this package.
 */
export const MemoryScopeSchema = z.discriminatedUnion("kind", [
  OrgScopeSchema,
  EmployeeScopeSchema,
  UserScopeSchema,
  ProjectScopeSchema,
  ChannelScopeSchema,
  ConversationScopeSchema,
  EmployeeDigestsScopeSchema,
  TaskScopeSchema,
]);

/**
 * Pure namespace string builder. Output MUST match
 * `apps/web/convex/_lib/memoryScope.ts::namespace` byte-for-byte; Phase 03
 * relies on this to move durable rows without rewriting keys.
 */
export function namespace(scope: MemoryScope): string {
  switch (scope.kind) {
    case "org":
      return `org:${scope.orgId}`;
    case "employee":
      return `org:${scope.orgId}:emp:${scope.employeeId}`;
    case "user":
      return `org:${scope.orgId}:user:${scope.userId}`;
    case "project":
      return `org:${scope.orgId}:proj:${scope.projectId}`;
    case "channel":
      return `org:${scope.orgId}:chan:${scope.channelBindingId}`;
    case "conversation":
      return `org:${scope.orgId}:conv:${scope.conversationId}`;
    case "employeeDigests":
      return `org:${scope.orgId}:emp:${scope.employeeId}:digests`;
    case "task":
      return `org:${scope.orgId}:task:${scope.taskId}`;
  }
}
