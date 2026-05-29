// Runtime-neutral harness → AI SDK tool adapter.
//
// Moved from `apps/web/src/workflows/_lib/runtimeToolAdapter.ts` (Pre-Phase 16
// follow-up to PR #36). The adapter takes a legacy `@revsmith/tool-types` `Tool`
// and returns an AI SDK `Tool`-shaped object (description + inputSchema +
// outputSchema + execute) so the runtime wrapper can spread it directly into a
// `ToolSet` for `DurableAgent.stream({tools})`.
//
// Architecture rule: this module lives in `packages/agent-harness/src/tools/`
// and may not import `workflow`, `@workflow/ai`, `electron`, `next`,
// `convex/_generated`, `better-sqlite3`, or `apps/*`. Every concrete dep the
// legacy file pulled in (the `workflow.getStepMetadata` step id, the
// Convex-backed `runGatedTool` approval gate, the workflow-side
// `ChatToolContext` shape) is now a port the caller supplies through
// `RuntimeToolAdapterOptions`.
//
// The runtime wrappers (`apps/agent-worker`, `apps/desktop/electron/agent-host`)
// wire concrete ports. The harness ships only the runtime-neutral composition.
//
// Vendor docs read:
//   - node_modules/.pnpm/ai@6.0.188.../ai/dist/index.d.ts (`Tool`, `ToolSet`)
//   - node_modules/.pnpm/@ai-sdk+provider-utils@4.0.27.../@ai-sdk/provider-utils/
//     dist/index.d.ts (`Tool<INPUT,OUTPUT>` shape at line 1055)

// Phase 16 M1 (re-home only): the legacy tool runner + stream emitter now live
// in `./legacy-runtime/` inside agent-harness (moved from `@revsmith/tool-runtime`
// per `docs/contracts/deletion-inventory.md` row 21). The consumed
// `@revsmith/tool-types` shapes are re-homed behind `./legacy-runtime/types.ts`,
// the single agent-harness import surface for them. tool-runtime/tool-types are
// NOT deleted in M1 — M2 owns their deletion.
import { runTool } from "./legacy-runtime/runner.js";
import { buildEmit, type StreamEmitter } from "./legacy-runtime/stream.js";
import type {
  ApprovalDecision,
  FileOperations,
  ProcessOperations,
  ResultRefStore,
  ResultShape,
  StreamEvent,
  Tool,
  ToolCtx,
} from "./legacy-runtime/types.js";

/**
 * Minimal per-call identity the adapter needs. Mirrors the workflow-side
 * `ChatToolContext` but lives in the harness so the runtime wrappers can
 * synthesize it from their own runtime context without a cross-app dep.
 */
export interface RuntimeToolAdapterContext {
  readonly orgId: string;
  readonly employeeId: string;
  readonly conversationId: string;
  readonly taskId?: string;
  readonly userId?: string;
  readonly signal?: AbortSignal;
}

/**
 * Adapter output shape: a Tool that AI SDK's `ToolSet` accepts. Structurally a
 * subset of `Tool<INPUT,OUTPUT>` from `@ai-sdk/provider-utils` (see the vendor
 * docs note above) — we type it locally so the harness does not pin to a
 * specific AI SDK major.
 */
export interface DurableAgentRuntimeTool<I, T> {
  description: string;
  outputSchema?: Tool<I, T>["outputSchema"];
  inputSchema: Tool<I, T>["inputSchema"];
  needsApproval: boolean;
  strict?: boolean;
  metadata?: Record<string, unknown>;
  providerOptions?: Record<string, unknown>;
  toModelOutput?: (options: {
    toolCallId: string;
    input: I;
    output: ResultShape<T>;
  }) => unknown;
  execute: (input: unknown, options?: unknown) => Promise<ResultShape<T>>;
}

export type RuntimeToolEmit =
  | ((event: StreamEvent) => void | Promise<void>)
  | StreamEmitter;

/**
 * Result of an approval gate's decision. Mirrors the workflow-side
 * `LocalApprovalDecision` so the harness can drive the gate without importing
 * the workflow-side gate implementation.
 */
export type RuntimeToolApprovalKind = "allow" | "ask" | "deny";

export interface RuntimeToolApprovalDecisionResult {
  readonly decision: RuntimeToolApprovalKind;
  readonly reason?: string;
}

/**
 * Result returned by `ApprovalGate.runGatedTool` when execution did not happen
 * because of an approval/claim outcome. Mirrors `ToolNotExecutedResult` from
 * the workflow-side gate.
 */
export interface RuntimeToolNotExecutedResult {
  readonly ok: false;
  readonly error: "approval_denied" | "tool_not_claimed" | "tool_failed";
  readonly approvalId?: string;
  readonly reason?: string;
  readonly toolName: string;
}

/**
 * Per-call gate options. Mirrors the workflow-side `GatedToolOptions` so a
 * runtime wrapper can pass its existing `runGatedTool` implementation through
 * a thin shim.
 */
export interface RuntimeToolGateOptions<TInput, TResult> {
  readonly ctx: RuntimeToolAdapterContext;
  readonly toolName: string;
  readonly actionType: string;
  readonly intent: string;
  readonly riskLevel: "low" | "medium" | "high" | "critical";
  readonly input: TInput;
  readonly toolCallId: string;
  readonly localDecision: RuntimeToolApprovalKind;
  readonly localReason?: string;
  readonly parseResubmittedInput: (resubmitted: unknown) => TInput;
  readonly onApprovalRequired?: (event: {
    approvalId: string;
    hookToken: string;
    idempotencyKey: string;
  }) => void | Promise<void>;
  readonly execute: (
    gate: { idempotencyKey: string; leaseToken: string },
    effectiveInput: TInput,
  ) => Promise<TResult>;
}

/**
 * Approval gate port. The runtime wrapper supplies a concrete implementation —
 * the workflow wrapper binds the Convex-backed gate; the desktop wrapper binds
 * a local SQLite-backed gate. When omitted, the adapter executes tools without
 * approval gating (suitable for fully-local sandboxes or tests).
 */
export interface RuntimeToolApprovalGate {
  readonly runGatedTool: <TInput, TResult>(
    options: RuntimeToolGateOptions<TInput, TResult>,
  ) => Promise<TResult | RuntimeToolNotExecutedResult>;
}

/**
 * Step id provider. The workflow runtime supplies
 * `() => getStepMetadata().stepId`; other runtimes return `null` and the
 * adapter falls back to a randomly generated tool-call id.
 */
export type RuntimeToolStepIdProvider = () => string | null;

/**
 * Step-execution hook. When set, the adapter delegates the actual `runTool`
 * call to the wrapper — the workflow runtime uses this to wrap each tool in a
 * `"use step"` durable step so retries are idempotent. When omitted, the
 * adapter calls `runTool` directly.
 */
export interface RuntimeToolStepRequest {
  readonly toolName: string;
  readonly toolCallId: string;
  readonly input: unknown;
  readonly ctx: RuntimeToolAdapterContext;
}

export interface RuntimeToolAdapterOptions {
  readonly ctx: RuntimeToolAdapterContext;
  readonly files?: () => FileOperations | Promise<FileOperations>;
  readonly process?: () => ProcessOperations | Promise<ProcessOperations>;
  readonly resultRefs?: () => ResultRefStore | Promise<ResultRefStore>;
  readonly executeStep?: (
    request: RuntimeToolStepRequest,
  ) => Promise<ResultShape<unknown>>;
  readonly emit?: RuntimeToolEmit;
  readonly baseCtx?: Partial<Omit<ToolCtx, "files" | "emit">>;
  /** Approval gate. Omit for ungated execution. */
  readonly approvalGate?: RuntimeToolApprovalGate;
  /** Step id source. Defaults to a randomly generated id. */
  readonly stepIdProvider?: RuntimeToolStepIdProvider;
}

function buildToolId(
  toolName: string,
  options: unknown,
  stepIdProvider: RuntimeToolStepIdProvider | undefined,
): string {
  const explicitId =
    options && typeof options === "object"
      ? ((options as { toolCallId?: unknown; id?: unknown }).toolCallId ??
        (options as { id?: unknown }).id)
      : undefined;
  if (typeof explicitId === "string" && explicitId.trim().length > 0) {
    return explicitId.trim();
  }

  if (stepIdProvider) {
    const stepId = stepIdProvider();
    if (stepId && stepId.trim().length > 0) return stepId.trim();
  }
  return `${toolName}:${crypto.randomUUID()}`;
}

function buildEmitter(emit: RuntimeToolEmit | undefined) {
  if (!emit) return async () => {};
  if (typeof emit === "function") {
    return async (event: StreamEvent) => {
      await emit(event);
    };
  }
  return buildEmit(emit);
}

function lazyFileOperations(
  load: (() => FileOperations | Promise<FileOperations>) | undefined,
): FileOperations {
  if (!load) {
    throw new Error("file operations are not configured for this tool");
  }
  let loaded: Promise<FileOperations> | null = null;
  const get = () => {
    loaded ??= Promise.resolve(load());
    return loaded;
  };
  return {
    read: async (...args) => (await get()).read(...args),
    readRange: async (...args) => {
      const files = await get();
      if (files.readRange) {
        return files.readRange(...args);
      }
      const bytes = await files.read(args[0]);
      const offsetBytes = args[1]?.offsetBytes ?? 0;
      const maxBytes = args[1].maxBytes;
      const start = Math.min(offsetBytes, bytes.byteLength);
      const end = Math.min(start + maxBytes, bytes.byteLength);
      const slice = bytes.slice(start, end);
      return {
        bytes: slice,
        offsetBytes: start,
        bytesRead: slice.byteLength,
        size: bytes.byteLength,
        truncated: end < bytes.byteLength,
      };
    },
    write: async (...args) => (await get()).write(...args),
    access: async (...args) => (await get()).access(...args),
    stat: async (...args) => (await get()).stat(...args),
    list: async (...args) => (await get()).list(...args),
    glob: async (...args) => (await get()).glob(...args),
    grep: async (...args) => (await get()).grep(...args),
    remove: async (...args) => (await get()).remove(...args),
    mkdir: async (...args) => (await get()).mkdir(...args),
    move: async (...args) => (await get()).move(...args),
    detectMimeType: async (...args) => {
      const files = await get();
      return files.detectMimeType ? files.detectMimeType(...args) : null;
    },
  };
}

function lazyProcessOperations(
  load: (() => ProcessOperations | Promise<ProcessOperations>) | undefined,
): ProcessOperations | undefined {
  if (!load) return undefined;
  let loaded: Promise<ProcessOperations> | null = null;
  const get = () => {
    loaded ??= Promise.resolve(load());
    return loaded;
  };
  return {
    exec: async (...args) => (await get()).exec(...args),
    installPythonPackages: async (...args) => {
      const process = await get();
      if (!process.installPythonPackages) {
        throw new Error("python package installation is not configured");
      }
      return process.installPythonPackages(...args);
    },
    execBackground: async (...args) => (await get()).execBackground(...args),
    readBackgroundLogs: async (...args) =>
      (await get()).readBackgroundLogs(...args),
    killBackground: async (...args) => (await get()).killBackground(...args),
  };
}

function lazyResultRefStore(
  load: (() => ResultRefStore | Promise<ResultRefStore>) | undefined,
): ResultRefStore | undefined {
  if (!load) return undefined;
  let loaded: Promise<ResultRefStore> | null = null;
  const get = () => {
    loaded ??= Promise.resolve(load());
    return loaded;
  };
  return {
    create: async (...args) => (await get()).create(...args),
  };
}

function inertAbortSignal(): AbortSignal {
  return {
    aborted: false,
    reason: undefined,
    onabort: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
    throwIfAborted: () => undefined,
  } as AbortSignal;
}

function riskLevelFor(tool: Tool<unknown, unknown>) {
  switch (tool.risk) {
    case "destructive":
      return "critical" as const;
    case "external":
    case "write":
      return "high" as const;
    case "read":
    case "meta":
      return "low" as const;
    default: {
      const _exhaustive: never = tool.risk;
      return _exhaustive;
    }
  }
}

async function localApprovalDecision<I, T>(
  tool: Tool<I, T>,
  input: I,
  ctx: ToolCtx,
): Promise<RuntimeToolApprovalDecisionResult> {
  const needs = tool.needsApproval;
  if (needs.kind === "never") return { decision: "allow" };
  if (needs.kind === "always") {
    return { decision: "ask", reason: tool.userFacingName(input) };
  }
  const decision: ApprovalDecision = await needs.check(input, ctx);
  if ("approve" in decision) {
    return decision.approve
      ? { decision: "allow" }
      : { decision: "deny", reason: decision.reason };
  }
  return { decision: "ask", reason: decision.prompt };
}

function isResultShape<T>(value: unknown): value is ResultShape<T> {
  if (!value || typeof value !== "object" || !("ok" in value)) return false;
  if ((value as { ok?: unknown }).ok === true) return "data" in value;
  const error = (value as { error?: unknown }).error;
  return typeof error === "object" && error !== null && "code" in error;
}

function notExecutedToResult<T>(
  result: RuntimeToolNotExecutedResult,
): ResultShape<T> {
  return {
    ok: false,
    error: {
      code: "permission_denied",
      message: result.reason ?? result.error,
      details: {
        approvalId: result.approvalId,
        toolName: result.toolName,
        state: result.error,
      },
    },
  };
}

async function executeRuntimeTool<I, T>(
  tool: Tool<I, T>,
  input: unknown,
  options: unknown,
  adapterOptions: RuntimeToolAdapterOptions,
): Promise<ResultShape<T>> {
  const signal =
    adapterOptions.baseCtx?.signal ??
    adapterOptions.ctx.signal ??
    inertAbortSignal();
  const process =
    adapterOptions.baseCtx?.process ??
    lazyProcessOperations(adapterOptions.process);
  const resultRefs =
    adapterOptions.baseCtx?.resultRefs ??
    lazyResultRefStore(adapterOptions.resultRefs);
  const ctxWithoutEmit: Omit<ToolCtx, "emit"> = {
    orgId: adapterOptions.baseCtx?.orgId ?? adapterOptions.ctx.orgId,
    employeeId:
      adapterOptions.baseCtx?.employeeId ?? adapterOptions.ctx.employeeId,
    userId:
      adapterOptions.baseCtx?.userId ??
      adapterOptions.ctx.userId ??
      adapterOptions.ctx.employeeId,
    conversationId:
      adapterOptions.baseCtx?.conversationId ??
      adapterOptions.ctx.conversationId,
    ...(adapterOptions.baseCtx?.taskId !== undefined
      ? { taskId: adapterOptions.baseCtx.taskId }
      : adapterOptions.ctx.taskId !== undefined
        ? { taskId: adapterOptions.ctx.taskId }
        : {}),
    signal,
    files: lazyFileOperations(adapterOptions.files),
    ...(process ? { process } : {}),
    ...(resultRefs ? { resultRefs } : {}),
  };

  const id = buildToolId(tool.name, options, adapterOptions.stepIdProvider);
  const emit = buildEmitter(adapterOptions.emit);
  const executeApprovedTool = (effectiveInput: unknown) =>
    adapterOptions.executeStep
      ? (adapterOptions.executeStep({
          toolName: tool.name,
          toolCallId: id,
          input: effectiveInput,
          ctx: {
            orgId: adapterOptions.baseCtx?.orgId ?? adapterOptions.ctx.orgId,
            employeeId:
              adapterOptions.baseCtx?.employeeId ?? adapterOptions.ctx.employeeId,
            ...(adapterOptions.baseCtx?.userId !== undefined
              ? { userId: adapterOptions.baseCtx.userId }
              : adapterOptions.ctx.userId !== undefined
                ? { userId: adapterOptions.ctx.userId }
                : {}),
            conversationId:
              adapterOptions.baseCtx?.conversationId ??
              adapterOptions.ctx.conversationId,
            ...(adapterOptions.baseCtx?.taskId !== undefined
              ? { taskId: adapterOptions.baseCtx.taskId }
              : adapterOptions.ctx.taskId !== undefined
                ? { taskId: adapterOptions.ctx.taskId }
                : {}),
          },
        }) as Promise<ResultShape<T>>)
      : runTool(id, tool, effectiveInput, ctxWithoutEmit, emit);
  const parsed = tool.inputSchema.safeParse(input);
  if (
    !parsed.success ||
    tool.needsApproval.kind === "never" ||
    adapterOptions.approvalGate === undefined
  ) {
    return executeApprovedTool(input);
  }

  const local = await localApprovalDecision(tool, parsed.data, {
    ...ctxWithoutEmit,
    emit,
  });
  const gated = await adapterOptions.approvalGate.runGatedTool<
    I,
    ResultShape<T>
  >({
    ctx: adapterOptions.ctx,
    toolName: tool.name,
    actionType: tool.name,
    intent: local.reason ?? tool.userFacingName(parsed.data),
    riskLevel: riskLevelFor(tool as unknown as Tool<unknown, unknown>),
    input: parsed.data,
    toolCallId: id,
    localDecision: local.decision,
    ...(local.reason !== undefined ? { localReason: local.reason } : {}),
    parseResubmittedInput: (resubmitted) => {
      const next = tool.inputSchema.safeParse(resubmitted);
      if (!next.success) {
        throw new Error(next.error.message);
      }
      return next.data;
    },
    onApprovalRequired: async ({ approvalId }) => {
      await emit({
        kind: "approval",
        id: approvalId,
        tool: tool.name,
        args: parsed.data,
        variant: "tool",
        status: "pending",
      });
    },
    execute: (_gate, effectiveInput) => executeApprovedTool(effectiveInput),
  });
  return isResultShape<T>(gated) ? gated : notExecutedToResult<T>(gated);
}

export function adaptRuntimeTool<I, T>(
  tool: Tool<I, T>,
  options: RuntimeToolAdapterOptions,
): DurableAgentRuntimeTool<I, T> {
  const aiSurface = tool as Tool<I, T> & {
    strict?: boolean;
    metadata?: Record<string, unknown>;
    providerOptions?: Record<string, unknown>;
    toModelOutput?: DurableAgentRuntimeTool<I, T>["toModelOutput"];
  };
  return {
    description: tool.description,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    ...(aiSurface.strict !== undefined ? { strict: aiSurface.strict } : {}),
    ...(aiSurface.metadata ? { metadata: aiSurface.metadata } : {}),
    ...(aiSurface.providerOptions
      ? { providerOptions: aiSurface.providerOptions }
      : {}),
    ...(aiSurface.toModelOutput ? { toModelOutput: aiSurface.toModelOutput } : {}),
    // Do not delegate approval to the AI SDK. If this is true, the SDK emits
    // a tool-approval-request and skips execute(), bypassing the harness's
    // approval gate. Runtime approval is enforced inside executeRuntimeTool().
    needsApproval: false,
    execute: (input: unknown, executeOptions?: unknown) =>
      executeRuntimeTool(tool, input, executeOptions, options),
  };
}
