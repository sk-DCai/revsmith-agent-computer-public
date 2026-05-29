// Legacy stream emitter — agent-harness canonical home (Phase 16 M1, re-home).
//
// Moved from `packages/tool-runtime/src/stream.ts` per
// `docs/contracts/deletion-inventory.md` row 21 ("Harness owns generic
// execution, runner, stream, registry, and result normalization"). The old
// `packages/tool-runtime/src/stream.ts` is intentionally left in place for the
// surviving `@revsmith/tools-bootstrap` consumers; it is deleted in M2. There
// is no re-export shim between the two copies because `tool-runtime ->
// agent-harness` would form a dependency cycle (agent-harness already depends
// on tool-runtime + tool-types). The duplication is transitional and resolved
// by M2's deletion of tool-runtime.

import type { StreamEvent } from "./types.js";

export interface StreamEmitter {
  emit(event: StreamEvent): void | Promise<void>;
}

export type EmitFn = (event: StreamEvent) => Promise<void>;

export function buildEmit(emitter: StreamEmitter): EmitFn {
  return async (event: StreamEvent) => {
    await emitter.emit(event);
  };
}

export class CollectingEmitter implements StreamEmitter {
  readonly events: StreamEvent[] = [];
  emit(event: StreamEvent): void {
    this.events.push(event);
  }
}
