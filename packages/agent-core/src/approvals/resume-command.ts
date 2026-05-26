// Phase 09 — resume command.
//
// Single typed entrypoint that:
//   1. validates the resume payload via the harness hook def
//      (`resumeHarnessHook` from agent-harness)
//   2. checks idempotency via an in-process `seenKeys` set
//   3. delegates the actual vendor `resumeHook(token, payload)` call to
//      the injected `WorkflowHookPort.resume`
//   4. records the decision via the injected `ApprovalAuditPort` (when
//      provided — Chunk 6 wires the durable audit; tests can omit)
//   5. (optionally) writes a reusable grant via `GrantPort.writeForApproval`
//      when `grantMode === "reuse"` AND `decision === "allow"`.
//
// Per `docs/contracts/interrupt-contract.md`:
//   - resume validates payload shape, actor authority, idempotency key
//   - denied approvals return typed failure (no throw)

import {
  hookToken as parseHookToken,
  resumeHarnessHook,
  type HookKind,
  type HookToken,
} from "@revsmith/agent-harness";
import { err as nvErr, ok as nvOk } from "neverthrow";
import { z } from "zod";
import { err, ok, type Result } from "../memory/write/result.js";
import type { ApprovalId, GrantPort } from "./grant-port.js";
import { GrantIdSchema, type GrantId } from "./grant-port.js";
import {
  InterruptResumeDecisionSchema,
  type InterruptResumeDecision,
} from "./interrupt-payload.js";
import type { LeasePort } from "./lease-port.js";
import {
  IdempotencyKeySchema,
  LeaseHookTokenSchema,
} from "./lease-port.js";
import type { WorkflowHookBridge } from "./workflow-hook-bridge.js";
import type { WorkflowHookPort } from "./workflow-hook-port.js";
import type { ApprovalAuditPort } from "./audit-port.js";
import { recordApprovalAudit } from "./audit.js";
import type { ApprovalCategory } from "./category.js";
import type { RiskLevel } from "./risk-level.js";

export const ResumeApprovalActorSchema = z.object({
  id: z.string().min(1).max(128),
  // Optional: caller can declare a role. Audit ports may use it.
  role: z.string().min(1).max(64).optional(),
});
export type ResumeApprovalActor = z.infer<typeof ResumeApprovalActorSchema>;

export interface ResumeApprovalArgs {
  readonly bridge: WorkflowHookBridge;
  readonly port: WorkflowHookPort;
  readonly hookToken: string;
  readonly hookKind: HookKind;
  readonly interruptId: string;
  readonly approvalId?: ApprovalId;
  readonly decision: InterruptResumeDecision;
  readonly actor: ResumeApprovalActor;
  readonly idempotencyKey: string;
  readonly reason?: string;
  readonly editedArgs?: unknown;
  readonly grantMode?: "none" | "reuse";
  // In-process dedupe set; durable dedupe lives in the Convex side.
  readonly seenKeys: Set<string>;
  // Optional side-effect ports.
  readonly grantPortRef?: GrantPort;
  readonly leasePort?: LeasePort;
  // Required audit context. `recordApprovalAudit` records only when
  // category/risk warrants a dedicated audit row, but the resume path
  // must always have durable audit wiring available.
  readonly auditPortRef: ApprovalAuditPort;
  readonly orgId: string;
  readonly employeeId: string;
  readonly conversationId?: string;
  readonly taskId?: string;
  readonly category: ApprovalCategory;
  readonly riskLevel: RiskLevel;
  readonly leaseIdempotencyKey?: string;
  // Mandatory authority check. Returns true to allow; false to typed-deny.
  readonly authorize: (actor: ResumeApprovalActor) => boolean | Promise<boolean>;
}

export type ResumeApprovalError =
  | { readonly kind: "validation_error"; readonly message: string }
  | { readonly kind: "unauthorized"; readonly actorId: string }
  | { readonly kind: "vendor_error"; readonly message: string };

export interface ResumeApprovalSuccess {
  readonly resumed: boolean;
  readonly decision: InterruptResumeDecision;
  readonly grantId?: GrantId;
}

export type ResumeApprovalOutcome = Result<
  ResumeApprovalSuccess,
  ResumeApprovalError
>;

export async function resumeApproval(
  args: ResumeApprovalArgs,
): Promise<ResumeApprovalOutcome> {
  const decision = InterruptResumeDecisionSchema.safeParse(args.decision);
  if (!decision.success) {
    return err({
      kind: "validation_error",
      message: decision.error.issues[0]?.message ?? "invalid_decision",
    });
  }

  const actor = ResumeApprovalActorSchema.safeParse(args.actor);
  if (!actor.success) {
    return err({
      kind: "validation_error",
      message: actor.error.issues[0]?.message ?? "invalid_actor",
    });
  }

  const allowed = await args.authorize(actor.data);
  if (!allowed) {
    return err({ kind: "unauthorized", actorId: actor.data.id });
  }

  const tokenResult = parseHookToken(args.hookToken);
  if (tokenResult.isErr()) {
    return err({
      kind: "validation_error",
      message: "invalid_hook_token",
    });
  }
  const hookToken: HookToken = tokenResult.value;

  // Edit-required short-circuit: do NOT call vendor resume. The caller
  // re-issues the tool call with edited args.
  if (decision.data === "edit") {
    return ok({ resumed: false, decision: "edit" });
  }

  const def = args.bridge.hookFor(args.hookKind);

  // The harness `resumeHarnessHook` expects:
  //   - hook (HarnessHookDef<unknown>)
  //   - hookToken (branded)
  //   - payload (unknown — validated against the def's schema)
  //   - actor ({ id })
  //   - idempotencyKey
  //   - seenKeys
  //   - handler (calls the vendor resume)
  //
  // For non-edit decisions, `payload` is a typed resume payload that the
  // vendor side interprets. We pass the canonical resume shape.
  const resumePayload = {
    interruptId: args.interruptId,
    actor: { id: actor.data.id },
    decision: decision.data,
    ...(args.grantMode !== undefined ? { grantMode: args.grantMode } : {}),
    ...(args.reason !== undefined ? { reason: args.reason } : {}),
  };

  try {
    await recordApprovalAudit({
      port: args.auditPortRef,
      eventType: decision.data === "timeout"
        ? "approval.expired"
        : "approval.resolved",
      orgId: args.orgId,
      employeeId: args.employeeId,
      ...(args.conversationId !== undefined
        ? { conversationId: args.conversationId }
        : {}),
      ...(args.taskId !== undefined ? { taskId: args.taskId } : {}),
      interruptId: args.interruptId,
      ...(args.approvalId !== undefined ? { approvalId: args.approvalId } : {}),
      actorId: actor.data.id,
      ...(actor.data.role !== undefined ? { actorRole: actor.data.role } : {}),
      category: args.category,
      riskLevel: args.riskLevel,
      ...(decision.data === "allow" || decision.data === "deny"
        ? { decision: decision.data }
        : {}),
      ...(args.reason !== undefined ? { reason: args.reason } : {}),
    });
  } catch (cause) {
    return err({
      kind: "vendor_error",
      message:
        cause instanceof Error ? cause.message.slice(0, 256) : "audit_write_failed",
    });
  }

  // The hook def's payloadSchema IS the resume schema (see
  // workflow-hook-bridge.ts). resumeHarnessHook validates the payload
  // against the def, so we hand the unparsed `resumePayload` straight
  // through — bad shape becomes a typed validation error.
  const inflight = await resumeHarnessHook({
    hook: def,
    hookToken,
    payload: resumePayload,
    actor: { id: actor.data.id },
    idempotencyKey: args.idempotencyKey,
    seenKeys: args.seenKeys,
    handler: async ({ hookToken: vendorToken, payload }) => {
      try {
        const result = await args.port.resume({
          hookToken: vendorToken,
          idempotencyKey: args.idempotencyKey,
          actor: {
            id: actor.data.id,
            ...(actor.data.role !== undefined ? { role: actor.data.role } : {}),
          },
          payload,
        });
        return nvOk({ resumed: result.resumed });
      } catch (cause) {
        return nvErr({
          kind: "vendor_error",
          vendor: "workflow" as const,
          message:
            cause instanceof Error ? cause.message.slice(0, 256) : "vendor_error",
        });
      }
    },
  });

  if (inflight.isErr()) {
    if (inflight.error.kind === "vendor_error") {
      return err({
        kind: "vendor_error",
        message: inflight.error.message,
      });
    }
    return err({
      kind: "validation_error",
      message:
        "message" in inflight.error ? inflight.error.message : "resume_error",
    });
  }

  // On allow + reuse, write the durable grant. `writeForApproval` is
  // idempotent on the source approval id (Convex side enforces). A
  // throw here means the durable resume already happened but the
  // reusable grant did not — the next gated tool call will hit the
  // approval flow again, which is the correct fail-closed behavior.
  let writtenGrantId: GrantId | undefined;
  if (
    inflight.value.resumed &&
    decision.data === "allow" &&
    args.grantMode === "reuse" &&
    args.grantPortRef !== undefined &&
    args.approvalId !== undefined
  ) {
    try {
      const written = await args.grantPortRef.writeForApproval(args.approvalId);
      if (written !== null) {
        writtenGrantId = GrantIdSchema.parse(written);
      }
    } catch {
      // best-effort — see comment above.
    }
  }

  // On allow with a leasePort, mark the gated tool request as approved
  // so the next claim succeeds. Mirrors Convex
  // `internalApproveGatedToolRequest`. If this fails, the gated tool
  // request stays in `waiting_approval` and the next claim returns
  // `waiting_approval`; the caller may retry resume.
  if (
    inflight.value.resumed &&
    decision.data === "allow" &&
    args.leasePort !== undefined &&
    args.orgId !== undefined &&
    args.leaseIdempotencyKey !== undefined &&
    args.approvalId !== undefined
  ) {
    try {
      await args.leasePort.approve({
        orgId: args.orgId,
        idempotencyKey: IdempotencyKeySchema.parse(args.leaseIdempotencyKey),
        approvalId: args.approvalId,
        hookToken: LeaseHookTokenSchema.parse(args.hookToken),
      });
    } catch {
      // best-effort — see comment above.
    }
  }

  return ok({
    resumed: inflight.value.resumed,
    decision: decision.data,
    ...(writtenGrantId !== undefined ? { grantId: writtenGrantId } : {}),
  });
}
