// Phase 09 — in-memory LeasePort for unit tests.
//
// Mirrors the durable Convex gated-tool state machine
// (`packages/convex/convex/approvals.ts::internal*GatedToolRequest`)
// at the per-test scale. Production callers use a Convex adapter.

import {
  IdempotencyKeySchema,
  LeaseHookTokenSchema,
  LeaseTokenSchema,
  type IdempotencyKey,
  type LeaseApproveRequest,
  type LeaseApproveResult,
  type LeaseBeginRequest,
  type LeaseBeginResult,
  type LeaseCompleteRequest,
  type LeaseCompleteResult,
  type LeaseDenyRequest,
  type LeaseDenyResult,
  type LeaseHookToken,
  type LeasePort,
  type LeaseToken,
  type LeaseVerifyRequest,
  type LeaseVerifyResult,
} from "./lease-port.js";
import { ApprovalIdSchema, GrantIdSchema, type ApprovalId, type GrantId } from "./grant-port.js";

type LeaseStatus =
  | "approved"
  | "waiting_approval"
  | "running"
  | "succeeded"
  | "denied"
  | "failed";

interface LeaseRow {
  status: LeaseStatus;
  orgId: string;
  employeeId: string;
  conversationId?: string;
  taskId?: string;
  toolName: string;
  actionType: string;
  intent: string;
  displayArgs: string;
  argsHash: string;
  idempotencyKey: IdempotencyKey;
  hookToken: LeaseHookToken;
  approvalId?: ApprovalId;
  grantId?: GrantId;
  leaseToken?: LeaseToken;
  leaseExpiresAt?: number;
  result?: unknown;
  error?: string;
}

export interface InMemoryLeasePort extends LeasePort {
  inspect(idempotencyKey: IdempotencyKey): LeaseRow | undefined;
  setBeginOutcome(
    idempotencyKey: IdempotencyKey,
    outcome: LeaseBeginResult,
  ): void;
  setApprovalGranted(idempotencyKey: IdempotencyKey): void;
}

export interface CreateInMemoryLeasePortOptions {
  readonly now?: () => number;
  readonly mintLeaseToken?: () => string;
}

export function createInMemoryLeasePort(
  options: CreateInMemoryLeasePortOptions = {},
): InMemoryLeasePort {
  const now = options.now ?? Date.now;
  const rows = new Map<IdempotencyKey, LeaseRow>();
  const overrides = new Map<IdempotencyKey, LeaseBeginResult>();
  let leaseSeq = 0;
  const mintLeaseToken =
    options.mintLeaseToken ??
    (() => {
      leaseSeq += 1;
      return `mem_lease_${leaseSeq}`;
    });

  function ensureRow(req: LeaseBeginRequest, status: LeaseStatus): LeaseRow {
    const existing = rows.get(req.idempotencyKey);
    if (existing !== undefined) return existing;
    const row: LeaseRow = {
      status,
      orgId: req.orgId,
      employeeId: req.employeeId,
      ...(req.conversationId !== undefined
        ? { conversationId: req.conversationId }
        : {}),
      ...(req.taskId !== undefined ? { taskId: req.taskId } : {}),
      toolName: req.toolName,
      actionType: req.actionType,
      intent: req.intent,
      displayArgs: req.displayArgs,
      argsHash: req.argsHash,
      idempotencyKey: req.idempotencyKey,
      hookToken: req.hookToken,
    };
    rows.set(req.idempotencyKey, row);
    return row;
  }

  return {
    inspect(idempotencyKey) {
      return rows.get(idempotencyKey);
    },
    setBeginOutcome(idempotencyKey, outcome) {
      overrides.set(idempotencyKey, outcome);
    },
    setApprovalGranted(idempotencyKey) {
      const row = rows.get(idempotencyKey);
      if (row !== undefined && row.status === "waiting_approval") {
        row.status = "approved";
      }
    },

    async begin(request) {
      // Convex parity: if a row already exists for this idempotency key,
      // mirror its terminal state on subsequent begin() calls.
      const existing = rows.get(request.idempotencyKey);
      if (existing !== undefined) {
        if (existing.status === "succeeded") {
          return {
            state: "already_succeeded",
            idempotencyKey: request.idempotencyKey,
            result: existing.result,
          };
        }
        if (existing.status === "denied") {
          return {
            state: "denied",
            idempotencyKey: request.idempotencyKey,
            ...(existing.error !== undefined ? { reason: existing.error } : {}),
          };
        }
        if (existing.status === "failed") {
          return {
            state: "failed",
            idempotencyKey: request.idempotencyKey,
            ...(existing.error !== undefined ? { error: existing.error } : {}),
          };
        }
        if (existing.status === "approved") {
          return {
            state: "approved",
            idempotencyKey: request.idempotencyKey,
            ...(existing.grantId !== undefined
              ? { grantId: existing.grantId }
              : {}),
          };
        }
        if (existing.status === "running") {
          return {
            state: "approved",
            idempotencyKey: request.idempotencyKey,
            ...(existing.grantId !== undefined
              ? { grantId: existing.grantId }
              : {}),
          };
        }
        // waiting_approval — pass through with stable approvalId
        if (existing.approvalId !== undefined) {
          return {
            state: "requires_approval",
            idempotencyKey: request.idempotencyKey,
            approvalId: existing.approvalId,
            hookToken: existing.hookToken,
          };
        }
      }

      const override = overrides.get(request.idempotencyKey);
      if (override !== undefined) {
        // Mark the row in the same shape the override implies so subsequent
        // claim/complete calls see the right state.
        const row = ensureRow(request, "approved");
        if (override.state === "denied") row.status = "denied";
        if (override.state === "failed") row.status = "failed";
        if (override.state === "requires_approval") {
          row.status = "waiting_approval";
          row.approvalId = override.approvalId;
        }
        if (override.state === "already_succeeded") {
          row.status = "succeeded";
          row.result = override.result;
        }
        return override;
      }

      // localDecision shortcut (Phase 06 capability tools may pre-deny).
      if (request.localDecision === "deny") {
        const row = ensureRow(request, "denied");
        row.error = request.localReason ?? "Denied by local tool policy";
        return {
          state: "denied",
          idempotencyKey: request.idempotencyKey,
          reason: request.localReason ?? "Denied by local tool policy",
        };
      }
      if (request.localDecision === "allow") {
        const row = ensureRow(request, "approved");
        return {
          state: "approved",
          idempotencyKey: request.idempotencyKey,
          ...(row.grantId !== undefined ? { grantId: row.grantId } : {}),
        };
      }

      // Default behavior — require approval. Tests can override per-key.
      const row = ensureRow(request, "waiting_approval");
      const approvalId =
        row.approvalId ??
        ApprovalIdSchema.parse(`mem_approval_${request.idempotencyKey}`);
      row.approvalId = approvalId;
      return {
        state: "requires_approval",
        idempotencyKey: request.idempotencyKey,
        approvalId,
        hookToken: request.hookToken,
      };
    },

    async claim(request) {
      const row = rows.get(request.idempotencyKey);
      if (row === undefined) {
        return {
          state: "failed",
          idempotencyKey: request.idempotencyKey,
          reason: "not_found",
        };
      }
      if (row.status === "succeeded") {
        return {
          state: "already_succeeded",
          idempotencyKey: request.idempotencyKey,
          result: row.result,
        };
      }
      if (row.status === "waiting_approval") {
        return {
          state: "waiting_approval",
          idempotencyKey: request.idempotencyKey,
          reason: "Approval is still pending",
        };
      }
      if (row.status === "denied" || row.status === "failed") {
        return {
          state: row.status,
          idempotencyKey: request.idempotencyKey,
          ...(row.error !== undefined ? { reason: row.error } : {}),
        };
      }
      const expiresAt = row.leaseExpiresAt ?? 0;
      if (
        row.status === "running" &&
        expiresAt > now()
      ) {
        return {
          state: "running",
          idempotencyKey: request.idempotencyKey,
          reason: "Tool execution is already running",
        };
      }
      const leaseToken = LeaseTokenSchema.parse(mintLeaseToken());
      row.status = "running";
      row.leaseToken = leaseToken;
      row.leaseExpiresAt = now() + Math.max(request.leaseMs, 1_000);
      return {
        state: "claimed",
        idempotencyKey: request.idempotencyKey,
        leaseToken,
      };
    },

    async complete(request): Promise<LeaseCompleteResult> {
      const row = rows.get(request.idempotencyKey);
      if (row === undefined) throw new Error("lease_not_found");
      if (row.leaseToken !== request.leaseToken) {
        throw new Error("lease_token_mismatch");
      }
      if (row.status === "succeeded") {
        return { ok: true, result: row.result };
      }
      if (row.status !== "running") {
        throw new Error(`invalid_lease_state_${row.status}`);
      }
      row.status = "succeeded";
      row.result = request.result;
      row.leaseExpiresAt = undefined;
      return { ok: true, result: request.result };
    },

    async deny(request): Promise<LeaseDenyResult> {
      const row = rows.get(request.idempotencyKey);
      if (row === undefined) return { ok: true };
      if (row.status === "succeeded") return { ok: true };
      row.status = "denied";
      row.leaseToken = undefined;
      row.leaseExpiresAt = undefined;
      if (request.reason !== undefined) row.error = request.reason;
      return { ok: true };
    },

    async verify(request): Promise<LeaseVerifyResult> {
      const row = rows.get(request.idempotencyKey);
      if (row === undefined) return { ok: false, reason: "not_found" };
      if (row.toolName !== request.toolName)
        return { ok: false, reason: "tool_mismatch" };
      if (row.employeeId !== request.employeeId)
        return { ok: false, reason: "employee_mismatch" };
      if ((row.conversationId ?? null) !== (request.conversationId ?? null))
        return { ok: false, reason: "conversation_mismatch" };
      if ((row.taskId ?? null) !== (request.taskId ?? null))
        return { ok: false, reason: "task_mismatch" };
      if (row.status !== "running")
        return { ok: false, reason: `status_${row.status}` };
      if (row.leaseToken !== request.leaseToken)
        return { ok: false, reason: "lease_mismatch" };
      if (row.argsHash !== request.argsSha256)
        return { ok: false, reason: "args_hash_mismatch" };
      const expiresAt = row.leaseExpiresAt ?? 0;
      if (expiresAt <= now()) return { ok: false, reason: "lease_expired" };
      return { ok: true, idempotencyKey: row.idempotencyKey };
    },

    async approve(request: LeaseApproveRequest): Promise<LeaseApproveResult> {
      const row = rows.get(request.idempotencyKey);
      if (row === undefined) return { ok: true };
      if (row.status !== "waiting_approval") return { ok: true };
      if (row.approvalId !== request.approvalId)
        throw new Error("approval_provenance_mismatch");
      row.status = "approved";
      return { ok: true };
    },
  };
}

export function asIdempotencyKey(s: string): IdempotencyKey {
  return IdempotencyKeySchema.parse(s);
}
