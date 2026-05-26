// Phase 09: replace with Convex billing/credits-backed meter
//
// Phase 08 Chunk 8: in-memory test impl of `BillingMeteringPort`
// (DP-08-f).
//
// This meter never denies a tool call (`beforeToolCall` always
// returns `{allow: true}`) — Phase 08 ships counters only. The
// counters are kept per-org so multi-tenant tests can assert
// isolation. Idempotency is enforced by tracking
// `${method}:${runId}:${eventId}` in a per-method `Set`; a repeat
// call with the same key is a no-op (and does not increment).
//
// Inputs are boundary-parsed with the Zod schemas in `billing-types.ts`
// (or the extended `AfterToolCallInputSchema` for `afterToolCall`).
// Parse failures throw — matching the strict pattern used in
// `handlePromotionRequest` — so misuse surfaces in tests rather than
// silently dropping data.

import {
  AfterToolCallInputSchema,
  type AfterToolCallInput,
  type BillingMeteringPort,
} from "./billing-metering-port.js";
import type { BillingDecision } from "./billing-decision.js";
import {
  ModelUsageInputSchema,
  ToolCallBillingInputSchema,
  type ModelUsageInput,
  type ToolCallBillingInput,
} from "./billing-types.js";

/** Read-only snapshot of the counters maintained for one orgId. */
export interface BillingSnapshot {
  readonly orgId: string;
  readonly toolCallsStarted: number;
  readonly toolCallsCompleted: number;
  readonly toolCallsSucceeded: number;
  readonly toolCallsFailed: number;
  readonly totalToolDurationMs: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalModelDurationMs: number;
}

/**
 * The factory's return type. Extends `BillingMeteringPort` with typed
 * read-only accessors over the in-process counters so tests can
 * assert behavior without poking at internals.
 */
export interface InMemoryBillingMeter extends BillingMeteringPort {
  /** Counters for a single org, or `null` if the org has no recorded events. */
  snapshot(orgId: string): BillingSnapshot | null;
  /** Snapshot of every org seen so far, keyed by `orgId`. */
  snapshotAll(): ReadonlyMap<string, BillingSnapshot>;
}

interface MutableCounters {
  toolCallsStarted: number;
  toolCallsCompleted: number;
  toolCallsSucceeded: number;
  toolCallsFailed: number;
  totalToolDurationMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalModelDurationMs: number;
}

function emptyCounters(): MutableCounters {
  return {
    toolCallsStarted: 0,
    toolCallsCompleted: 0,
    toolCallsSucceeded: 0,
    toolCallsFailed: 0,
    totalToolDurationMs: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalModelDurationMs: 0,
  };
}

function freezeSnapshot(
  orgId: string,
  counters: MutableCounters,
): BillingSnapshot {
  return {
    orgId,
    toolCallsStarted: counters.toolCallsStarted,
    toolCallsCompleted: counters.toolCallsCompleted,
    toolCallsSucceeded: counters.toolCallsSucceeded,
    toolCallsFailed: counters.toolCallsFailed,
    totalToolDurationMs: counters.totalToolDurationMs,
    totalInputTokens: counters.totalInputTokens,
    totalOutputTokens: counters.totalOutputTokens,
    totalModelDurationMs: counters.totalModelDurationMs,
  };
}

function describeParseError(
  method: "beforeToolCall" | "afterToolCall" | "recordModelUsage",
  issue: { message: string; path: ReadonlyArray<PropertyKey> } | undefined,
): string {
  if (!issue) {
    return `invalid ${method} input`;
  }
  const path = issue.path.map((segment) => String(segment)).join(".");
  return path.length > 0
    ? `invalid ${method} input at '${path}': ${issue.message}`
    : `invalid ${method} input: ${issue.message}`;
}

// Soft cap on the per-method dedup sets. This is an in-memory test
// impl (Section 9 marker: replaced by a Convex billing-credits-backed
// meter in Phase 09), so we don't need an LRU; we just clear the set
// when it grows past the cap to bound memory in long-lived test
// processes or local dev sessions. The Phase 09 durable meter MUST
// NOT inherit this unbounded-Set pattern.
const DEDUP_SOFT_CAP = 50_000;

export function createInMemoryBillingMeter(): InMemoryBillingMeter {
  const counters = new Map<string, MutableCounters>();
  // Per-method seen sets keyed on `${runId}:${eventId}` so a duplicate
  // call with the same `(runId, eventId)` for the same method is
  // dropped silently. Different methods may legally share an
  // `eventId` (e.g. the caller might reuse the same id across
  // before/after) — we track them independently.
  const seenBefore = new Set<string>();
  const seenAfter = new Set<string>();
  const seenUsage = new Set<string>();

  function getCounters(orgId: string): MutableCounters {
    let entry = counters.get(orgId);
    if (entry === undefined) {
      entry = emptyCounters();
      counters.set(orgId, entry);
    }
    return entry;
  }

  function dedupKey(input: { runId: string; eventId: string }): string {
    return `${input.runId}:${input.eventId}`;
  }

  function rememberSeen(set: Set<string>, key: string): void {
    if (set.size >= DEDUP_SOFT_CAP) {
      set.clear();
    }
    set.add(key);
  }

  return {
    async beforeToolCall(
      raw: ToolCallBillingInput,
    ): Promise<BillingDecision> {
      const parsed = ToolCallBillingInputSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          describeParseError("beforeToolCall", parsed.error.issues[0]),
        );
      }
      const key = dedupKey(parsed.data);
      if (seenBefore.has(key)) {
        // Idempotent replay: same decision, no counter change.
        return { allow: true };
      }
      rememberSeen(seenBefore, key);
      const c = getCounters(parsed.data.orgId);
      c.toolCallsStarted += 1;
      return { allow: true };
    },

    async afterToolCall(raw: AfterToolCallInput): Promise<void> {
      const parsed = AfterToolCallInputSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          describeParseError("afterToolCall", parsed.error.issues[0]),
        );
      }
      const key = dedupKey(parsed.data);
      if (seenAfter.has(key)) {
        return;
      }
      rememberSeen(seenAfter, key);
      const c = getCounters(parsed.data.orgId);
      c.toolCallsCompleted += 1;
      c.totalToolDurationMs += parsed.data.actualDurationMs;
      if (parsed.data.success) {
        c.toolCallsSucceeded += 1;
      } else {
        c.toolCallsFailed += 1;
      }
    },

    async recordModelUsage(raw: ModelUsageInput): Promise<void> {
      const parsed = ModelUsageInputSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          describeParseError("recordModelUsage", parsed.error.issues[0]),
        );
      }
      const key = dedupKey(parsed.data);
      if (seenUsage.has(key)) {
        return;
      }
      rememberSeen(seenUsage, key);
      const c = getCounters(parsed.data.orgId);
      c.totalInputTokens += parsed.data.inputTokens;
      c.totalOutputTokens += parsed.data.outputTokens;
      c.totalModelDurationMs += parsed.data.durationMs;
    },

    snapshot(orgId: string): BillingSnapshot | null {
      const entry = counters.get(orgId);
      if (entry === undefined) {
        return null;
      }
      return freezeSnapshot(orgId, entry);
    },

    snapshotAll(): ReadonlyMap<string, BillingSnapshot> {
      const out = new Map<string, BillingSnapshot>();
      for (const [orgId, entry] of counters) {
        out.set(orgId, freezeSnapshot(orgId, entry));
      }
      return out;
    },
  };
}
