// Phase 09 — in-memory GrantPort for unit tests.
//
// Mirrors the Convex `_lib/permission.ts::pickBestGrant` ranker (task >
// plan > tool > scope) at the per-test scale needed by the engine
// tests. Production callers use a Convex adapter (apps/agent-worker /
// apps/web) that delegates to `lookupMatchingGrant` /
// `internalWriteGrantForApproval`.

import { GrantIdSchema } from "./grant-port.js";
import type {
  ApprovalId,
  FindMatchingGrantRequest,
  GrantId,
  GrantMatch,
  GrantPort,
} from "./grant-port.js";
import type { GrantableApprovalCategory } from "./category.js";

export interface InMemoryGrantSeed {
  readonly grantId: GrantId;
  readonly orgId: string;
  readonly employeeId: string;
  readonly scope: string;
  readonly grantedAt: number;
  readonly expiresAt?: number;
  readonly linkedTaskIds?: ReadonlyArray<string>;
  readonly linkedPlanId?: string;
  readonly linkedToolNames?: ReadonlyArray<string>;
  readonly category?: GrantableApprovalCategory;
  readonly commandFamily?: string;
  readonly groupingKey?: string;
  readonly sourceApprovalId?: ApprovalId;
}

export interface InMemoryGrantPort extends GrantPort {
  seedGrant(grant: InMemoryGrantSeed): void;
  setApprovalApproved(approvalId: ApprovalId, args?: {
    orgId: string;
    employeeId: string;
    actionType: string;
  }): void;
  listGrants(): ReadonlyArray<InMemoryGrantSeed>;
  isRevoked(grantId: GrantId): boolean;
}

interface ApprovalSeed {
  readonly orgId: string;
  readonly employeeId: string;
  readonly actionType: string;
  status: "pending" | "approved" | "rejected" | "expired";
}

export function createInMemoryGrantPort(now: () => number = Date.now): InMemoryGrantPort {
  const grants = new Map<GrantId, InMemoryGrantSeed>();
  const revoked = new Set<GrantId>();
  const approvals = new Map<ApprovalId, ApprovalSeed>();
  const writtenForApproval = new Map<ApprovalId, GrantId>();
  let issued = 0;

  const port: InMemoryGrantPort = {
    seedGrant(grant) {
      grants.set(grant.grantId, grant);
    },
    setApprovalApproved(approvalId, args) {
      const existing = approvals.get(approvalId);
      if (existing !== undefined) {
        existing.status = "approved";
        return;
      }
      if (args === undefined) {
        throw new Error("setApprovalApproved requires args for new approvals");
      }
      approvals.set(approvalId, {
        orgId: args.orgId,
        employeeId: args.employeeId,
        actionType: args.actionType,
        status: "approved",
      });
    },
    listGrants() {
      return Array.from(grants.values());
    },
    isRevoked(grantId) {
      return revoked.has(grantId);
    },

    async findMatching(request) {
      return pickBest(grants, revoked, request, now());
    },

    async writeForApproval(approvalId) {
      const seen = writtenForApproval.get(approvalId);
      if (seen !== undefined) return seen;
      const approval = approvals.get(approvalId);
      if (approval === undefined || approval.status !== "approved") {
        return null;
      }
      issued += 1;
      const grantId = GrantIdSchema.parse(`mem_grant_${issued}`);
      grants.set(grantId, {
        grantId,
        orgId: approval.orgId,
        employeeId: approval.employeeId,
        scope: approval.actionType,
        grantedAt: now(),
        sourceApprovalId: approvalId,
      });
      writtenForApproval.set(approvalId, grantId);
      return grantId;
    },

    async revoke(grantId) {
      revoked.add(grantId);
    },
  };

  return port;
}

// Mirror of `pickBestGrant` in `convex/_lib/permission.ts`.
function pickBest(
  grants: ReadonlyMap<GrantId, InMemoryGrantSeed>,
  revoked: ReadonlySet<GrantId>,
  request: FindMatchingGrantRequest,
  nowMs: number,
): GrantMatch | null {
  const live: InMemoryGrantSeed[] = [];
  for (const grant of grants.values()) {
    if (revoked.has(grant.grantId)) continue;
    if (grant.orgId !== request.orgId) continue;
    if (grant.employeeId !== request.employeeId) continue;
    if (grant.expiresAt !== undefined && grant.expiresAt <= nowMs) continue;
    if (!grantMatchesScopeOrReuse(grant, request)) continue;
    live.push(grant);
  }
  if (live.length === 0) return null;

  if (request.taskId !== undefined) {
    const m = live.find((g) =>
      g.linkedTaskIds !== undefined && g.linkedTaskIds.includes(request.taskId!),
    );
    if (m !== undefined) return toMatch(m, "task");
  }
  if (request.planId !== undefined) {
    const m = live.find((g) => g.linkedPlanId === request.planId);
    if (m !== undefined) return toMatch(m, "plan");
  }
  if (request.toolName !== undefined) {
    const m = live.find((g) =>
      g.linkedToolNames !== undefined &&
      g.linkedToolNames.includes(request.toolName!),
    );
    if (m !== undefined) return toMatch(m, "tool");
  }
  const newest = live.slice().sort((a, b) => b.grantedAt - a.grantedAt)[0];
  return newest !== undefined ? toMatch(newest, "scope") : null;
}

function grantMatchesScopeOrReuse(
  grant: InMemoryGrantSeed,
  request: FindMatchingGrantRequest,
): boolean {
  // Reuse-key path: when both grant and request carry the same category +
  // (commandFamily | groupingKey) tuple, match regardless of scope.
  const reuse = request.reuseKey;
  if (reuse !== undefined && grant.category === reuse.category) {
    if (
      reuse.groupingKey !== undefined &&
      grant.groupingKey === reuse.groupingKey
    ) {
      return true;
    }
    if (
      reuse.commandFamily !== undefined &&
      grant.commandFamily === reuse.commandFamily &&
      grant.groupingKey === undefined
    ) {
      return true;
    }
  }
  return grant.scope === request.scope;
}

function toMatch(
  grant: InMemoryGrantSeed,
  specificity: GrantMatch["specificity"],
): GrantMatch {
  return {
    grantId: grant.grantId,
    specificity,
    scope: grant.scope,
    grantedAt: grant.grantedAt,
    ...(grant.expiresAt !== undefined ? { expiresAt: grant.expiresAt } : {}),
    ...(grant.category !== undefined ? { category: grant.category } : {}),
    ...(grant.commandFamily !== undefined
      ? { commandFamily: grant.commandFamily }
      : {}),
    ...(grant.groupingKey !== undefined
      ? { groupingKey: grant.groupingKey }
      : {}),
  };
}
