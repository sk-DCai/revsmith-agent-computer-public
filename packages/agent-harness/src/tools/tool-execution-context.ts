// ToolExecutionContext: the live boundary passed to every tool adapter.
//
// This is a TS-only interface. Several fields carry stateful objects whose
// methods cannot round-trip through a Zod schema (the cancellation token, the
// ledger, the VFS backend, the result-ref store). For shapes that need to
// cross IPC, build a separate dehydrated DTO at the boundary.

import type { AgentRunEventSource } from "../events/event-envelope.js";
import type { SeqAllocator } from "../events/event-seq.js";
import type { LocalEventLedger } from "../events/local-event-ledger.js";
import type { CancellationToken } from "../runtime/cancellation.js";
import type {
  AgentRunId,
  AgentThreadId,
} from "../runtime/run-config.js";
import type { ResultRefStore } from "../vfs/result-ref-types.js";
import type { VfsBackend } from "../vfs/protocol.js";

export interface ToolExecutionContextActor {
  readonly id: string;
  readonly orgId?: string;
}

export interface ToolExecutionContext {
  readonly agentRunId: AgentRunId;
  readonly agentThreadId: AgentThreadId;
  readonly seq: number;
  readonly toolCallId: string;
  readonly cancellation: CancellationToken;
  readonly ledger: LocalEventLedger;
  readonly allocator: SeqAllocator;
  readonly vfs: VfsBackend;
  readonly resultRefStore: ResultRefStore;
  readonly actor: ToolExecutionContextActor;
  readonly source: AgentRunEventSource;
}
