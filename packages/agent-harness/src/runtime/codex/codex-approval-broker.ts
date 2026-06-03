// Codex approval broker (Wave 3 Lane C4, approval half).
//
// THE PROBLEM THIS SOLVES
// --------------------------------------------------------------------------
// A Codex `serverRequests.onCommandExecutionApproval` callback is a SYNCHRONOUS
// BLOCKING approval gate: Codex blocks on the JSON-RPC response until the
// handler resolves (live probe: the callback fires ~3ms BEFORE the in-band
// `tool-approval-request` stream part). But the human who actually approves or
// denies clicks somewhere ELSE — a desktop card, a Slack button, an SMS code —
// entirely OUT OF BAND from the blocking callback. The broker is the rendezvous
// between those two halves:
//
//   blocking handler  --register(approvalId)-->  [ pending record ]
//   handler           --waitForDecision(...)-->  (awaits a promise)
//   out-of-band UI    --resolve(approvalId,..)->  (settles the promise)
//   handler           <--decision--------------   returns `{ decision }`
//
// The broker owns NO Convex I/O and NO provider types. It is a pure in-memory
// state machine over approvalIds: the handler (codex-approval-handler.ts) is
// what persists the durable RevSmith row and maps the broker decision onto the
// provider's `{ decision }` object. Keeping the broker pure makes it trivially
// hermetic to test (drive `resolve`/`expireAll` directly, no CLI, no Convex).
//
// IDENTITY: the broker is keyed by the Codex `approvalId` (=== `itemId` ===
// `toolCallId`, the `call_...` id). That id is CORRELATION metadata only — the
// durable RevSmith approval row owns its own primary id; the broker just needs a
// stable handle to match a blocking wait with its out-of-band resolution.
//
// RESTART SEMANTICS: a broker instance lives only as long as the in-process
// Codex app-server connection. On RevSmith boot / connection loss, in-flight
// approvals CANNOT be answered (the old JSON-RPC id is dead, and a saved
// `threadId` throws `createStaleThreadError` after a server restart). So
// `orphanAll()` transitions every still-`pending` record to `orphaned` and
// rejects its waiter — the handler never returns a decision for a dead id, and
// the parked turn must resume as a NEW Codex turn from Convex state.

/**
 * Terminal + non-terminal states a broker record can hold. Mirrors the
 * durability plan's CodexStreamWriter Spike vocabulary exactly:
 * `pending | accepted | accepted_for_session | declined | cancelled | expired |
 * orphaned`.
 */
export type CodexApprovalBrokerState =
  | "pending"
  | "accepted"
  | "accepted_for_session"
  | "declined"
  | "cancelled"
  | "expired"
  | "orphaned";

/**
 * The terminal decision an out-of-band resolver hands the broker. This is the
 * RevSmith-side decision vocabulary; the handler maps it onto the provider's
 * `{ decision }` object (command/file vs skill differ). `cancelled` and
 * `expired` are produced by the broker itself (timeout/cancel), not by a
 * resolver, but are accepted here too for completeness.
 */
export type CodexApprovalDecision =
  | "accept"
  | "accept_for_session"
  | "decline"
  | "cancel";

/** Maps a settled (non-pending) state back to the decision it represents. */
const STATE_FOR_DECISION: Readonly<
  Record<CodexApprovalDecision, CodexApprovalBrokerState>
> = Object.freeze({
  accept: "accepted",
  accept_for_session: "accepted_for_session",
  decline: "declined",
  cancel: "cancelled",
});

/** A settled wait result the handler turns into the provider `{ decision }`. */
export interface CodexApprovalOutcome {
  readonly approvalId: string;
  readonly state: CodexApprovalBrokerState;
  /**
   * The decision the handler should map onto the provider object. `expired` and
   * `orphaned` records have no resolver decision; they carry `"cancel"` so the
   * handler returns `{ decision: 'cancel' }` (the prescribed timeout/dead-id
   * answer) without a special case.
   */
  readonly decision: CodexApprovalDecision;
}

/** Why a `waitForDecision` rejected (vs settling with an outcome). */
export type CodexApprovalWaitErrorReason = "orphaned" | "unknown";

/**
 * Rejection a `waitForDecision` produces when the wait CANNOT yield a usable
 * decision the handler should return to Codex. Today this is `orphaned` only:
 * the connection died, the JSON-RPC id is dead, and the handler must NOT answer.
 * (Timeout does NOT reject — it RESOLVES with a `cancel` outcome, because a
 * timed-out-but-still-live connection should still be answered with
 * `{ decision: 'cancel' }`.)
 */
export class CodexApprovalWaitError extends Error {
  readonly reason: CodexApprovalWaitErrorReason;
  readonly approvalId: string;
  constructor(approvalId: string, reason: CodexApprovalWaitErrorReason) {
    super(
      reason === "orphaned"
        ? `Codex approval ${approvalId} was orphaned (connection lost; stale JSON-RPC id is not answerable)`
        : `Codex approval ${approvalId} is unknown to the broker`,
    );
    this.name = "CodexApprovalWaitError";
    this.reason = reason;
    this.approvalId = approvalId;
  }
}

export interface WaitForDecisionOptions {
  /**
   * Upper bound (ms) the blocking handler will wait before the broker settles
   * the record `expired` and RESOLVES the wait with a `cancel` outcome. Omit /
   * `<= 0` / non-finite for no timeout (wait until an out-of-band resolve or an
   * orphan). The handler passes the baseline `requestTimeoutMs` here.
   */
  readonly timeoutMs?: number;
}

interface BrokerRecord {
  state: CodexApprovalBrokerState;
  // Resolver/rejecter of the single waiter promise. Cleared once settled so a
  // late resolve/orphan is a no-op (idempotent terminal transition).
  settle: ((outcome: CodexApprovalOutcome) => void) | null;
  fail: ((error: CodexApprovalWaitError) => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Injectable timer seam so tests drive timeouts without real wall-clock. */
export interface CodexApprovalBrokerClock {
  readonly setTimeout: (fn: () => void, ms: number) => ReturnType<
    typeof setTimeout
  >;
  readonly clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
}

const DEFAULT_CLOCK: CodexApprovalBrokerClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle);
  },
};

function isTerminal(state: CodexApprovalBrokerState): boolean {
  return state !== "pending";
}

/**
 * In-memory rendezvous between a blocking Codex approval callback and its
 * out-of-band resolution. One instance per Codex app-server connection. NOT a
 * durable store — Convex (via the handler) is the durable record; the broker is
 * only the live wait coordination, and it dies with the connection.
 */
export class CodexApprovalBroker {
  private readonly records = new Map<string, BrokerRecord>();
  private readonly clock: CodexApprovalBrokerClock;

  constructor(clock: CodexApprovalBrokerClock = DEFAULT_CLOCK) {
    this.clock = clock;
  }

  /** Current state of an approval, or `undefined` if never registered. */
  stateOf(approvalId: string): CodexApprovalBrokerState | undefined {
    return this.records.get(approvalId)?.state;
  }

  /** Snapshot of every still-`pending` approvalId (orphan sweep input). */
  pendingApprovalIds(): readonly string[] {
    const out: string[] = [];
    for (const [id, record] of this.records) {
      if (record.state === "pending") out.push(id);
    }
    return out;
  }

  /**
   * Register a freshly-requested approval and BLOCK until it settles. Called
   * INSIDE the Codex JSON-RPC handler (after the durable row is persisted).
   *
   * Resolves with a {@link CodexApprovalOutcome} when:
   * - an out-of-band {@link resolve} settles it (accept / decline / …), or
   * - the `timeoutMs` elapses → record `expired`, outcome decision `cancel`.
   *
   * Rejects with {@link CodexApprovalWaitError} when {@link orphanAll} fences it
   * (connection lost). Re-registering an already-known id returns its existing
   * waiter (idempotent on the natural JSON-RPC retry path) when still pending,
   * or an already-settled outcome immediately.
   */
  waitForDecision(
    approvalId: string,
    options: WaitForDecisionOptions = {},
  ): Promise<CodexApprovalOutcome> {
    const existing = this.records.get(approvalId);
    if (existing && isTerminal(existing.state)) {
      // Already settled before the wait was (re-)issued — return the recorded
      // outcome rather than blocking forever on a dead record.
      if (existing.state === "orphaned") {
        return Promise.reject(
          new CodexApprovalWaitError(approvalId, "orphaned"),
        );
      }
      return Promise.resolve({
        approvalId,
        state: existing.state,
        decision: decisionForState(existing.state),
      });
    }
    if (existing && existing.settle && existing.fail) {
      // A waiter is already attached (idempotent retry of the same blocking
      // callback). Re-issuing returns a promise tied to the SAME settlement by
      // wrapping the existing record's resolvers — but the simplest correct
      // behavior is to reject duplicate concurrent waits, since Codex issues one
      // blocking callback per approvalId. We keep the first waiter authoritative.
      return Promise.reject(
        new CodexApprovalWaitError(approvalId, "unknown"),
      );
    }

    return new Promise<CodexApprovalOutcome>((resolvePromise, rejectPromise) => {
      const record: BrokerRecord = {
        state: "pending",
        settle: resolvePromise,
        fail: rejectPromise,
        timer: null,
      };
      this.records.set(approvalId, record);

      const timeoutMs = options.timeoutMs;
      if (
        typeof timeoutMs === "number" &&
        Number.isFinite(timeoutMs) &&
        timeoutMs > 0
      ) {
        record.timer = this.clock.setTimeout(() => {
          this.settleInternal(approvalId, "expired", "cancel");
        }, timeoutMs);
      }
    });
  }

  /**
   * OUT-OF-BAND resolution: the human (desktop card / Slack / SMS) approved or
   * denied elsewhere, the host calls this, and the blocking handler's
   * `waitForDecision` settles. Idempotent: resolving an already-terminal record
   * is a no-op (a Slack button can fire twice on retry). Resolving an unknown id
   * registers it terminally so a slightly-late `waitForDecision` still observes
   * the decision (resolve-before-wait race).
   */
  resolve(approvalId: string, decision: CodexApprovalDecision): void {
    this.settleInternal(approvalId, STATE_FOR_DECISION[decision], decision);
  }

  /**
   * Cancel a single pending approval (e.g. the run was interrupted). Settles the
   * record `cancelled` and resolves the wait with `cancel`. No-op if terminal.
   */
  cancel(approvalId: string): void {
    this.settleInternal(approvalId, "cancelled", "cancel");
  }

  /**
   * BOOT / CONNECTION-LOSS fence. Transition every still-`pending` record to
   * `orphaned` and REJECT its waiter with a `CodexApprovalWaitError`. After this
   * the old JSON-RPC ids are dead and MUST NOT be answered — the handler catches
   * the rejection and returns its dead-id fallback WITHOUT answering Codex (the
   * connection is gone anyway). Returns the orphaned ids for the boot sweep that
   * marks the durable Convex rows `orphaned`.
   */
  orphanAll(): readonly string[] {
    const orphaned: string[] = [];
    for (const [approvalId, record] of this.records) {
      if (record.state !== "pending") continue;
      orphaned.push(approvalId);
      if (record.timer !== null) {
        this.clock.clearTimeout(record.timer);
        record.timer = null;
      }
      record.state = "orphaned";
      const fail = record.fail;
      record.settle = null;
      record.fail = null;
      fail?.(new CodexApprovalWaitError(approvalId, "orphaned"));
    }
    return orphaned;
  }

  private settleInternal(
    approvalId: string,
    state: CodexApprovalBrokerState,
    decision: CodexApprovalDecision,
  ): void {
    const record = this.records.get(approvalId);
    if (record === undefined) {
      // Resolve-before-wait (or resolve of a never-seen id): record the terminal
      // state so a subsequent waitForDecision returns it immediately.
      this.records.set(approvalId, {
        state,
        settle: null,
        fail: null,
        timer: null,
      });
      return;
    }
    if (isTerminal(record.state)) {
      // Idempotent: first terminal transition wins; later ones are no-ops.
      return;
    }
    if (record.timer !== null) {
      this.clock.clearTimeout(record.timer);
      record.timer = null;
    }
    record.state = state;
    const settle = record.settle;
    record.settle = null;
    record.fail = null;
    settle?.({ approvalId, state, decision });
  }
}

/** Map a settled state back to the decision the handler should surface. */
function decisionForState(
  state: CodexApprovalBrokerState,
): CodexApprovalDecision {
  switch (state) {
    case "accepted":
      return "accept";
    case "accepted_for_session":
      return "accept_for_session";
    case "declined":
      return "decline";
    case "cancelled":
    case "expired":
    case "orphaned":
    case "pending":
      return "cancel";
  }
}
