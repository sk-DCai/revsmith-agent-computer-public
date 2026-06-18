// Shared turn orchestration. Runs one agent turn against the supplied
// runtime ports and returns a typed Result. The loop:
//
//   1. Validates the input payload (Zod boundary parse).
//   2. Checks cancellation early.
//   3. Loads thread history via HistoryProvider.
//   4. Loads inbound attachments and assembles AI SDK UserContent parts.
//   5. Loads memory recall, design system, and skill context via ports.
//   6. Builds the system prompt (instructions) via the runtime's
//      PromptBuilder when supplied, otherwise the loop's compact default.
//   7. Builds tools via ToolRegistry.
//   8. Selects activeTools per step via `prepare-task-step` helpers.
//   9. Invokes the runtime's StreamWriter.runAgentStream(...) — the loop
//      does not import `@workflow/ai` or `workflow` directly.
//  10. Best-effort post-stream port wiring (Work Item 2 / H1):
//      - records model usage via BillingMeter,
//      - scans assistant UI messages for artifact-block candidates and
//        runs them through the ArtifactPromotionPort,
//      - emits a `message_timeline` projection write per assistant UI
//        message via the ProjectionWriter,
//      - upserts a minimal memory candidate via MemoryWritePort when the
//        prompt contains a confirmation marker.
//      RuntimeMetadata.getRunId() supplies the idempotency tuple for
//      projection and billing writes.
//  11. Returns the accumulated result.
//
// No imports from `workflow`, `@workflow/ai`, `electron`, `next`,
// `convex/_generated`, `better-sqlite3`, or app paths. The loop talks to
// vendor APIs only through the typed `ai` package types and the supplied
// ports.

import type { ModelMessage, ToolSet, UserContent, UIMessage } from "ai";
import { type ToolResultEvidenceSummary } from "@revsmith/capability-protocol";
import {
  assembleContext,
  getToolResultSummarizer,
} from "@revsmith/agent-harness/convex-runtime";
import { z } from "zod";
import { buildRuntimeIdentityContext } from "../employees/identity-context.js";
import {
  type EvidenceCaptureInput,
  type EvidenceCapturePort,
  type EvidenceToolCallFinishEvent,
  projectToolFinishEvidence,
  projectUserMessageEvidence,
} from "../memory/evidence-capture.js";
import { err, ok, type Result } from "../shared/result.js";
import { assembleUserContent } from "./attachment-parts.js";
import { createDefaultPromptBuilder } from "./default-prompt-builder.js";
import { resolveTurnModelId } from "./resolve-turn-model.js";
import {
  createSpawnSubagentTool,
  createSubagentRunner,
} from "./subagent-runner.js";
import { buildIdempotencyKey } from "../projection/projection-writer-port.js";
import type { ArtifactDraft } from "../artifact-promotion/artifact-draft.js";
import type { MemoryItemDraft } from "../memory/memory-store-port.js";
import {
  loadedToolNamesFromSteps,
  prepareStepMessages,
  selectTaskActiveToolNames,
} from "./prepare-task-step.js";
import {
  RunAgentTurnInputSchema,
  type Logger,
  type PromptBuilder,
  type PromptBuilderInput,
  type RunAgentTurnError,
  type RunAgentTurnInput,
  type RunAgentTurnPorts,
  type RunAgentTurnResult,
} from "./types.js";

const DEFAULT_MAX_OUTPUT_TOKENS = 2048;
const DEFAULT_MAX_STEPS = 50;
const DEFAULT_DIGEST_LIMIT = 5;

/**
 * Optional knobs the runtime wrapper can pass. Defaults match the legacy
 * apps/web/src/workflows/taskAgentLoop.ts values.
 */
export interface RunAgentTurnOptions {
  readonly maxOutputTokens?: number;
  readonly maxSteps?: number;
  readonly digestLimit?: number;
  readonly now?: () => number;
  /**
   * Hook called whenever the loop detects a tool step finished. The runtime
   * wrapper can use this to update its own task projection or audit.
   */
  readonly onToolStepFinish?: (toolNames: readonly string[]) => Promise<void>;
  /**
   * W7 — when true, the loop registers the `spawn_subagent` tool and binds a
   * real nested-`runAgentTurn` runner. Off by default (and never propagated to
   * a child turn) so subagents cannot recursively spawn. Each runtime opts in.
   */
  readonly enableSubagents?: boolean;
}

/**
 * Run a single product agent turn using runtime-supplied ports.
 *
 * Returns `Result<RunAgentTurnResult, RunAgentTurnError>`:
 *
 *   - `ok({ cancelled: false, ... })` on a successful turn that produced
 *     assistant output (or did not, but did not error).
 *   - `ok({ cancelled: true, reason })` when the runtime cancelled mid-turn.
 *   - `err(...)` for expected, structured failures (history load, projection
 *     write, etc.). Programmer errors throw.
 */
export async function runAgentTurn(
  rawInput: RunAgentTurnInput,
  ports: RunAgentTurnPorts,
  options: RunAgentTurnOptions = {},
): Promise<Result<RunAgentTurnResult, RunAgentTurnError>> {
  const parsed = RunAgentTurnInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      kind: "validation",
      message: formatZodError(parsed.error),
      cause: parsed.error,
    });
  }
  const input = parsed.data;

  const maxOutputTokens = options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const digestLimit = options.digestLimit ?? DEFAULT_DIGEST_LIMIT;
  const now = options.now ?? ((): number => Date.now());

  const logger = ports.logger;
  const runId = ports.runtimeMetadata.getRunId();

  // Build identity context once. This shape flows to tool runtimes via the
  // AI SDK's `experimental_context` seam.
  const identity = buildRuntimeIdentityContext({
    orgId: input.orgId,
    employeeId: input.employeeId,
    userId: input.userId ?? null,
    conversationId: input.conversationId,
    taskId: input.taskId ?? null,
  });

  await captureEvidenceBestEffort({
    logger,
    port: ports.evidenceCapture,
    input: projectUserMessageEvidence({
      employeeId: input.employeeId,
      conversationId: input.conversationId,
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      messageId: input.inputMessageId,
      prompt: input.prompt,
      hasAttachments: input.hasAttachments,
      createdAt: now(),
    }),
    runId,
  });

  // 1. Early cancellation check.
  const earlyCancel = await checkCancellation(ports);
  if (earlyCancel !== null) return ok(earlyCancel);

  // 2. Load history (history provider port).
  let history: readonly ModelMessage[];
  try {
    history = await ports.history.loadHistory({
      orgId: input.orgId,
      conversationId: input.conversationId,
      employeeId: input.employeeId,
    });
  } catch (cause) {
    return err({
      kind: "history_unavailable",
      message: errorMessage(cause),
      cause,
    });
  }

  // 3. Resolve the candidate model id. Caller wins; fall back to employee
  // config. The final tier/media routing happens AFTER attachments are loaded
  // (W2) so `selectModel` can verify the model satisfies the turn's media.
  let hintedModelId = input.modelId;
  if (!hintedModelId) {
    let employee;
    try {
      employee = await ports.employee.loadEmployeeRuntimeConfig({
        orgId: input.orgId,
        employeeId: input.employeeId,
      });
    } catch (cause) {
      return err({
        kind: "validation",
        message: `Employee provider failed: ${errorMessage(cause)}`,
        cause,
      });
    }
    hintedModelId = employee.defaultModelId;
  }
  if (!hintedModelId) {
    return err({
      kind: "validation",
      message: "No modelId supplied and employee has no defaultModelId",
    });
  }

  // 4. Load attachments.
  let attachments;
  try {
    attachments = input.hasAttachments
      ? await ports.history.loadInboundAttachments({
          orgId: input.orgId,
          messageId: input.inputMessageId,
        })
      : [];
  } catch (cause) {
    return err({
      kind: "history_unavailable",
      message: `Attachment load failed: ${errorMessage(cause)}`,
      cause,
    });
  }

  // W2: tier-based model routing. `selectModel` applies the Opus/Sonnet/Haiku
  // task-kind defaults and the media-capability fallback. Caller-wins precedence
  // is preserved (the candidate id becomes `selectModel`'s `hintedModelId`); the
  // hint is only dropped when it cannot ingest an attachment's media kind.
  const modelId = resolveTurnModelId({
    hintedModelId,
    attachments,
  });

  // Assemble user content (the resolved model id decides native vs text parts).
  const userContent = await assembleUserContent({
    text: input.prompt,
    attachments,
    modelId,
    ctx: {
      orgId: input.orgId,
      employeeId: input.employeeId,
      conversationId: input.conversationId,
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    },
    messageId: input.inputMessageId,
  });

  // 5. Load skill context, design system, memory recall (best-effort with
  // observable failures via the Logger port; the loop continues with
  // null/empty values).
  const [skillContextSection, designSystem, digestHits] = await Promise.all([
    safeCall(logger, "skillContext.loadAvailableSkillsContext", () =>
      ports.skillContext.loadAvailableSkillsContext({
        orgId: input.orgId,
        employeeId: input.employeeId,
        conversationId: input.conversationId,
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      }),
    ),
    safeCall(logger, "designSystem.loadDesignSystem", () =>
      ports.designSystem.loadDesignSystem({
        orgId: input.orgId,
        employeeId: input.employeeId,
        conversationId: input.conversationId,
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      }),
    ),
    safeCall(logger, "memoryRead.recallDigest", () =>
      ports.memoryRead.recallDigest({
        scope: {
          kind: "employee",
          orgId: input.orgId,
          employeeId: input.employeeId,
        },
        query: input.prompt,
        limit: digestLimit,
        conversationId: input.conversationId,
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      }),
    ),
  ]);

  // 6. Build system instructions. When the wrapper supplies a PromptBuilder
  // we use it; otherwise the loop renders a compact default. Phase 16 will
  // land the rich `agent-system-prompt.ts` builder behind this port.
  const promptInput: PromptBuilderInput = {
    orgId: input.orgId,
    employeeId: input.employeeId,
    conversationId: input.conversationId,
    ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    userPrompt: input.prompt,
    digestSnippets: digestHits ?? [],
    designSystem: designSystem ?? null,
    skillContextSection: skillContextSection ?? null,
  };
  const instructions = await resolvePrompt(ports.promptBuilder, promptInput);

  // 7. Build tools.
  let tools;
  try {
    tools = await ports.toolRegistry.buildTools({
      orgId: input.orgId,
      employeeId: input.employeeId,
      conversationId: input.conversationId,
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      ...(input.localFileNodeId !== undefined
        ? { localFileNodeId: input.localFileNodeId }
        : {}),
      ...(input.localFileWorkspaceGrantId !== undefined
        ? {
            localFileWorkspaceGrantId: input.localFileWorkspaceGrantId,
          }
        : {}),
    });
  } catch (cause) {
    return err({
      kind: "tool_registry_failed",
      message: errorMessage(cause),
      cause,
    });
  }

  // W7: register the spawn_subagent tool + bind a real nested-loop runner when
  // the runtime opted in. The runner is built from THIS turn's ports (it derives
  // a tool-scoped child registry) and the spawn tool is merged into the ToolSet.
  // `enableSubagents` is intentionally NOT forwarded to the child run, so a
  // subagent never receives the spawn tool (no recursive fork-bombs).
  if (options.enableSubagents === true) {
    const subagentRunner = createSubagentRunner({
      parentPorts: ports,
      base: {
        orgId: input.orgId,
        employeeId: input.employeeId,
        conversationId: input.conversationId,
        ...(input.userId !== undefined ? { userId: input.userId } : {}),
        ...(modelId !== undefined ? { modelId } : {}),
      },
      now,
    });
    const spawnTool = createSpawnSubagentTool({
      runner: subagentRunner,
      parentAgentRunId: runId,
    });
    tools = { ...tools, ...spawnTool } as typeof tools;
  }

  const availableToolNames = Object.keys(tools);
  const capturedToolFinishKeys = new Set<string>();
  const onToolCallFinish =
    ports.evidenceCapture === undefined
      ? undefined
      : async (event: EvidenceToolCallFinishEvent): Promise<void> => {
          if (!event.success) return;
          const key = `${runId}:${event.toolCall.toolCallId}`;
          if (capturedToolFinishKeys.has(key)) return;
          capturedToolFinishKeys.add(key);
          const summary = summarizeToolResultForEvidence({
            tool: tools[event.toolCall.toolName],
            event,
            logger,
            runId,
          });
          const evidence = projectToolFinishEvidence({
            employeeId: input.employeeId,
            conversationId: input.conversationId,
            ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
            agentRunId: runId,
            event,
            ...(summary !== null ? { summary } : {}),
            createdAt: now(),
          });
          if (evidence === null) return;
          await captureEvidenceBestEffort({
            logger,
            port: ports.evidenceCapture,
            input: evidence,
            runId,
          });
        };
  const streamTools =
    onToolCallFinish === undefined
      ? tools
      : wrapToolsWithToolFinishCallback(tools, onToolCallFinish, now);

  // 8. Cancellation check before kicking the model stream.
  const preStreamCancel = await checkCancellation(ports);
  if (preStreamCancel !== null) return ok(preStreamCancel);

  // Assemble the messages array the model sees: history + new user turn.
  // M4: build the user-turn message with explicit type narrowing so we
  // do not need an `as` cast.
  const userTurnMessage = {
    role: "user" as const,
    content: userContent satisfies UserContent,
  };
  const seedMessages: readonly ModelMessage[] = [
    ...history,
    userTurnMessage,
  ];

  // 9. Run the model stream via the runtime's StreamWriter port.
  let streamResult;
  try {
    streamResult = await ports.streamWriter.runAgentStream({
      modelId,
      instructions,
      messages: seedMessages,
      tools: streamTools,
      maxOutputTokens,
      maxSteps,
      experimentalContext: identity,
      prepareStep: async ({ stepNumber, messages, steps }) => {
        const cancelled = await ports.cancellation.isCancelled();
        if (cancelled) {
          // Returning an empty activeTools list signals the model to stop
          // calling tools. The model still produces a final text step. The
          // outer loop maps the cancellation flag to a `cancelled` result
          // after stream finish.
          return { activeTools: [] };
        }
        // A gated tool may have suspended the turn from inside its execution
        // (the runtime's tool-executor hook flips the suspension signal when a
        // tool returns `interrupt_required`). Same mechanism as cancellation:
        // stop offering tools so the model winds down to a final text step; the
        // outer loop maps the suspension to a `suspended` result after finish.
        if (ports.suspension !== undefined) {
          const suspended = await ports.suspension.isSuspended();
          if (suspended) {
            return { activeTools: [] };
          }
        }
        const activeTools = selectTaskActiveToolNames({
          availableToolNames,
          stepNumber,
          priorToolNames: steps.flatMap((step) => stepToolNames(step)),
          loadedToolNames: loadedToolNamesFromSteps(steps),
        });
        // W6: context-window compaction. When the runtime supplies hooks, run
        // `assembleContext` first so the 80k-token trigger fires (keep-last-N
        // pruning + optional VFS offload/summary). Then layer the loop's
        // per-step `prepareStepMessages` pruning for the active-tool budget.
        const assembled = await assembleStepContext({
          hooks: ports.assembleContextHooks,
          agentRunId: runId,
          messages,
          logger,
        });
        const compactedMessages = prepareStepMessages<ModelMessage>(
          assembled,
        );
        const compactedChanged = compactedMessages !== messages;
        return {
          activeTools,
          ...(compactedChanged ? { messages: compactedMessages } : {}),
        };
      },
      onStepFinish: async (step) => {
        const toolNames = stepToolNames(step);
        if (toolNames.length > 0 && options.onToolStepFinish) {
          await options.onToolStepFinish(toolNames);
        }
      },
      ...(onToolCallFinish !== undefined ? { onToolCallFinish } : {}),
    });
  } catch (cause) {
    return err({
      kind: "model_stream_failed",
      message: errorMessage(cause),
      cause,
    });
  }

  // 10. Final cancellation check before persistence.
  const postStreamCancel = await checkCancellation(ports);
  if (postStreamCancel !== null) return ok(postStreamCancel);

  // 11. Best-effort post-stream port wiring (Work Item 2 / H1).
  // ---------------------------------------------------------------------
  // 11a. BillingMeter — record model token usage. Best-effort; failures
  // log via Logger but do not break the turn.
  try {
    await ports.billing.recordModelUsage({
      orgId: input.orgId,
      employeeId: input.employeeId,
      runId,
      modelId,
      ...(streamResult.totalUsage?.inputTokens !== undefined
        ? { inputTokens: streamResult.totalUsage.inputTokens }
        : {}),
      ...(streamResult.totalUsage?.outputTokens !== undefined
        ? { outputTokens: streamResult.totalUsage.outputTokens }
        : {}),
    });
  } catch (cause) {
    logger.warn("billing.recordModelUsage failed", {
      runId,
      error: errorMessage(cause),
    });
  }

  // 11b. ArtifactPromotionPort — scan assistant UI messages for
  // <artifact>...</artifact> blocks. For each one, build an evaluation
  // input, ask the policy whether to promote, and (if so) call promote().
  // The policy in agent-core defaults to skip-everything; cloud wrappers
  // can inject a real policy without changing the loop.
  let artifactSeq = 0;
  for (const uiMessage of streamResult.uiMessages) {
    if (uiMessage.role !== "assistant") continue;
    const text = uiMessageText(uiMessage);
    if (text.length === 0 || !text.includes("<artifact")) continue;
    const candidates = extractArtifactCandidates(text);
    for (const candidate of candidates) {
      artifactSeq += 1;
      const evalInput = {
        resultRefId: `${runId}:artifact:${artifactSeq}`,
        mimeType: candidate.mimeType,
        sizeBytes: candidate.sizeBytes,
        sourceToolName: "assistant_artifact_block",
        isUserFacing: true,
        explicitPromote: true,
        orgId: input.orgId,
        employeeId: input.employeeId,
        agentRunId: runId,
        ...(input.conversationId
          ? { conversationId: input.conversationId }
          : {}),
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      };
      let decision;
      try {
        decision = ports.artifactPromotion.policy.evaluate(evalInput);
      } catch (cause) {
        logger.warn("artifactPromotion.policy.evaluate threw", {
          runId,
          error: errorMessage(cause),
        });
        continue;
      }
      if (decision.kind !== "promote") {
        logger.info("artifact skipped by policy", {
          runId,
          reason: decision.reason,
        });
        continue;
      }
      // Build a draft from the candidate when the policy returns a bare
      // promote (no draft attached). The promotion policy contract allows
      // either shape; agent-core's default policy returns `skip` only.
      const draft: ArtifactDraft =
        "draft" in decision && decision.draft
          ? decision.draft
          : {
              orgId: input.orgId,
              employeeId: input.employeeId,
              ...(input.conversationId
                ? { conversationId: input.conversationId }
                : {}),
              ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
              title: candidate.title,
              summary: "",
              kind: candidate.kind,
              mimeType: candidate.mimeType,
              sizeBytes: candidate.sizeBytes,
              status: "draft",
              sourceTool: "assistant_artifact_block",
              provenance: {
                agentRunId: runId,
                resultRefId: evalInput.resultRefId,
              },
            };
      const promoteResult = await ports.artifactPromotion.promote({
        draft,
        orgId: input.orgId,
        employeeId: input.employeeId,
        conversationId: input.conversationId,
        agentRunId: runId,
      });
      if (!promoteResult.ok) {
        logger.warn("artifactPromotion.promote returned err", {
          runId,
          error: promoteResult.error.message,
        });
      }
    }
  }

  // 11c. ProjectionWriter — write the assistant timeline rows. The loop
  // calls writeMessageTimeline once per assistant UI message with an
  // idempotency key derived from (runId, seq, "message_timeline"). Empty
  // UI message ids are filtered out so the projection never sees blanks.
  const projectedIds: string[] = [];
  let projectionSeq = 0;
  for (const uiMessage of streamResult.uiMessages) {
    if (uiMessage.role !== "assistant") continue;
    const messageId = uiMessageId(uiMessage);
    if (messageId.length === 0) {
      logger.warn("projection skipped: empty uiMessage.id", { runId });
      continue;
    }
    projectionSeq += 1;
    const idempotencyKey = buildIdempotencyKey({
      agentRunId: runId,
      seq: projectionSeq,
      itemKind: "message_timeline",
    });
    if (idempotencyKey === null) {
      logger.warn("projection skipped: idempotency key too long", {
        runId,
        seq: projectionSeq,
      });
      continue;
    }
    const writeResult = await ports.projectionWriter.writeMessageTimeline(
      {
        eventType: "message.created",
        orgId: input.orgId,
        employeeId: input.employeeId,
        conversationId: input.conversationId,
        messageId,
        role: "assistant",
        kind: "chat",
      },
      idempotencyKey,
    );
    if (!writeResult.ok) {
      logger.warn("projectionWriter.writeMessageTimeline returned err", {
        runId,
        messageId,
        error: writeResult.error.kind,
      });
      continue;
    }
    projectedIds.push(messageId);
  }

  // 11d. MemoryWritePort — minimal extractor. We scan the user prompt for
  // a confirmation marker ("Remember:" line) and upsert it as a `context`
  // memory item. This is intentionally conservative; richer extraction
  // (LLM-based memory synthesis) is Phase 17+ work.
  for (const candidate of extractMemoryCandidatesFromPrompt(input.prompt)) {
    const draft: MemoryItemDraft = {
      orgId: input.orgId,
      employeeId: input.employeeId,
      type: "context",
      category: null,
      content: candidate,
      source: `agent-turn:${runId}`,
      confidence: 0.5,
      isActive: true,
      entity: null,
      sourceConversationId: input.conversationId,
      pinnedByUser: false,
      pinnedAt: null,
      modality: "fact",
      writtenBy: "agent",
    };
    const memResult = await ports.memoryWrite.upsert({
      scope: {
        kind: "employee",
        orgId: input.orgId,
        employeeId: input.employeeId,
      },
      draft,
    });
    if (!memResult.ok) {
      logger.warn("memoryWrite.upsert returned err", {
        runId,
        error: memResult.error.message,
      });
    }
  }

  // A gated tool may have suspended the turn for approval. We still ran the
  // post-stream projection above so the "approval pending" tool result + the
  // model's wind-down text are visible; here we surface the suspension so the
  // runtime maps the run to a waiting-approval outcome instead of a plain
  // success. The approval itself was already projected to the runtime's
  // approval surface by the tool-executor hook that flipped the signal.
  if (ports.suspension !== undefined) {
    const suspension = await ports.suspension.getSuspension();
    if (suspension !== null) {
      return ok({
        cancelled: false,
        suspended: true,
        suspension,
        projectedAssistantMessageIds: projectedIds,
        stepCount: streamResult.steps.length,
      });
    }
  }

  return ok({
    cancelled: false,
    projectedAssistantMessageIds: projectedIds,
    stepCount: streamResult.steps.length,
  });
}

// ---------------------------------------------------------------------------
// Helpers (private)
// ---------------------------------------------------------------------------

/**
 * W6 — best-effort context-window compaction for one `prepareStep`. When the
 * runtime supplied `assembleContextHooks`, runs `assembleContext` over the
 * step messages so the token-threshold trigger (and any VFS offload/summarize
 * hooks) fire. Returns the (possibly reduced) message list. Failures are logged
 * and fall through to the original messages — compaction must never break a
 * turn.
 */
async function assembleStepContext(args: {
  readonly hooks: RunAgentTurnPorts["assembleContextHooks"];
  readonly agentRunId: string;
  readonly messages: readonly ModelMessage[];
  readonly logger: Logger;
}): Promise<readonly ModelMessage[]> {
  if (args.hooks === undefined) return args.messages;
  // `assembleContext` caps the message list at 10k entries; skip past the cap
  // rather than reject the turn.
  if (args.messages.length > 10_000) return args.messages;
  try {
    const result = await assembleContext(
      { agentRunId: args.agentRunId, messages: [...args.messages] },
      args.hooks,
    );
    if (result.isErr()) {
      args.logger.warn("assembleContext returned err (continuing uncompacted)", {
        runId: args.agentRunId,
        error: result.error.kind,
      });
      return args.messages;
    }
    return result.value.messages as readonly ModelMessage[];
  } catch (cause) {
    args.logger.warn("assembleContext threw (continuing uncompacted)", {
      runId: args.agentRunId,
      error: errorMessage(cause),
    });
    return args.messages;
  }
}

async function checkCancellation(
  ports: RunAgentTurnPorts,
): Promise<RunAgentTurnResult | null> {
  const cancelled = await ports.cancellation.isCancelled();
  if (!cancelled) return null;
  const reason = await ports.cancellation.getReason();
  return { cancelled: true, reason };
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
    .join("; ");
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "unknown error";
}

/**
 * Best-effort port call. Failures still return `null` so the turn loop
 * proceeds with empty data (matches the legacy behavior), but the Logger
 * port now records the failure (H2 — silent swallow was the original bug).
 */
async function safeCall<T>(
  logger: Logger,
  portName: string,
  fn: () => Promise<T>,
): Promise<T | null> {
  try {
    return await fn();
  } catch (cause) {
    logger.warn(`${portName} failed (continuing with null)`, {
      error: errorMessage(cause),
    });
    return null;
  }
}

async function captureEvidenceBestEffort(args: {
  readonly logger: Logger;
  readonly port: EvidenceCapturePort | undefined;
  readonly input: EvidenceCaptureInput;
  readonly runId: string;
}): Promise<void> {
  if (args.port === undefined) return;
  try {
    const result = await args.port.upsert(args.input);
    if (!result.ok) {
      args.logger.warn("evidenceCapture.upsert returned err", {
        runId: args.runId,
        sourceKey: args.input.sourceKey,
        error: result.error.message,
      });
    }
  } catch (cause) {
    args.logger.warn("evidenceCapture.upsert threw", {
      runId: args.runId,
      sourceKey: args.input.sourceKey,
      error: errorMessage(cause),
    });
  }
}

function summarizeToolResultForEvidence(args: {
  readonly tool: unknown;
  readonly event: EvidenceToolCallFinishEvent;
  readonly logger: Logger;
  readonly runId: string;
}): ToolResultEvidenceSummary | null {
  if (!args.event.success) return null;
  const summarizer = getToolResultSummarizer(args.tool);
  if (summarizer === undefined) return null;
  try {
    return (
      summarizer(args.event.toolCall.input, args.event.output) ?? null
    );
  } catch (cause) {
    args.logger.warn("tool summarizeResult failed", {
      runId: args.runId,
      toolName: args.event.toolCall.toolName,
      error: errorMessage(cause),
    });
    return null;
  }
}

function wrapToolsWithToolFinishCallback(
  tools: ToolSet,
  callback: (event: EvidenceToolCallFinishEvent) => Promise<void>,
  now: () => number,
): ToolSet {
  const wrapped: Record<string, unknown> = {};
  let fallbackToolCallSeq = 0;
  for (const [toolName, tool] of Object.entries(tools)) {
    const executable = tool as { readonly execute?: unknown };
    if (typeof executable.execute !== "function") {
      wrapped[toolName] = tool;
      continue;
    }
    const execute = executable.execute as (
      input: unknown,
      options?: unknown,
    ) => unknown;
    wrapped[toolName] = {
      ...tool,
      execute(input: unknown, options?: unknown): unknown {
        const startedAt = now();
        const toolCallId =
          toolCallIdFromOptions(options) ??
          `${toolName}:unknown:${fallbackToolCallSeq += 1}`;
        const baseEvent = {
          toolCall: {
            toolCallId,
            toolName,
            input,
          },
        };
        try {
          const result = execute(input, options);
          if (isAsyncIterable(result)) {
            return wrapToolAsyncIterable(
              result,
              baseEvent,
              startedAt,
              now,
              callback,
            );
          }
          if (isPromiseLike(result)) {
            return result.then(
              async (output) => {
                await callback({
                  ...baseEvent,
                  success: true,
                  output,
                  durationMs: now() - startedAt,
                });
                return output;
              },
              async (caught: unknown) => {
                await callback({
                  ...baseEvent,
                  success: false,
                  error: caught,
                  durationMs: now() - startedAt,
                });
                throw caught;
              },
            );
          }
          void callback({
            ...baseEvent,
            success: true,
            output: result,
            durationMs: now() - startedAt,
          }).catch(() => undefined);
          return result;
        } catch (caught) {
          void callback({
            ...baseEvent,
            success: false,
            error: caught,
            durationMs: now() - startedAt,
          }).catch(() => undefined);
          throw caught;
        }
      },
    };
  }
  return wrapped as ToolSet;
}

function isPromiseLike<T = unknown>(value: unknown): value is PromiseLike<T> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

async function* wrapToolAsyncIterable(
  iterable: AsyncIterable<unknown>,
  baseEvent: {
    readonly toolCall: {
      readonly toolCallId: string;
      readonly toolName: string;
      readonly input: unknown;
    };
  },
  startedAt: number,
  now: () => number,
  callback: (event: EvidenceToolCallFinishEvent) => Promise<void>,
): AsyncIterable<unknown> {
  let output: unknown;
  try {
    for await (const part of iterable) {
      output = part;
      yield part;
    }
    await callback({
      ...baseEvent,
      success: true,
      output,
      durationMs: now() - startedAt,
    });
  } catch (caught) {
    await callback({
      ...baseEvent,
      success: false,
      error: caught,
      durationMs: now() - startedAt,
    });
    throw caught;
  }
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[
      Symbol.asyncIterator
    ] === "function"
  );
}

function toolCallIdFromOptions(options: unknown): string | null {
  if (options && typeof options === "object") {
    const record = options as {
      readonly toolCallId?: unknown;
      readonly id?: unknown;
    };
    const explicit = record.toolCallId ?? record.id;
    if (typeof explicit === "string" && explicit.trim().length > 0) {
      return explicit.trim();
    }
  }
  return null;
}

// W1: the shared default builder. Used when a runtime does not inject its own
// `promptBuilder`. The three production runtimes (desktop, cloud worker, Convex
// W4) all inject this same builder explicitly; this fallback keeps the loop
// robust for tests and any future caller without resurrecting the old flat
// `buildDefaultInstructions` string.
const DEFAULT_PROMPT_BUILDER: PromptBuilder = createDefaultPromptBuilder();

async function resolvePrompt(
  builder: PromptBuilder | undefined,
  input: PromptBuilderInput,
): Promise<string> {
  const active = builder ?? DEFAULT_PROMPT_BUILDER;
  return Promise.resolve(active.build(input));
}

function stepToolNames(step: unknown): string[] {
  if (step === null || typeof step !== "object") return [];
  const record = step as Record<string, unknown>;
  const candidates = [record.toolCalls, record.toolResults].filter(Array.isArray);
  const names: string[] = [];
  for (const candidate of candidates) {
    for (const item of candidate as readonly unknown[]) {
      if (item === null || typeof item !== "object") continue;
      const rec = item as { toolName?: unknown; toolCall?: { toolName?: unknown } };
      const name = rec.toolName ?? rec.toolCall?.toolName;
      if (typeof name === "string" && name.length > 0) names.push(name);
    }
  }
  return [...new Set(names)];
}

function uiMessageId(message: { id?: unknown }): string {
  return typeof message.id === "string" ? message.id : "";
}

function uiMessageText(message: UIMessage): string {
  const parts = (message as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) return "";
  const chunks: string[] = [];
  for (const part of parts) {
    if (part === null || typeof part !== "object") continue;
    const rec = part as { type?: unknown; text?: unknown };
    if (rec.type === "text" && typeof rec.text === "string") {
      chunks.push(rec.text);
    }
  }
  return chunks.join("");
}

/** Minimal artifact-block extractor mirroring `artifact-blocks.ts`. */
interface ArtifactCandidate {
  readonly title: string;
  readonly kind: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

const ARTIFACT_OPEN_RE = /<artifact\b([^>]*)>/gi;
const ARTIFACT_CLOSE = "</artifact>";

function extractArtifactCandidates(text: string): ArtifactCandidate[] {
  const candidates: ArtifactCandidate[] = [];
  ARTIFACT_OPEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ARTIFACT_OPEN_RE.exec(text)) !== null) {
    const openEnd = match.index + match[0].length;
    const closeIndex = text.indexOf(ARTIFACT_CLOSE, openEnd);
    if (closeIndex < 0) break;
    const body = text.slice(openEnd, closeIndex);
    const attrs = parseArtifactAttrs(match[1] ?? "");
    const kindRaw =
      attrs.kind ?? attrs.type ?? attrs.mediaType ?? "text/plain";
    const kind = normalizeArtifactKind(kindRaw);
    const mimeType = mimeForKind(kind, attrs.mediaType);
    const title =
      attrs.title ??
      attrs.name ??
      attrs.identifier ??
      `artifact-${candidates.length + 1}`;
    candidates.push({
      title: title.slice(0, 256),
      kind,
      mimeType,
      sizeBytes: new TextEncoder().encode(body).byteLength,
    });
  }
  return candidates;
}

const ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
function parseArtifactAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_RE.exec(raw)) !== null) {
    const name = match[1];
    if (name === undefined) continue;
    out[name] = match[2] ?? match[3] ?? "";
  }
  return out;
}

function normalizeArtifactKind(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("html")) return "html";
  if (lower.includes("markdown") || lower === "md") return "markdown";
  if (lower.includes("code") || lower.includes("javascript") || lower.includes("typescript")) {
    return "code";
  }
  return "html";
}

function mimeForKind(kind: string, override?: string): string {
  if (override && override.length > 0) return override.slice(0, 256);
  switch (kind) {
    case "markdown":
      return "text/markdown";
    case "code":
      return "text/plain";
    case "html":
    default:
      return "text/html";
  }
}

/**
 * Minimal memory extractor: looks for a `Remember:` prefix on a standalone
 * line in the user prompt and treats the remainder of the line as a memory
 * candidate. This is intentionally conservative; richer extraction will
 * land in Phase 17+ alongside the durable memory consolidation pipeline.
 */
const MEMORY_LINE_RE = /^\s*Remember:\s*(.+?)\s*$/gim;
function extractMemoryCandidatesFromPrompt(prompt: string): string[] {
  MEMORY_LINE_RE.lastIndex = 0;
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = MEMORY_LINE_RE.exec(prompt)) !== null) {
    const text = match[1];
    if (typeof text === "string" && text.length > 0) out.push(text);
  }
  return out;
}
