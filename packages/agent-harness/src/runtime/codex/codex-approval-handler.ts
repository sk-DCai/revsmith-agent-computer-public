// Codex serverRequests approval handler (Wave 3 Lane C4, approval half).
//
// THE DURABILITY-CRITICAL SEAM
// --------------------------------------------------------------------------
// This is the blocking JSON-RPC approval gate. Codex BLOCKS on the JSON-RPC
// response until our handler resolves (live probe: the callback fires ~3ms
// BEFORE the in-band `tool-approval-request` stream part the normalizer maps to
// `approval_requested`). So INSIDE the handler, BEFORE returning the decision,
// we persist the RevSmith approval / tool-intent row to Convex. That ordering is
// the WHOLE point: intent-before-effect. Codex cannot execute the writable /
// dangerous op until the row exists and we have returned a decision.
//
// THE FLOW
// --------------------------------------------------------------------------
//   Codex --JSON-RPC request--> onCommandExecutionApproval(request)
//     1. persist durable RevSmith row  (sink -> internal.approvals.internalCreate)
//     2. broker.waitForDecision(approvalId, { timeoutMs })   [BLOCKS]
//          - out-of-band UI resolves      -> { decision: <mapped> }
//          - timeout                      -> { decision: 'cancel' } + mark expired
//          - orphaned (connection lost)   -> dead-id fallback, do NOT answer
//     3. persist the resolution           (sink -> internal.approvals.internalResolve
//                                            / internalExpire)
//     4. return the provider `{ decision }` OBJECT  (verified shape)
//
// CONVEX-SAFETY / DEPENDENCY DIRECTION
// --------------------------------------------------------------------------
// `agent-harness -> { capability-protocol, shared }` only — the harness MUST NOT
// import the Convex schema or `_generated/api`. So, exactly like
// `cloud-message-persistence.ts`, this module takes the durable store as an
// injected SINK PORT (`CodexApprovalPersistencePort`) of plain async closures.
// The host (C2 / desktop) wires those closures to
// `ctx.runMutation(internal.approvals.internalCreate | internalResolve |
// internalExpire, args)`. The opaque round-trip fields on `internalCreate`
// (`runStateBlob` / `runStateVersion` / `approvalKey` / `reqId`) are exactly
// where the Codex correlation ids ride — see the identity model below.
//
// IDENTITY: Codex ids are CORRELATION, never RevSmith primary identity. The
// durable row's primary id is the Convex `approvals._id`. The Codex
// `approvalId === itemId === toolCallId` (`call_...`), plus `threadId` / `turnId`
// / `command` / `cwd` / `reason`, are persisted as provider-correlation
// (`approvalKey = approvalId`, `reqId = providerJsonRpcRequestId`, the rest in the
// opaque `runStateBlob`). RevSmith resumes / leases / fences off its OWN ids.

import type { CodexAppServerRequestHandlers } from "ai-sdk-provider-codex-cli";
import {
  CodexApprovalBroker,
  type CodexApprovalDecision,
  type CodexApprovalOutcome,
  CodexApprovalWaitError,
} from "./codex-approval-broker.js";

// The provider exports ONLY `CodexAppServerRequestHandlers` from its entry — the
// per-callback request/response interfaces are package-internal (verified
// against the installed `ai-sdk-provider-codex-cli@1.2.1` declaration: the
// `export { ... }` line lists `CodexAppServerRequestHandlers` but NOT
// `AppServerCommandExecutionApprovalRequest` / `CommandExecutionRequestApproval
// Response` / their file/skill siblings). So we DERIVE the request + response
// types straight off the exported handler signatures. This tracks the installed
// types exactly — no hand-restated shapes that could drift.
type RequiredHandlers = Required<CodexAppServerRequestHandlers>;

type AppServerCommandExecutionApprovalRequest = Parameters<
  RequiredHandlers["onCommandExecutionApproval"]
>[0];
type CommandExecutionRequestApprovalResponse = NonNullable<
  Awaited<ReturnType<RequiredHandlers["onCommandExecutionApproval"]>>
>;
type AppServerFileChangeApprovalRequest = Parameters<
  RequiredHandlers["onFileChangeApproval"]
>[0];
type FileChangeRequestApprovalResponse = NonNullable<
  Awaited<ReturnType<RequiredHandlers["onFileChangeApproval"]>>
>;
type AppServerSkillApprovalRequest = Parameters<
  RequiredHandlers["onSkillApproval"]
>[0];
type SkillRequestApprovalResponse = NonNullable<
  Awaited<ReturnType<RequiredHandlers["onSkillApproval"]>>
>;

/**
 * The kind of approval that produced a row. Mirrors the three Codex blocking
 * approval callbacks (skills approve/decline; command/file accept/decline/…).
 */
export type CodexApprovalKind =
  | "command_execution"
  | "file_change"
  | "skill";

/**
 * Provider-correlation snapshot persisted with the durable row. Every field is
 * CORRELATION metadata — RevSmith owns its own primary identity. `approvalId`
 * (=== itemId === toolCallId) is the broker key and the natural correlation
 * handle; `jsonRpcId` is the live request id that becomes UNANSWERABLE after a
 * disconnect (so the boot sweep never tries to answer it).
 */
export interface CodexApprovalCorrelation {
  readonly kind: CodexApprovalKind;
  /** `call_...` id; `approvalId === itemId === toolCallId` for Codex. */
  readonly approvalId: string;
  /** The live JSON-RPC request id — dead after disconnect; never re-answered. */
  readonly jsonRpcId: string;
  readonly threadId?: string;
  readonly turnId?: string;
  /** Tool/skill name surfaced to the durable row (`exec`, the skill name, …). */
  readonly toolName: string;
  readonly reason?: string;
  readonly command?: string;
  readonly cwd?: string;
}

/** Arguments the handler hands the persistence sink to CREATE the durable row. */
export interface CodexApprovalCreateArgs {
  readonly correlation: CodexApprovalCorrelation;
}

/** Arguments the handler hands the sink to RESOLVE the durable row. */
export interface CodexApprovalResolveArgs {
  readonly approvalId: string;
  readonly outcome: CodexApprovalOutcome;
}

/**
 * The durable store, injected as plain async closures so the harness never
 * imports Convex. The host binds these to
 * `internal.approvals.internalCreate | internalResolve | internalExpire`.
 *
 * `create` MUST complete (the row MUST exist) BEFORE the handler waits/returns —
 * that is the intent-before-effect guarantee. `resolve` / `expire` record the
 * terminal decision; they are best-effort after the decision is known (a failure
 * there is logged via `onError`, never swallowed, but does not block returning
 * the already-decided answer to Codex).
 */
export interface CodexApprovalPersistencePort {
  /** Persist the pending approval/tool-intent row. Resolves when durable. */
  readonly create: (args: CodexApprovalCreateArgs) => Promise<void>;
  /** Persist an accept/decline/cancel resolution. */
  readonly resolve: (args: CodexApprovalResolveArgs) => Promise<void>;
  /** Persist a timeout expiry (broker state `expired`). */
  readonly expire: (args: CodexApprovalResolveArgs) => Promise<void>;
  /**
   * Boot sweep: mark a previously-pending row `orphaned`. Called once per
   * orphaned approvalId from {@link sweepOrphanedApprovalsOnBoot}; the row is no
   * longer answerable (the JSON-RPC id is dead).
   */
  readonly orphan?: (args: { readonly approvalId: string }) => Promise<void>;
}

export interface CodexApprovalHandlerOptions {
  readonly broker: CodexApprovalBroker;
  readonly persistence: CodexApprovalPersistencePort;
  /**
   * Upper bound (ms) a blocking approval waits before timing out → expired →
   * `{ decision: 'cancel' }`. Pass the baseline `requestTimeoutMs`. Omit / `<=0`
   * for no timeout (wait until out-of-band resolve or orphan).
   */
  readonly timeoutMs?: number;
  /** Best-effort observer for persistence / wait errors (never swallowed). */
  readonly onError?: (error: unknown) => void;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Normalize a JSON-RPC id (`number | string`) to a stable string handle. */
function jsonRpcIdToString(id: number | string): string {
  return typeof id === "string" ? id : String(id);
}

/**
 * Run the blocking core shared by all three callbacks: persist the durable row
 * INSIDE the handler, block on the broker, persist the resolution, and surface
 * the broker outcome's decision. On an orphan (connection lost), returns
 * `"cancel"` WITHOUT a re-answer obligation — the caller maps that to the
 * provider's dead-id fallback. Persistence-create failures propagate (we must
 * NOT proceed to execute an op whose intent we failed to record); resolve/expire
 * failures are logged but do not change the already-decided answer.
 */
async function decideWithDurability(
  options: CodexApprovalHandlerOptions,
  correlation: CodexApprovalCorrelation,
): Promise<CodexApprovalDecision> {
  // 1. Persist the pending row BEFORE we wait or return — intent before effect.
  await options.persistence.create({ correlation });

  // 2. Block until the out-of-band decision, timeout, or orphan.
  let outcome: CodexApprovalOutcome;
  try {
    const waitOptions =
      options.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : {};
    outcome = await options.broker.waitForDecision(
      correlation.approvalId,
      waitOptions,
    );
  } catch (error) {
    if (error instanceof CodexApprovalWaitError && error.reason === "orphaned") {
      // Connection is gone; the JSON-RPC id is dead and the row is being marked
      // `orphaned` by the boot sweep. Do NOT attempt a resolve write here. Hand
      // back `cancel` so a still-listening provider sees a safe answer.
      options.onError?.(error);
      return "cancel";
    }
    options.onError?.(error);
    return "cancel";
  }

  // 3. Persist the resolution (expired -> expire sink; else resolve sink).
  try {
    const resolveArgs: CodexApprovalResolveArgs = {
      approvalId: correlation.approvalId,
      outcome,
    };
    if (outcome.state === "expired") {
      await options.persistence.expire(resolveArgs);
    } else {
      await options.persistence.resolve(resolveArgs);
    }
  } catch (error) {
    // The decision is already made; a failed resolution write must not flip the
    // answer (Codex is still blocked). Surface it for the reaper, return anyway.
    options.onError?.(error);
  }

  // 4. Hand the RevSmith decision up; the caller maps it to the provider object.
  return outcome.decision;
}

/**
 * Map the RevSmith broker decision onto the command/file provider response
 * object (verified against the installed `ai-sdk-provider-codex-cli@1.2.1`
 * types: `CommandExecutionRequestApprovalResponse.decision` is
 * `'accept' | 'acceptForSession' | 'decline' | 'cancel' | { acceptWith… }`;
 * `FileChangeRequestApprovalResponse.decision` is the string union only).
 */
function toCommandFileDecision(
  decision: CodexApprovalDecision,
): "accept" | "acceptForSession" | "decline" | "cancel" {
  switch (decision) {
    case "accept":
      return "accept";
    case "accept_for_session":
      return "acceptForSession";
    case "decline":
      return "decline";
    case "cancel":
      return "cancel";
  }
}

/**
 * Map onto the skill provider response object (verified: skills are
 * `'approve' | 'decline'` only — no accept-for-session / cancel). `accept` and
 * `accept_for_session` both mean `approve`; everything else (decline / cancel /
 * timeout / orphan) is the safe `decline`.
 */
function toSkillDecision(
  decision: CodexApprovalDecision,
): "approve" | "decline" {
  return decision === "accept" || decision === "accept_for_session"
    ? "approve"
    : "decline";
}

/**
 * Build the `serverRequests` handler set C3's seam plugs into. Returns a
 * `CodexAppServerRequestHandlers` whose three approval callbacks each persist a
 * durable RevSmith row INSIDE the blocking handler, block on the broker, and
 * return the verified provider `{ decision }` OBJECT. Pass the result through
 * `CodexAppServerSeam.serverRequests`.
 */
export function createCodexApprovalServerRequests(
  options: CodexApprovalHandlerOptions,
): CodexAppServerRequestHandlers {
  const onCommandExecutionApproval = async (
    request: AppServerCommandExecutionApprovalRequest,
  ): Promise<CommandExecutionRequestApprovalResponse> => {
    const { params } = request;
    // Codex `approvalId === itemId === toolCallId`; prefer the explicit
    // `approvalId` when present, else fall back to `itemId`.
    const approvalId = asString(params.approvalId) ?? params.itemId;
    const correlation: CodexApprovalCorrelation = {
      kind: "command_execution",
      approvalId,
      jsonRpcId: jsonRpcIdToString(request.id),
      toolName: "exec",
      ...(asString(params.threadId) ? { threadId: params.threadId } : {}),
      ...(asString(params.turnId) ? { turnId: params.turnId } : {}),
      ...(asString(params.reason) ? { reason: params.reason ?? undefined } : {}),
      ...(asString(params.command) ? { command: params.command ?? undefined } : {}),
      ...(asString(params.cwd) ? { cwd: params.cwd ?? undefined } : {}),
    };
    const decision = await decideWithDurability(options, correlation);
    return { decision: toCommandFileDecision(decision) };
  };

  const onFileChangeApproval = async (
    request: AppServerFileChangeApprovalRequest,
  ): Promise<FileChangeRequestApprovalResponse> => {
    const { params } = request;
    const correlation: CodexApprovalCorrelation = {
      kind: "file_change",
      approvalId: params.itemId,
      jsonRpcId: jsonRpcIdToString(request.id),
      toolName: "apply_patch",
      ...(asString(params.threadId) ? { threadId: params.threadId } : {}),
      ...(asString(params.turnId) ? { turnId: params.turnId } : {}),
      ...(asString(params.reason) ? { reason: params.reason ?? undefined } : {}),
    };
    const decision = await decideWithDurability(options, correlation);
    return { decision: toCommandFileDecision(decision) };
  };

  const onSkillApproval = async (
    request: AppServerSkillApprovalRequest,
  ): Promise<SkillRequestApprovalResponse> => {
    const { params } = request;
    const correlation: CodexApprovalCorrelation = {
      kind: "skill",
      approvalId: params.itemId,
      jsonRpcId: jsonRpcIdToString(request.id),
      toolName: params.skillName,
    };
    const decision = await decideWithDurability(options, correlation);
    return { decision: toSkillDecision(decision) };
  };

  return { onCommandExecutionApproval, onFileChangeApproval, onSkillApproval };
}

export interface SweepOrphanedApprovalsResult {
  /** The approvalIds that were still pending and are now orphaned. */
  readonly orphanedApprovalIds: readonly string[];
}

/**
 * BOOT / RECONNECT sweep. Fence the broker (every still-`pending` approval →
 * `orphaned`, rejecting its blocking waiter) and mark each orphaned row in the
 * durable store. After this the old JSON-RPC ids are dead; a parked turn resumes
 * as a NEW Codex turn from Convex state — we NEVER answer a stale `jsonRpcId`.
 *
 * Safe to call with no `persistence.orphan` (broker fence only). Persistence
 * failures are surfaced via `onError`, never swallowed, and do not stop the
 * remaining ids from being swept.
 */
export async function sweepOrphanedApprovalsOnBoot(args: {
  readonly broker: CodexApprovalBroker;
  readonly persistence?: Pick<CodexApprovalPersistencePort, "orphan">;
  readonly onError?: (error: unknown) => void;
}): Promise<SweepOrphanedApprovalsResult> {
  const orphanedApprovalIds = args.broker.orphanAll();
  const orphan = args.persistence?.orphan;
  if (orphan) {
    for (const approvalId of orphanedApprovalIds) {
      try {
        await orphan({ approvalId });
      } catch (error) {
        args.onError?.(error);
      }
    }
  }
  return { orphanedApprovalIds };
}
