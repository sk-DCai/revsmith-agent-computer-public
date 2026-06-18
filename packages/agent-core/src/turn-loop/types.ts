// Pre-Phase 16 Work Item 1 — shared turn-loop types and ports.
//
// `runAgentTurn` orchestrates a single product agent turn (user prompt or
// scheduled/webhook trigger) using a set of runtime-neutral ports. Concrete
// implementations live elsewhere:
//
//   - cloud:   apps/server-host wraps server runtime adapters +
//              Convex projection writer + server cancellation signal.
//   - desktop: apps/desktop/electron/agent-host wraps local runtime adapters +
//              agent-host ledger writable + local SQLite projection queue +
//              host cancellation signal.
//
// The turn loop only sees these interfaces. It must not import `workflow`,
// `@workflow/ai`, Convex generated internals, Electron, Next.js, app paths,
// or any other runtime-specific package.
//
// Naming follows AGENTS.md: PascalCase types, kebab-case files, no default
// exports. Zod schemas wrap the boundary inputs the loop accepts from a
// runtime wrapper so callers cannot smuggle in extra fields.

import type { ModelMessage, ToolSet, UIMessage } from "ai";
import type { AssembleContextHooks } from "@revsmith/capability-protocol";
import { z } from "zod";
import type { Result } from "../shared/result.js";
import type { ConvexProjectionWriter } from "../projection/projection-writer-port.js";
import type { ArtifactPromotionPolicy } from "../artifact-promotion/artifact-promotion-policy.js";
import type { ArtifactDraft } from "../artifact-promotion/artifact-draft.js";
import type {
  MemoryItem,
  MemoryItemDraft,
  MemorySearchParams,
} from "../memory/memory-store-port.js";
import type { MemoryScope } from "../memory/scope.js";
import type { RuntimeIdentityContext } from "../employees/identity-context.js";
import type {
  EvidenceCaptureInput,
  EvidenceCapturePort,
  EvidenceToolCallFinishEvent,
} from "../memory/evidence-capture.js";
import type { AssembledPart, InboundAttachment } from "./attachment-parts.js";

export type {
  EvidenceCaptureInput,
  EvidenceCapturePort,
  EvidenceToolCallFinishEvent,
} from "../memory/evidence-capture.js";

// ---------------------------------------------------------------------------
// Public input contract
// ---------------------------------------------------------------------------

/**
 * Inputs the runtime wrapper hands to `runAgentTurn`. This is the IPC/RPC
 * shape that crosses the runtime → turn-loop boundary, so it is Zod-parsed
 * inside the loop (see `RunAgentTurnInputSchema`).
 */
export const RunAgentTurnInputSchema = z
  .object({
    /** Stable org id (Convex Id at the Convex boundary; opaque here). */
    orgId: z.string().min(1),
    /** Employee id the turn runs as. */
    employeeId: z.string().min(1),
    /** Optional user id triggering the turn; defaults to employeeId downstream. */
    userId: z.string().min(1).optional(),
    /** Conversation/thread id the turn belongs to. */
    conversationId: z.string().min(1),
    /** Already-persisted inbound message id; the loop does NOT re-persist it. */
    inputMessageId: z.string().min(1),
    /** Prompt text from the inbound message. */
    prompt: z.string(),
    /** Whether the inbound message carried attachment descriptors. */
    hasAttachments: z.boolean(),
    /** AI Gateway model id picked by the dashboard/channel policy. */
    modelId: z.string().min(1).optional(),
    /** Product task row for promoted/external-trigger tasks. */
    taskId: z.string().min(1).optional(),
    /** Active workspace grant for local-file tool dispatch (desktop). */
    localFileWorkspaceGrantId: z.string().min(1).optional(),
    /** Desktop capability node used for local-file tool dispatch. */
    localFileNodeId: z.string().min(1).optional(),
    /** Trigger kind ("user", "cron", "webhook", "task", ...). */
    triggerType: z.string().min(1).optional(),
    /** Opaque trigger metadata. Validated by the producer. */
    triggerMetadata: z.unknown().optional(),
    /** Stable agent run id. Used for projection-queue idempotency. */
    agentRunId: z.string().min(1),
  })
  .strict();

export type RunAgentTurnInput = z.infer<typeof RunAgentTurnInputSchema>;

// ---------------------------------------------------------------------------
// Output / result types
// ---------------------------------------------------------------------------

export interface RunAgentTurnSuccess {
  readonly cancelled: false;
  /** Discriminant against `RunAgentTurnSuspended` (which sets `true`). */
  readonly suspended?: false;
  /**
   * Ids of the assistant UI messages the loop projected via the
   * `ProjectionWriter` port. Empty when the model produced no assistant
   * message or when the projection writer returned `err` for every entry
   * (caller can inspect logs via the Logger port to distinguish).
   *
   * Previously named `persistedAssistantMessageIds` which lied — the loop
   * never persisted anything because the projection-writer port was
   * unused. Renamed in Work Item 2.
   */
  readonly projectedAssistantMessageIds: readonly string[];
  /** Number of LLM steps the agent ran. */
  readonly stepCount: number;
}

export interface RunAgentTurnCancelled {
  readonly cancelled: true;
  readonly reason: string | null;
}

/**
 * The turn stopped early because a gated tool needs user approval. The loop
 * stopped offering tools and the model wound down to a final text step; the
 * approval itself is projected to the runtime's approval surface by the
 * runtime's tool-executor hook (the loop does not project it). The runtime maps
 * this to a `waiting_approval`-style outcome instead of a success or failure.
 */
export interface RunAgentTurnSuspended {
  readonly cancelled: false;
  readonly suspended: true;
  /** Why the turn suspended + which tool/call tripped the gate. */
  readonly suspension: SuspensionInfo;
  /** Assistant UI message ids projected before the suspend (may be empty). */
  readonly projectedAssistantMessageIds: readonly string[];
  /** Number of LLM steps the agent ran before suspending. */
  readonly stepCount: number;
}

export type RunAgentTurnResult =
  | RunAgentTurnSuccess
  | RunAgentTurnCancelled
  | RunAgentTurnSuspended;

/** Errors `runAgentTurn` returns rather than throws. */
export type RunAgentTurnErrorKind =
  | "validation"
  | "history_unavailable"
  | "tool_registry_failed"
  | "model_stream_failed"
  | "projection_failed"
  | "memory_failed";

export interface RunAgentTurnError {
  readonly kind: RunAgentTurnErrorKind;
  readonly message: string;
  readonly cause?: unknown;
}

// ---------------------------------------------------------------------------
// 13 runtime ports
// ---------------------------------------------------------------------------

/** History provider — loads thread history (assistant + user messages). */
export interface HistoryProvider {
  /**
   * Returns the runtime-canonical model-message history for this turn,
   * already trimmed/compacted by the runtime if it wants to. The turn loop
   * applies its own per-step pruning on top via `prepare-task-step`.
   */
  loadHistory(input: {
    readonly orgId: string;
    readonly conversationId: string;
    readonly employeeId: string;
  }): Promise<readonly ModelMessage[]>;

  /**
   * Resolves attachment descriptors (signed URLs, mime, filename) for the
   * just-persisted inbound message. Returns an empty array when the message
   * has no attachments. Implementations decide where the signed URL lives
   * (Convex storage for cloud; SQLite-backed signing for desktop).
   */
  loadInboundAttachments(input: {
    readonly orgId: string;
    readonly messageId: string;
  }): Promise<readonly InboundAttachment[]>;
}

/** Tool registry — produces a `ToolSet` to bind to the model session. */
export interface ToolRegistry {
  buildTools(input: {
    readonly orgId: string;
    readonly employeeId: string;
    readonly conversationId: string;
    readonly taskId?: string;
    readonly localFileNodeId?: string;
    readonly localFileWorkspaceGrantId?: string;
  }): Promise<ToolSet>;
}

/**
 * Projection writer — typed Convex-projection sink. Implementations exist in
 * `packages/convex` (cloud) and `packages/agent-harness` (desktop queue).
 *
 * Re-exported as a port so the turn loop can hand events through without
 * knowing whether the underlying writer talks to Convex over HTTP or queues
 * locally for later flush.
 */
export type ProjectionWriter = ConvexProjectionWriter;

/**
 * Stream writer — executes the model stream against the runtime's writable.
 *
 * Work Item 2 (H3): the previous `getWritable()` method was declared but
 * never called by the turn loop. The writable is purely an implementation
 * detail of the wrapper (Workflow's `getWritable<UIMessageChunk>()` in the
 * cloud; agent-host ledger bridge on desktop). Keeping it as a private
 * field of the implementation removes a misleading port method.
 *
 * The wrapper supplies `runAgentStream`, which takes the inputs the loop
 * has assembled (instructions, messages, tools, activeTools selector,
 * callbacks) and returns the AI SDK accumulated result. The wrapper is
 * responsible for piping the AI SDK stream into its own writable.
 */
export interface StreamWriter {
  runAgentStream(input: AgentStreamInput): Promise<AgentStreamResult>;
}

/** Inputs the turn loop hands to the stream-writer port. */
export interface AgentStreamInput {
  readonly modelId: string;
  readonly instructions: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: ToolSet;
  readonly maxOutputTokens: number;
  readonly maxSteps: number;
  readonly experimentalContext: RuntimeIdentityContext;
  readonly prepareStep?: PrepareStepCallback;
  readonly onStepFinish?: OnStepFinishCallback;
  readonly onToolCallFinish?: OnToolCallFinishCallback;
}

/** Subset of the AI SDK `prepareStep` callback the loop needs. */
export type PrepareStepCallback = (info: {
  readonly stepNumber: number;
  readonly messages: readonly ModelMessage[];
  readonly steps: readonly unknown[];
}) => Promise<{
  readonly activeTools?: readonly string[];
  readonly messages?: readonly ModelMessage[];
}>;

/** Subset of the AI SDK `onStepFinish` callback the loop needs. */
export type OnStepFinishCallback = (step: {
  readonly text?: unknown;
  readonly toolCalls?: readonly unknown[];
  readonly toolResults?: readonly unknown[];
}) => Promise<void>;

/** Runtime-neutral shape for successful/failed tool execution callbacks. */
export type OnToolCallFinishCallback = (
  event: EvidenceToolCallFinishEvent,
) => Promise<void>;

/** Accumulated stream result. */
export interface AgentStreamResult {
  readonly uiMessages: readonly UIMessage[];
  readonly steps: readonly unknown[];
  readonly finishReason: string | null;
  /**
   * Total token usage reported by the model provider for this turn. The
   * loop forwards this verbatim to `BillingMeter.recordModelUsage` so the
   * billing port stays runtime-neutral. Both fields are optional because
   * not every provider reports counts and not every runtime wrapper needs
   * to surface them.
   */
  readonly totalUsage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
  };
}

/** Runtime metadata port — exposes the runtime-stable ids. */
export interface RuntimeMetadata {
  /**
   * Stable run id for this turn. Server-host runs pass the agent-run id;
   * desktop runs pass the agent-host run id.
   */
  getRunId(): string;
}

/** Cancellation port — the loop polls this between steps and after I/O. */
export interface Cancellation {
  /** Returns true when the runtime has been asked to cancel the turn. */
  isCancelled(): Promise<boolean>;
  /** Optional human/system-readable reason for the cancellation. */
  getReason(): Promise<string | null>;
}

/**
 * Details of an approval/input gate that suspended the turn. Surfaced on the
 * `RunAgentTurnSuspended` result so the runtime can map the run to a
 * `waiting_approval` state instead of a failure.
 */
export interface SuspensionInfo {
  /** Why the turn suspended. `approval` = a gated tool needs user approval. */
  readonly kind: "approval" | "user_input";
  /** The tool whose call tripped the gate (e.g. `write_file`). */
  readonly toolName: string;
  /** The tool-call id that tripped the gate, for correlation with the card. */
  readonly toolCallId: string;
}

/**
 * Suspension port — the loop polls this in `prepareStep` (right after the
 * cancellation poll). Unlike `Cancellation`, suspension is tripped from INSIDE
 * a tool execution (a gated tool returning `interrupt_required`): the runtime
 * mutates a shared signal from its tool-executor hook, and the loop observes it
 * on the next step. When suspended, the loop stops offering tools (the model
 * winds down to a final text step) and returns `RunAgentTurnSuspended` rather
 * than running to completion. Optional: when the port is omitted, gated tools
 * fall through to the model as a tool error (legacy behavior).
 */
export interface Suspension {
  /** Returns true once a gated tool has suspended the turn. */
  isSuspended(): Promise<boolean>;
  /** The suspension details, or null when not suspended. */
  getSuspension(): Promise<SuspensionInfo | null>;
}

export interface MemorySourceRef {
  readonly kind:
    | "message"
    | "tool_call"
    | "result_ref"
    | "artifact"
    | "file_event"
    | "command_run"
    | "saas_object"
    | "part";
  readonly id: string;
  readonly partId?: string | null;
}

export interface DurableMemorySnippet {
  readonly kind?: "durable";
  readonly text: string;
  readonly score?: number;
}

export interface EvidenceMemorySnippet {
  readonly kind: "evidence";
  readonly text: string;
  readonly title?: string;
  readonly score?: number;
  readonly evidenceKind?:
    | "message"
    | "tool_trace"
    | "file_event"
    | "artifact"
    | "command_run"
    | "saas_object";
  readonly entityMentions?: readonly {
    readonly text: string;
    readonly typeHint?:
      | "customer"
      | "person"
      | "deal"
      | "product"
      | "campaign"
      | "document"
      | "channel"
      | "app"
      | "concept"
      | "file"
      | null;
  }[];
  readonly paths?: readonly string[];
  readonly apps?: readonly string[];
  readonly externalIds?: readonly string[];
  readonly sourceRefs?: readonly MemorySourceRef[];
  readonly createdAt?: number;
  readonly conversationId?: string;
  readonly taskId?: string | null;
}

export type MemoryRecallSnippet =
  | DurableMemorySnippet
  | EvidenceMemorySnippet;

/** Memory read port — retrieves digest/recall snippets for prompt assembly. */
export interface MemoryReadPort {
  /**
   * Lightweight recall used to seed the system prompt's durable memory and
   * recent evidence blocks. Returning an empty array is fine.
   */
  recallDigest(input: {
    readonly scope: MemoryScope;
    readonly query: string;
    readonly limit: number;
    readonly conversationId?: string;
    readonly taskId?: string;
    readonly workspaceId?: string;
    readonly channel?: string;
  }): Promise<readonly MemoryRecallSnippet[]>;

  /** Structured memory lookup used by tool runtimes (passthrough). */
  search(params: MemorySearchParams): Promise<readonly MemoryItem[]>;
}

/** Memory write port — durable memory upserts emitted during the turn. */
export interface MemoryWritePort {
  /**
   * Stage a memory write. Implementations may queue (desktop) or write
   * through (cloud). The turn loop fires these after model stream finish.
   */
  upsert(input: {
    readonly scope: MemoryScope;
    readonly draft: MemoryItemDraft;
  }): Promise<Result<void, { kind: "memory_failed"; message: string }>>;
}

/** Skill context provider — resolves Available Skills section text. */
export interface SkillContextProvider {
  /**
   * Returns the rendered "Available Skills" prompt section or null when the
   * employee has no installed skills (or the cloud-skill index is offline).
   */
  loadAvailableSkillsContext(input: {
    readonly orgId: string;
    readonly employeeId: string;
    readonly conversationId: string;
    readonly taskId?: string;
  }): Promise<string | null>;
}

/** Employee provider — resolves employee runtime config for the turn. */
export interface EmployeeProvider {
  loadEmployeeRuntimeConfig(input: {
    readonly orgId: string;
    readonly employeeId: string;
  }): Promise<EmployeeRuntimeSnapshot>;
}

/**
 * Subset of EmployeeRuntimeConfig the turn loop needs. Kept minimal so the
 * cloud and desktop providers do not have to assemble the full config when
 * they only need a few fields.
 */
export interface EmployeeRuntimeSnapshot {
  readonly orgId: string;
  readonly employeeId: string;
  readonly displayName?: string;
  readonly defaultModelId?: string;
}

/** Design system provider — resolves an employee design system snapshot. */
export interface DesignSystemProvider {
  loadDesignSystem(input: {
    readonly orgId: string;
    readonly employeeId: string;
    readonly conversationId: string;
    readonly taskId?: string;
  }): Promise<string | null>;
}

/** Billing meter — records model/tool usage for the turn. */
export interface BillingMeter {
  recordModelUsage(input: {
    readonly orgId: string;
    readonly employeeId: string;
    readonly runId: string;
    readonly modelId: string;
    readonly inputTokens?: number;
    readonly outputTokens?: number;
  }): Promise<void>;
}

/** Artifact promotion port — handles promotion candidates emitted mid-turn. */
export interface ArtifactPromotionPort {
  readonly policy: ArtifactPromotionPolicy;
  promote(input: {
    readonly draft: ArtifactDraft;
    readonly orgId: string;
    readonly employeeId: string;
    readonly conversationId: string;
    readonly agentRunId: string;
  }): Promise<Result<void, { kind: "projection_failed"; message: string }>>;
}

/**
 * Logger port — Work Item 2 (H2). The previous `safeCall(...) → null`
 * pattern silently swallowed errors from skill-context, design-system, and
 * memory-recall loads, leaving wrappers blind to degraded prompts. The
 * Logger port surfaces those silent catches without changing best-effort
 * behavior (the loop still proceeds with empty/null values).
 *
 * Cloud wrappers attach this to their Workflow telemetry; desktop wrappers
 * attach it to the agent-host stderr/local-log channel. Tests use a
 * recording fake.
 */
export interface Logger {
  info(message: string, context?: Readonly<Record<string, unknown>>): void;
  warn(message: string, context?: Readonly<Record<string, unknown>>): void;
  error(message: string, context?: Readonly<Record<string, unknown>>): void;
}

/**
 * Prompt builder port — Work Item 2 (M1). The shared turn loop ships a
 * compact default instruction string (sufficient for desktop V1 + tests),
 * but cloud and desktop wrappers can swap in richer prompt assembly such
 * as the legacy `apps/web/src/workflows/_lib/agent-system-prompt.ts`
 * (Phase 16 will land its move into `packages/agent-core/src/prompts`).
 *
 * The port receives the runtime-resolved pieces the loop already has
 * (employee identity, recalled memory snippets, optional design-system /
 * skill-context sections) and returns the assistant's `instructions`
 * string for the AI SDK `DurableAgent` call.
 */
export interface PromptBuilder {
  build(input: PromptBuilderInput): string | Promise<string>;
}

export interface PromptBuilderInput {
  readonly orgId: string;
  readonly employeeId: string;
  readonly conversationId: string;
  readonly taskId?: string;
  readonly userPrompt: string;
  readonly digestSnippets: readonly MemoryRecallSnippet[];
  readonly designSystem: string | null;
  readonly skillContextSection: string | null;
}

// ---------------------------------------------------------------------------
// Aggregate ports bundle
// ---------------------------------------------------------------------------

/**
 * Runtime ports the turn loop requires. Runtime wrappers in
 * `apps/server-host` and `apps/desktop/electron/agent-host` construct one
 * of these and pass it to `runAgentTurn`.
 *
 * The 13 original ports cover history/tools/stream/projection/memory/etc.
 * Work Item 2 adds `logger` (H2 — observability for best-effort loads)
 * and an optional `promptBuilder` (M1 — wrappers can substitute the
 * default compact instructions for richer prompt assembly).
 */
export interface RunAgentTurnPorts {
  readonly history: HistoryProvider;
  readonly toolRegistry: ToolRegistry;
  readonly projectionWriter: ProjectionWriter;
  readonly streamWriter: StreamWriter;
  readonly runtimeMetadata: RuntimeMetadata;
  readonly cancellation: Cancellation;
  /**
   * Optional approval/input gate. When supplied, the loop polls it in
   * `prepareStep` (right after cancellation) and stops offering tools once a
   * gated tool has suspended the turn, returning `RunAgentTurnSuspended`. When
   * omitted, gated tools fall through to the model as a tool error.
   */
  readonly suspension?: Suspension;
  readonly memoryRead: MemoryReadPort;
  readonly memoryWrite: MemoryWritePort;
  readonly skillContext: SkillContextProvider;
  readonly employee: EmployeeProvider;
  readonly designSystem: DesignSystemProvider;
  readonly billing: BillingMeter;
  readonly artifactPromotion: ArtifactPromotionPort;
  /**
   * Optional evidence capture sink. When omitted, the loop skips evidence
   * writes. When present, writes are best-effort and never fail the turn.
   */
  readonly evidenceCapture?: EvidenceCapturePort;
  readonly logger: Logger;
  /**
   * Optional. When omitted, the loop uses the shared default prompt builder
   * (`createDefaultPromptBuilder`: rich fragment assembly + durable/evidence
   * memory blocks). The three production runtimes inject this builder
   * explicitly; wrappers wanting bespoke assembly inject their own here.
   */
  readonly promptBuilder?: PromptBuilder;
  /**
   * W6 — optional context-window compaction hooks. When supplied, the loop runs
   * `assembleContext` over the per-step messages so the token-threshold trigger
   * fires (keep-last-N pruning; optional VFS offload/summarize when the runtime
   * supplies those hooks). When omitted, the loop applies only its bare
   * per-step `prepareStepMessages` pruning with no token-budget trigger.
   *
   * `createDefaultCompactionHooks()` builds the VFS-free default every runtime
   * can inject; a runtime with a per-run VFS may inject richer hooks that also
   * summarize+offload older history.
   */
  readonly assembleContextHooks?: AssembleContextHooks;
}

// ---------------------------------------------------------------------------
// Re-exports of helper types so callers can name the assembled parts.
// ---------------------------------------------------------------------------

export type { AssembledPart, InboundAttachment };
