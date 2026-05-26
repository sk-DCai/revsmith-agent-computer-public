// Phase 09 — in-memory ApprovalAuditPort for unit tests.
//
// Records every event with idempotency on
// `(orgId, interruptId, eventType)` — the same shape the Convex impl
// is expected to enforce.

import type { ApprovalAuditEvent, ApprovalAuditPort } from "./audit-port.js";

export interface InMemoryApprovalAuditPort extends ApprovalAuditPort {
  events(): ReadonlyArray<ApprovalAuditEvent>;
  count(): number;
}

export function createInMemoryApprovalAuditPort(): InMemoryApprovalAuditPort {
  const seen = new Set<string>();
  const log: ApprovalAuditEvent[] = [];

  function key(event: ApprovalAuditEvent): string {
    return `${event.orgId}|${event.interruptId}|${event.eventType}`;
  }

  return {
    events() {
      return log;
    },
    count() {
      return log.length;
    },
    async record(event: ApprovalAuditEvent): Promise<void> {
      const k = key(event);
      if (seen.has(k)) return;
      seen.add(k);
      log.push(event);
    },
  };
}
