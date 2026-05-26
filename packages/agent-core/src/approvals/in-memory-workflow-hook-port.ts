// Phase 09 — in-memory WorkflowHookPort.
//
// Mints opaque hook tokens, records create/resume calls, and enforces
// "resume only existing tokens" so tests catch boundary mistakes
// without standing up a Workflow runtime.

import { HookTokenSchema, type HookToken } from "@revsmith/agent-harness";
import type {
  WorkflowHookCreateRequest,
  WorkflowHookCreateResult,
  WorkflowHookPort,
  WorkflowHookResumeRequest,
  WorkflowHookResumeResult,
} from "./workflow-hook-port.js";

interface CreatedHook {
  readonly orgId: string;
  readonly kind: WorkflowHookCreateRequest["kind"];
  readonly interruptId: string;
  readonly payload: unknown;
  resumed: boolean;
}

export interface InMemoryWorkflowHookPort extends WorkflowHookPort {
  /** Inspect the recorded create call for a given hookToken. */
  inspect(hookToken: HookToken): CreatedHook | undefined;
  /** Snapshot of every create call, in order. */
  creates(): ReadonlyArray<{
    readonly hookToken: HookToken;
    readonly request: WorkflowHookCreateRequest;
  }>;
  resumes(): ReadonlyArray<WorkflowHookResumeRequest>;
  /** Count of vendor `resume` calls (including duplicates). */
  resumeCallCount(): number;
}

export interface CreateInMemoryWorkflowHookPortOptions {
  readonly mintToken?: () => string;
  readonly resumeShouldThrow?: () => boolean;
}

export function createInMemoryWorkflowHookPort(
  options: CreateInMemoryWorkflowHookPortOptions = {},
): InMemoryWorkflowHookPort {
  const created = new Map<HookToken, CreatedHook>();
  const createLog: Array<{
    hookToken: HookToken;
    request: WorkflowHookCreateRequest;
  }> = [];
  const resumeLog: WorkflowHookResumeRequest[] = [];
  const durableResumeKeys = new Set<string>();
  let resumeCalls = 0;
  let seq = 0;
  const mintToken =
    options.mintToken ??
    (() => {
      seq += 1;
      return `mem_hook_${seq}`;
    });

  return {
    inspect(hookToken) {
      return created.get(hookToken);
    },
    creates() {
      return createLog;
    },
    resumes() {
      return resumeLog;
    },
    resumeCallCount() {
      return resumeCalls;
    },

    async create(
      request: WorkflowHookCreateRequest,
    ): Promise<WorkflowHookCreateResult> {
      const hookToken = HookTokenSchema.parse(mintToken());
      created.set(hookToken, {
        orgId: request.orgId,
        kind: request.kind,
        interruptId: request.interruptId,
        payload: request.payload,
        resumed: false,
      });
      createLog.push({ hookToken, request });
      return { hookToken, interruptId: request.interruptId };
    },

    async resume(
      request: WorkflowHookResumeRequest,
    ): Promise<WorkflowHookResumeResult> {
      resumeLog.push(request);
      const durableKey = `${request.hookToken}|${request.idempotencyKey}`;
      if (durableResumeKeys.has(durableKey)) {
        return { resumed: false };
      }
      if (options.resumeShouldThrow !== undefined && options.resumeShouldThrow()) {
        throw new Error("synthetic_vendor_error");
      }
      const row = created.get(request.hookToken);
      if (row === undefined) {
        // Mirror the vendor: an unknown token is a no-op false.
        return { resumed: false };
      }
      resumeCalls += 1;
      if (row.resumed) {
        return { resumed: false };
      }
      row.resumed = true;
      durableResumeKeys.add(durableKey);
      return { resumed: true };
    },
  };
}
