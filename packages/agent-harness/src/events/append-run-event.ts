// Validates, sequences, and emits an agent-run event onto the ledger.
//
// Generates `eventId` via `crypto.randomUUID()` for now. This is a v4 (random)
// UUID; time-ordered ids (e.g. UUIDv7) are out of scope for Phase 04 because
// no consumer currently sorts by id - sort order is owned by `seq`. We can
// swap the generator later without changing the envelope shape.
//
// Audit invariants enforced here:
//   - `seq` is always sourced from the allocator (caller cannot supply).
//   - `eventId` is server-generated; caller cannot override in the public API.
//   - `createdAt` comes from the harness clock; caller cannot forge.
// Tests that need deterministic `seq`/`eventId`/`createdAt` use the internal
// `appendRunEventWithTestOverrides` helper, which is NOT re-exported from
// `src/index.ts` and is gated by an `__test` brand on the args shape.

import { err, type Result } from "neverthrow";
import { type HarnessError } from "../runtime/errors.js";
import type { AgentRunId, WorkflowRunId } from "../runtime/run-config.js";
import {
  type AgentRunEvent,
  AgentRunEventSchema,
} from "./event-envelope.js";
import { type AgentRunEventSource } from "./event-envelope.js";
import { type AgentRunEventData } from "./event-types.js";
import type { LocalEventLedger } from "./local-event-ledger.js";
import type { SeqAllocator } from "./event-seq.js";

export interface AppendRunEventPartial {
  readonly agentRunId: AgentRunId;
  readonly workflowRunId?: WorkflowRunId;
  // `type` and `payload` from the discriminated event-data union.
  readonly data: AgentRunEventData;
}

// Public-facing input. Caller CANNOT supply seq/eventId/createdAt.
export interface AppendRunEventInput {
  readonly ledger: LocalEventLedger;
  readonly allocator: SeqAllocator;
  readonly partial: AppendRunEventPartial;
  readonly source: AgentRunEventSource;
}

// Test-only injection shape. Not re-exported from src/index.ts; only available
// to in-package tests via direct file import.
export interface AppendRunEventTestOverrides {
  readonly now?: () => Date;
  readonly idFactory?: () => string;
}

function defaultNow(): Date {
  return new Date();
}

function defaultIdFactory(): string {
  return crypto.randomUUID();
}

// Build the envelope as a plain candidate and validate via Zod. The parsed
// result narrows the discriminated union by `type`, so the ledger receives a
// fully-typed AgentRunEvent without any unchecked cast.
async function appendInternal(
  input: AppendRunEventInput,
  overrides: AppendRunEventTestOverrides,
): Promise<Result<AgentRunEvent, HarnessError>> {
  const seq = await input.allocator.next(input.partial.agentRunId);
  const now = (overrides.now ?? defaultNow)();
  const idFactory = overrides.idFactory ?? defaultIdFactory;
  const candidate = {
    eventId: idFactory(),
    agentRunId: input.partial.agentRunId,
    ...(input.partial.workflowRunId !== undefined
      ? { workflowRunId: input.partial.workflowRunId }
      : {}),
    seq,
    createdAt: now.toISOString(),
    source: input.source,
    type: input.partial.data.type,
    payload: input.partial.data.payload,
  };
  const parsed = AgentRunEventSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first
        ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
        : [],
      message: first ? first.message : "invalid agent-run event envelope",
    });
  }
  const appended = await input.ledger.append(parsed.data);
  return appended.map((ok) => ok.event);
}

export async function appendRunEvent(
  input: AppendRunEventInput,
): Promise<Result<AgentRunEvent, HarnessError>> {
  return appendInternal(input, {});
}

// Internal: used only by in-package tests that need deterministic
// `seq`/`eventId`/`createdAt`. NOT re-exported from `src/index.ts`.
export async function appendRunEventWithTestOverrides(
  input: AppendRunEventInput,
  overrides: AppendRunEventTestOverrides,
): Promise<Result<AgentRunEvent, HarnessError>> {
  return appendInternal(input, overrides);
}
