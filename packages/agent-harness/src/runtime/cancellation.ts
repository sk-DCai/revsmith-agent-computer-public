// `CancelReasonSchema` / `CancelReason` are now canonically declared in the
// zod-only `@revsmith/capability-protocol` leaf (W1b-L5 boundary move) so the
// `AgentRunEvent` `run.cancelled` payload can reference them without dragging
// the harness barrel. Re-exported here so the harness importers of
// `runtime/cancellation.js` keep their existing paths. The `CancellationToken`
// interface + `createCancellationToken` runtime factory stay here (runtime
// concern, not a zod value).
import type { CancelReason } from "@revsmith/capability-protocol";

export {
  type CancelReason,
  CancelReasonSchema,
} from "@revsmith/capability-protocol";

export interface CancellationToken {
  readonly signal: AbortSignal;
  isCancelled(): boolean;
  reason(): CancelReason | undefined;
  cancel(reason: CancelReason): void;
  onCancel(handler: (reason: CancelReason) => void): () => void;
}

export function createCancellationToken(): CancellationToken {
  const controller = new AbortController();
  const handlers = new Set<(reason: CancelReason) => void>();
  let cancelled = false;
  let currentReason: CancelReason | undefined;

  return {
    signal: controller.signal,
    isCancelled(): boolean {
      return cancelled;
    },
    reason(): CancelReason | undefined {
      return currentReason;
    },
    cancel(reason: CancelReason): void {
      if (cancelled) {
        return;
      }
      cancelled = true;
      currentReason = reason;
      controller.abort();
      for (const handler of handlers) {
        handler(reason);
      }
    },
    onCancel(handler: (reason: CancelReason) => void): () => void {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
  };
}
