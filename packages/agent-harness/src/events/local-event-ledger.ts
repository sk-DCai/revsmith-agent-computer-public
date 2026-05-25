// LocalEventLedger interface + in-memory reference implementation.
//
// DP-04-c (LOCKED): persistence is an injected interface; this chunk ships
// only the in-memory impl. Phase 05 will add a SQLite-backed implementation
// against the same shape. No storage backend is imported here.

import { type Result, err, ok } from "neverthrow";
import { type HarnessError } from "../runtime/errors.js";
import type { AgentRunId } from "../runtime/run-config.js";
import { type AgentRunEvent, AgentRunEventSchema } from "./event-envelope.js";

export interface AppendedEvent {
  readonly event: AgentRunEvent;
}

export interface LedgerReadRange {
  readonly agentRunId: AgentRunId;
  readonly fromSeq?: number;
  readonly toSeq?: number;
  readonly limit?: number;
}

export interface LocalEventLedger {
  append(event: AgentRunEvent): Promise<Result<AppendedEvent, HarnessError>>;
  read(range: LedgerReadRange): AsyncIterable<AgentRunEvent>;
  head(agentRunId: AgentRunId): Promise<{ seq: number }>;
}

function insertInSeqOrder(
  list: readonly AgentRunEvent[],
  event: AgentRunEvent,
): readonly AgentRunEvent[] {
  // Insert preserving immutability; locate the first existing event whose seq
  // exceeds the new one and splice in front of it.
  let insertAt = list.length;
  for (let i = 0; i < list.length; i += 1) {
    const existing = list[i];
    if (existing !== undefined && existing.seq > event.seq) {
      insertAt = i;
      break;
    }
  }
  return [...list.slice(0, insertAt), event, ...list.slice(insertAt)];
}

function validationErrorFromIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): HarnessError {
  const first = issues[0];
  return {
    kind: "validation_error",
    path: first
      ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
      : [],
    message: first ? first.message : "invalid agent run event",
  };
}

export function createInMemoryEventLedger(): LocalEventLedger {
  const byRun = new Map<AgentRunId, readonly AgentRunEvent[]>();

  return {
    async append(
      event: AgentRunEvent,
    ): Promise<Result<AppendedEvent, HarnessError>> {
      const parsed = AgentRunEventSchema.safeParse(event);
      if (!parsed.success) {
        return err(validationErrorFromIssues(parsed.error.issues));
      }
      const validated = parsed.data;
      const list = byRun.get(validated.agentRunId) ?? [];
      const updated = insertInSeqOrder(list, validated);
      byRun.set(validated.agentRunId, updated);
      return ok({ event: validated });
    },

    read(range: LedgerReadRange): AsyncIterable<AgentRunEvent> {
      const list = byRun.get(range.agentRunId) ?? [];
      const fromSeq = range.fromSeq ?? Number.NEGATIVE_INFINITY;
      const toSeq = range.toSeq ?? Number.POSITIVE_INFINITY;
      const limit = range.limit ?? Number.POSITIVE_INFINITY;
      const filtered: AgentRunEvent[] = [];
      for (const event of list) {
        if (event.seq < fromSeq) continue;
        if (event.seq > toSeq) break;
        filtered.push(event);
        if (filtered.length >= limit) break;
      }
      // Materialize into an async iterable that yields a snapshot - downstream
      // callers don't observe later appends, matching local-ledger semantics.
      return {
        async *[Symbol.asyncIterator](): AsyncGenerator<AgentRunEvent> {
          for (const ev of filtered) {
            yield ev;
          }
        },
      };
    },

    async head(agentRunId: AgentRunId): Promise<{ seq: number }> {
      const list = byRun.get(agentRunId) ?? [];
      let max = 0;
      for (const ev of list) {
        if (ev.seq > max) max = ev.seq;
      }
      return { seq: max };
    },
  };
}
