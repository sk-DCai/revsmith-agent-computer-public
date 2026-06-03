// `runAgentTurnHost` — the shared Node host adapter PORT INTERFACE + a thin
// composition skeleton. Desktop and server hosts both compose this seam (see
// docs/architecture/agent-durability-inngest-plan-Claude.md §"Host Adapter
// Shape" + §"Phase 4: Shared Node Host Adapter").
//
// SCOPE OF THIS SLICE (Wave 2 Lane B1): the SHAPE only. This defines the typed
// host ports (hotStore / canonicalStore / lease / stepLedger / streamSink /
// runtimeAdapter / tools) and a thin composer that wires them and DELEGATES to
// the existing shared turn loop (`runAgentTurn` in `@revsmith/agent-core`). It
// is NOT the full host extraction (Phase 4 proper) — checkpointing,
// idempotency, lease-renewal cadence, and resume are left as documented stubs.
//
// DEPENDENCY-DIRECTION CONSTRAINT (load-bearing — see .dependency-cruiser.cjs):
//   agent-harness may depend ONLY on { capability-protocol, shared }. It must
//   NOT import `@revsmith/agent-core`. But `agent-core` owns `runAgentTurn`.
//   We therefore CANNOT import `runAgentTurn` / `RunAgentTurnPorts` here.
//   Instead, the turn loop is injected as a generic DELEGATE port
//   (`RunAgentTurnDelegate`) whose signature structurally mirrors
//   `runAgentTurn(input, ports, options)`. The host WRAPPER (in `apps/*`, which
//   is allowed to depend on both agent-core and agent-harness) supplies the
//   real `runAgentTurn` and its concrete `RunAgentTurnPorts` as the delegate +
//   `turnPorts`. This keeps the harness boundary clean while the host adapter
//   still composes the runtime ports and delegates to the existing loop rather
//   than reimplementing it.
//
// The `streamSink`/`runtimeAdapter` host ports map onto the agent-core
// `StreamWriter`/`RunAgentTurnPorts` contracts: the host wrapper builds those
// concrete ports (its `runtimeAdapter` becomes the loop's `StreamWriter`,
// driving the AI SDK `fullStream`; its `streamSink` is fed by the
// `FullStreamNormalizer` -> `StepLedgerPart` sequence — see
// `stream/full-stream-normalizer.ts`).

import type { ToolSet } from "ai";
import { type Result, err } from "neverthrow";
import type { AgentRunId } from "./run-config.js";
import type { StepLedgerPart } from "../stream/step-ledger-part.js";

/** Error the host adapter returns when it does not (or no longer) holds the run lease. */
export interface HostLeaseLostError {
  readonly kind: "lease_lost";
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Host ports — the injected seams the shared host adapter composes.
// ---------------------------------------------------------------------------

/**
 * Hot store — the host-local fast store for in-flight run state (desktop:
 * SQLite; server: a per-run scratch store). Used for the live overlay and
 * crash-local replay BEFORE a checkpoint reaches the canonical store. Opaque
 * here; the concrete host owns the storage engine.
 */
export interface HostHotStore {
  readonly kind: "sqlite" | "memory" | "scratch";
}

/**
 * Canonical store — the durable system of record (Convex). The host adapter
 * checkpoints step boundaries and finalized messages here. Opaque port; the
 * Convex client/mutations are injected by the host wrapper.
 */
export interface HostCanonicalStore {
  readonly kind: "convex";
}

/**
 * Lease port — the Convex run lease (acquire/heartbeat/release + fence). The
 * shared host checks the lease before durable writes and renews it across a
 * long turn. Mirrors the W1 `agentRunLease` module surface; the concrete impl
 * is injected so the harness does not import Convex internals.
 */
export interface HostLease {
  /** Returns true while this host still holds the run lease (holder+epoch). */
  isHeld(): Promise<boolean>;
  /** Renew the lease mid-turn. */
  heartbeat(): Promise<Result<void, HostLeaseLostError>>;
  /** Release the lease at turn end (success or handoff). */
  release(): Promise<void>;
}

/**
 * Step-ledger port — idempotent durable writes of ordered step parts and step
 * boundaries (Convex `agentRunSteps` / `agentRunStepParts`). The host adapter
 * feeds the `FullStreamNormalizer` output here. Writes are idempotent by the
 * part's `(stepSeq, partSeq)` natural key (or `(toolCallId, kind)` for tool
 * parts), so a mid-step replay collapses onto existing rows.
 */
export interface HostStepLedger {
  appendStepParts(
    parts: readonly StepLedgerPart[],
  ): Promise<Result<void, { kind: "ledger_write_failed"; message: string }>>;
  /** Resume cursor: the last durably FINISHED stepSeq, or null for a fresh run. */
  getResumeStepSeq(): Promise<number | null>;
}

/**
 * Stream sink — host-specific live transport for the normalized event stream
 * (desktop: agent-host IPC; server: a relay). The host adapter pushes each
 * normalized `StepLedgerPart` here for the live overlay, independently of the
 * durable `stepLedger` write. Transport is host-owned; this is the ONLY
 * delivery seam (host-specific code must not duplicate ledger semantics).
 */
export interface HostStreamSink {
  emit(part: StepLedgerPart): void;
}

/** The runtime the host drives. */
export type HostRuntimeAdapterKind = "ai-sdk" | "codex";

/**
 * Codex app-server runtime placement/configuration. This is host-owned process
 * config only; provider auth and durable approval persistence are intentionally
 * separate seams wired by the host.
 */
export interface HostCodexRuntimeAdapterConfig {
  /** Codex model id to request when the turn input does not force one. */
  readonly modelId?: string;
  /** Working directory for the spawned Codex process; server-host should keep this sandbox-scoped. */
  readonly cwd?: string;
  /** Path to the pinned Codex CLI binary in the runner image. */
  readonly codexPath?: string;
  /** Isolated process environment, for example a scoped CODEX_HOME. */
  readonly env?: Readonly<Record<string, string>>;
  /** Blocking approval wait timeout before the broker returns the safe cancel decision. */
  readonly approvalTimeoutMs?: number;
}

/**
 * Runtime adapter port — selects the model runtime the host drives (AI SDK
 * `ToolLoopAgent`/`DurableAgent`, or Codex app-server). The host wrapper turns
 * this into the agent-core `StreamWriter` that runs the AI SDK `fullStream`;
 * the `FullStreamNormalizer` consumes that `fullStream`. Sandbox configuration
 * is host-specific and rides here.
 */
export interface HostRuntimeAdapter<TTools extends ToolSet = ToolSet> {
  readonly kind: HostRuntimeAdapterKind;
  /** Tools available to this run; host-specific availability (e.g. desktop file tools). */
  readonly tools: TTools;
  /** Present only when `kind === "codex"`. */
  readonly codex?: HostCodexRuntimeAdapterConfig;
}

/**
 * Turn-loop delegate — the injected `runAgentTurn`. Generic over the turn
 * input/ports/result/error so the harness does NOT depend on agent-core's
 * concrete types. The host wrapper passes the real `runAgentTurn` (whose
 * signature is `(input, ports, options) => Promise<Result<result, error>>`).
 */
export type RunAgentTurnDelegate<
  TTurnInput,
  TTurnPorts,
  TTurnResult,
  TTurnError,
  TTurnOptions = unknown,
> = (
  input: TTurnInput,
  ports: TTurnPorts,
  options?: TTurnOptions,
) => Promise<Result<TTurnResult, TTurnError>>;

// ---------------------------------------------------------------------------
// Host adapter input — the `runAgentTurnHost({ ... })` argument bag.
// ---------------------------------------------------------------------------

/**
 * The neutral host-adapter argument bag sketched in the durability plan:
 *
 *   runAgentTurnHost({ hotStore, canonicalStore, lease, stepLedger,
 *                      streamSink, runtimeAdapter, tools })
 *
 * Plus the injected turn-loop delegate + its concrete ports/input (the host
 * wrapper supplies those because the harness cannot name agent-core's types).
 * Generic over the turn-loop types so the wrapper binds the real `runAgentTurn`
 * without the harness importing agent-core.
 */
export interface RunAgentTurnHostInput<
  TTurnInput,
  TTurnPorts,
  TTurnResult,
  TTurnError,
  TTurnOptions = unknown,
  TTools extends ToolSet = ToolSet,
> {
  /** Stable run id correlating the host adapter, lease, and step ledger. */
  readonly agentRunId: AgentRunId;
  // --- the durability-plan host ports ---
  readonly hotStore: HostHotStore;
  readonly canonicalStore: HostCanonicalStore;
  readonly lease: HostLease;
  readonly stepLedger: HostStepLedger;
  readonly streamSink: HostStreamSink;
  readonly runtimeAdapter: HostRuntimeAdapter<TTools>;
  readonly tools: TTools;
  // --- injected shared turn loop (delegated, not reimplemented) ---
  /** The real `runAgentTurn` from `@revsmith/agent-core`, injected by the host wrapper. */
  readonly runTurn: RunAgentTurnDelegate<
    TTurnInput,
    TTurnPorts,
    TTurnResult,
    TTurnError,
    TTurnOptions
  >;
  /** The turn-loop input payload (`RunAgentTurnInput`) the wrapper assembled. */
  readonly turnInput: TTurnInput;
  /** The concrete `RunAgentTurnPorts` the wrapper built (stream/projection/etc). */
  readonly turnPorts: TTurnPorts;
  /** Optional turn-loop knobs (`RunAgentTurnOptions`). */
  readonly turnOptions?: TTurnOptions;
}

// ---------------------------------------------------------------------------
// Composition skeleton — wires the host ports, checks the lease, delegates to
// the injected turn loop, releases the lease. NOT the full Phase 4 body.
// ---------------------------------------------------------------------------

/**
 * Compose the shared host ports and delegate to the injected `runAgentTurn`.
 *
 * SKELETON (Wave 2 Lane B1): this is the wiring seam, not the full host runner.
 * It demonstrates that the host ports compose around the EXISTING turn loop
 * without reimplementing it:
 *
 *   1. Lease gate — refuse to run if this host does not hold the run lease.
 *   2. Delegate the turn to the injected `runTurn` (agent-core's `runAgentTurn`).
 *   3. Release the lease.
 *
 * Left as documented STUBS for the Phase 4 full extraction:
 *   - checkpoint cadence + resume-from-`getResumeStepSeq()` replay;
 *   - feeding the `FullStreamNormalizer` output into `stepLedger.appendStepParts`
 *     and `streamSink.emit` (the turn loop's `StreamWriter` owns the AI SDK
 *     `fullStream`; the host wrapper bridges it through the normalizer — this
 *     skeleton does not yet own that bridge);
 *   - mid-turn lease heartbeat;
 *   - idempotency-key derivation for projection/billing writes.
 *
 * The host ports are accepted (and lightly exercised: lease gate + release) so
 * the seam type-checks end-to-end and both hosts can implement it identically.
 */
export async function runAgentTurnHost<
  TTurnInput,
  TTurnPorts,
  TTurnResult,
  TTurnError,
  TTurnOptions = unknown,
  TTools extends ToolSet = ToolSet,
>(
  input: RunAgentTurnHostInput<
    TTurnInput,
    TTurnPorts,
    TTurnResult,
    TTurnError,
    TTurnOptions,
    TTools
  >,
): Promise<Result<TTurnResult, TTurnError | HostLeaseLostError>> {
  // 1. Lease gate. A failover host that lost the lease must not run the turn.
  const held = await input.lease.isHeld();
  if (!held) {
    return err<TTurnResult, TTurnError | HostLeaseLostError>({
      kind: "lease_lost",
      message: `host does not hold the lease for run ${input.agentRunId}`,
    });
  }

  try {
    // 2. Delegate to the EXISTING shared turn loop. The host adapter does NOT
    //    reimplement the loop — it composes the ports around it.
    const result = await input.runTurn(
      input.turnInput,
      input.turnPorts,
      input.turnOptions,
    );
    return result as Result<TTurnResult, TTurnError | HostLeaseLostError>;
  } finally {
    // 3. Release the lease on the way out (success or failure).
    await input.lease.release();
  }
}
