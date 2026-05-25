// Monotonic per-agentRunId sequence allocator and deterministic idempotency
// key helper. Phase 04 ships an in-memory allocator only; Phase 05 will back
// it with SQLite while preserving this interface.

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
