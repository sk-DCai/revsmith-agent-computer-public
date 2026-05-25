import { z } from "zod";

export const CancelReasonSchema = z.enum([
  "user_aborted",
  "timeout",
  "shutdown",
  "tool_error",
  "external",
]);

export type CancelReason = z.infer<typeof CancelReasonSchema>;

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
