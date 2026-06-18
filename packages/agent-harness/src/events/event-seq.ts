// Monotonic per-agentRunId sequence allocator and deterministic idempotency
// key helper.

import type { LocalEventLedger } from "./local-event-ledger.js";
import type { AgentRunId } from "../runtime/run-config.js";
import type { AgentRunEventType } from "./event-types.js";

export interface SeqAllocator {
  next(agentRunId: AgentRunId): Promise<number>;
  peek(agentRunId: AgentRunId): Promise<number>;
}

export function createInMemorySeqAllocator(): SeqAllocator {
  const counters = new Map<AgentRunId, number>();

  return {
    async next(agentRunId: AgentRunId): Promise<number> {
      const current = counters.get(agentRunId) ?? 0;
      const nextSeq = current + 1;
      counters.set(agentRunId, nextSeq);
      return nextSeq;
    },
    async peek(agentRunId: AgentRunId): Promise<number> {
      return counters.get(agentRunId) ?? 0;
    },
  };
}

/**
 * A `(agentRunId, seq)` allocator that stays consistent with a SHARED,
 * PERSISTENT ledger — the configuration the desktop agent-host actually runs.
 *
 * The bare in-memory allocator starts every run's counter at 0 and never reads
 * the ledger, so any allocator constructed AFTER rows already exist for an
 * `agentRunId` (the per-`executeTool` allocator that runs after `run.started`
 * is persisted, a second turn reusing the same run id, a restart) collides on
 * `PRIMARY KEY (agent_run_id, seq)` and the tool fails with
 * "duplicate (agent_run_id, seq)". That broke ALL tool use on the desktop.
 *
 * This allocator derives each seq as `max(inMemoryNext, ledgerHead + 1)`:
 *   - It seeds (and keeps re-checking) the ledger's persisted `MAX(seq)`, so it
 *     never hands out a seq that already exists — even when several allocators
 *     for the same run interleave, or a prior turn left rows behind.
 *   - It also advances its own in-memory counter, so a burst of `next()` calls
 *     that out-races the ledger's `append` commits still returns strictly
 *     increasing values.
 * The `head()` read is one cheap indexed `MAX(seq)` lookup per event, which is
 * acceptable for the desktop's serial, low-throughput run path.
 */
export function createLedgerSeededSeqAllocator(
  ledger: LocalEventLedger,
): SeqAllocator {
  const counters = new Map<AgentRunId, number>();

  async function highWaterMark(agentRunId: AgentRunId): Promise<number> {
    const head = await ledger.head(agentRunId);
    const persisted = head.seq;
    const inMemory = counters.get(agentRunId) ?? 0;
    return persisted > inMemory ? persisted : inMemory;
  }

  return {
    async next(agentRunId: AgentRunId): Promise<number> {
      const nextSeq = (await highWaterMark(agentRunId)) + 1;
      counters.set(agentRunId, nextSeq);
      return nextSeq;
    },
    async peek(agentRunId: AgentRunId): Promise<number> {
      return highWaterMark(agentRunId);
    },
  };
}

export interface EventIdempotencyKeyInput {
  readonly agentRunId: AgentRunId;
  readonly seq: number;
  readonly type: AgentRunEventType;
}

// `(agentRunId, seq, type)` uniquely identifies a logical event within a run
// because `seq` is monotonic per-run and `type` distinguishes events that
// might share a `seq` only across separate runs. We expose this as a stable
// deterministic key so projection workers can dedupe at the destination
// without holding distributed locks.
export function eventIdempotencyKey(input: EventIdempotencyKeyInput): string {
  return `${input.agentRunId}:${input.seq}:${input.type}`;
}
