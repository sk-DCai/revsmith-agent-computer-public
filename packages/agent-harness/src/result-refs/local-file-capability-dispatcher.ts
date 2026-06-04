// Runtime-neutral local-file capability dispatcher for the result-ref read
// surface.
//
// Ported 1:1 from `apps/web/src/workflows/_lib/tools/localFile.ts`
// (Phase 16 Owner 1 cutover). The enqueue/poll/scrub loop against the Convex
// capability-request endpoints is unchanged; the two `_lib`-only couplings are
// removed so this file stays inside the agent-harness dependency envelope
// (`workflow`, `ai`, `zod`, `shared`, `capability-protocol`):
//
//   1. The `getStepMetadata` import from `workflow` is dropped. In the original
//      file it was only consulted by the default idempotency-key builder via
//      `currentStepId()`; outside a Vercel Workflow step (the `apps/web` Next
//      route is never inside one) `getStepMetadata()` throws and
//      `currentStepId()` returns `null`, so the route ALWAYS fell back to the
//      `idFactory`-based key. Dropping the call preserves the route's behavior
//      exactly while keeping this surface free of `workflow`.
//   2. The `convexCall` `"use step"` default is dropped; `convexCallImpl` is now
//      required. The result-refs route injects its HMAC-signing fetch.
//
// Behavior-preserving only — no authorization hardening (that is Phase 17).

import type { LocalFileBridgeMethod } from "@revsmith/shared/desktop";

import { makeCodedError } from "./local-file-read.js";

export const LOCAL_FILE_CAPABILITY_KIND = "file_operations" as const;

/**
 * Context required to enqueue a local-file capability request: which org /
 * employee / conversation it belongs to and which desktop node + workspace
 * grant should service it.
 */
export interface LocalFileCapabilityContext {
  orgId: string;
  employeeId: string;
  conversationId: string;
  taskId?: string;
  nodeId: string;
  workspaceGrantId: string;
}

export interface LocalFileBridgeDispatch {
  method: LocalFileBridgeMethod;
  params: Record<string, unknown>;
}

export interface LocalFileCapabilityDispatcher {
  dispatch(input: LocalFileBridgeDispatch): Promise<unknown>;
}

/**
 * HMAC-signed POST to a Convex `/api/agent-runtime/*` endpoint. The result-refs route
 * supplies its app-side bridge fetch; this surface never owns the transport.
 */
export type AgentRuntimeConvexCall = <T>(path: string, body: unknown) => Promise<T>;

export interface LocalFileCapabilityDispatcherOptions {
  ctx: LocalFileCapabilityContext;
  convexCallImpl: AgentRuntimeConvexCall;
  enqueuePath?: string;
  getPath?: string;
  requestTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  idFactory?: () => string;
  idempotencyKey?: (input: LocalFileBridgeDispatch & { sequence: number }) => string;
}

type CapabilityRequestStatus =
  | "pending"
  | "in_flight"
  | "completed"
  | "failed"
  | "dead"
  | "expired"
  | "cancelled";

interface CapabilityRequestEnvelope {
  requestId?: string;
  id?: string;
  request?: CapabilityRequestLike;
  result?: unknown;
}

interface CapabilityRequestLike {
  _id?: string;
  requestId?: string;
  status?: CapabilityRequestStatus;
  result?: unknown;
  error?: {
    code?: string;
    message?: string;
    retryable?: boolean;
    details?: unknown;
  };
}

const DEFAULT_ENQUEUE_PATH = "/api/agent-runtime/capabilityRequests/enqueue";
const DEFAULT_GET_PATH = "/api/agent-runtime/capabilityRequests/get";
const DEFAULT_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 1_000;

export function createLocalFileCapabilityDispatcher(
  options: LocalFileCapabilityDispatcherOptions,
): LocalFileCapabilityDispatcher {
  const call = options.convexCallImpl;
  const enqueuePath = options.enqueuePath ?? DEFAULT_ENQUEUE_PATH;
  const getPath = options.getPath ?? DEFAULT_GET_PATH;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const idFactory = options.idFactory ?? defaultIdFactory;
  let sequence = 0;

  return {
    async dispatch(input) {
      sequence += 1;
      const currentSequence = sequence;
      const idempotencyKey =
        options.idempotencyKey?.({ ...input, sequence: currentSequence }) ??
        defaultIdempotencyKey(input, currentSequence, idFactory);
      const unclaimedExpiresAt = now() + requestTimeoutMs;
      const enqueued = await call<CapabilityRequestEnvelope>(enqueuePath, {
        orgId: options.ctx.orgId,
        employeeId: options.ctx.employeeId,
        conversationId: options.ctx.conversationId,
        taskId: options.ctx.taskId,
        nodeId: options.ctx.nodeId,
        workspaceGrantId: options.ctx.workspaceGrantId,
        capabilityKind: LOCAL_FILE_CAPABILITY_KIND,
        method: input.method,
        params: input.params,
        idempotencyKey,
        unclaimedExpiresAt,
      });

      const immediate = resultFromEnvelope(enqueued);
      const immediateRequestId = requestIdFromEnvelope(enqueued);
      if (immediate.done) {
        if (immediateRequestId) {
          await scrubConsumedPayload(call, options.ctx.orgId, immediateRequestId);
        }
        return immediate.result;
      }

      const requestId = immediateRequestId;
      if (!requestId) {
        throw makeCodedError(
          "internal",
          "Capability request enqueue response did not include a request id",
        );
      }

      const deadline = now() + requestTimeoutMs;
      while (now() <= deadline) {
        const polled = await call<CapabilityRequestEnvelope>(getPath, {
          orgId: options.ctx.orgId,
          requestId,
        });
        const result = resultFromEnvelope(polled);
        if (result.done) {
          await scrubConsumedPayload(call, options.ctx.orgId, requestId);
          return result.result;
        }
        await sleep(pollIntervalMs);
      }

      throw makeCodedError(
        "timeout",
        `Capability request ${requestId} did not complete within ${requestTimeoutMs}ms`,
        true,
      );
    },
  };
}

async function scrubConsumedPayload(
  call: AgentRuntimeConvexCall,
  orgId: string,
  requestId: string,
): Promise<void> {
  await Promise.resolve(
    call("/api/agent-runtime/capabilityRequests/scrub", {
      orgId,
      requestId,
    }),
  ).catch(() => undefined);
}

function resultFromEnvelope(
  envelope: CapabilityRequestEnvelope,
): { done: true; result: unknown } | { done: false } {
  if ("result" in envelope && envelope.result !== undefined && !envelope.request) {
    return { done: true, result: envelope.result };
  }
  const request = envelope.request;
  if (!request) {
    return { done: false };
  }
  switch (request.status) {
    case "completed":
      return { done: true, result: request.result };
    case "failed":
    case "dead":
    case "expired":
    case "cancelled":
      throw makeCodedError(
        request.error?.code ?? request.status,
        request.error?.message ?? `Capability request ${request.status}`,
        request.error?.retryable ?? false,
      );
    case "pending":
    case "in_flight":
    case undefined:
      return { done: false };
    default:
      return { done: false };
  }
}

function requestIdFromEnvelope(envelope: CapabilityRequestEnvelope): string | null {
  if (typeof envelope.requestId === "string") return envelope.requestId;
  if (typeof envelope.id === "string") return envelope.id;
  if (typeof envelope.request?._id === "string") return envelope.request._id;
  if (typeof envelope.request?.requestId === "string") return envelope.request.requestId;
  return null;
}

function defaultIdempotencyKey(
  input: LocalFileBridgeDispatch,
  sequence: number,
  idFactory: () => string,
): string {
  return `local-file:${idFactory()}:${sequence}`;
}

function defaultIdFactory(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req_${Math.random().toString(36).slice(2)}_${Date.now()}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
