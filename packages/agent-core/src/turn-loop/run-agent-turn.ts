// Shared turn orchestration. Runs one agent turn against the supplied
// runtime ports and returns a typed Result. The loop:
//
//   1. Validates the input payload (Zod boundary parse).
//   2. Checks cancellation early.
//   3. Loads thread history via HistoryProvider.
//   4. Loads inbound attachments and assembles AI SDK UserContent parts.
//   5. Loads memory recall, design system, and skill context via ports.
//   6. Builds the system prompt (instructions).
//   7. Builds tools via ToolRegistry.
//   8. Selects activeTools per step via `prepare-task-step` helpers.
//   9. Invokes the runtime's StreamWriter.runAgentStream(...) — the loop
//      does not import `@workflow/ai` or `workflow` directly.
//  10. Persists assistant UI messages via the runtime wrapper's projection.
//  11. Returns the accumulated result.
//
// No imports from `workflow`, `@workflow/ai`, `electron`, `next`,
// `convex/_generated`, `better-sqlite3`, or app paths. The loop talks to
// vendor APIs only through the typed `ai` package types and the supplied
// ports.

import type { ModelMessage } from "ai";
import { z } from "zod";
import { buildRuntimeIdentityContext } from "../employees/identity-context.js";
import { err, ok, type Result } from "../memory/write/result.js";
import { assembleUserContent } from "./attachment-parts.js";
import {
  loadedToolNamesFromSteps,
  prepareStepMessages,
  selectTaskActiveToolNames,
} from "./prepare-task-step.js";
import {
  RunAgentTurnInputSchema,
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
  /**
   * Hook called whenever the loop detects a tool step finished. The runtime
   * wrapper can use this to update its own task projection or audit.
   */
  readonly onToolStepFinish?: (toolNames: readonly string[]) => Promise<void>;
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

  // Build identity context once. This shape flows to tool runtimes via the
  // AI SDK's `experimental_context` seam.
  const identity = buildRuntimeIdentityContext({
    orgId: input.orgId,
    employeeId: input.employeeId,
    userId: input.userId ?? null,
    conversationId: input.conversationId,
    taskId: input.taskId ?? null,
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

  // 3. Resolve model id. Caller wins; fall back to employee config.
  let modelId = input.modelId;
  if (!modelId) {
    const employee = await ports.employee.loadEmployeeRuntimeConfig({
      orgId: input.orgId,
      employeeId: input.employeeId,
    });
    modelId = employee.defaultModelId;
  }
  if (!modelId) {
    return err({
      kind: "validation",
      message: "No modelId supplied and employee has no defaultModelId",
    });
  }

  // 4. Load attachments & assemble user content.
  const attachments = input.hasAttachments
    ? await ports.history.loadInboundAttachments({
        orgId: input.orgId,
        messageId: input.inputMessageId,
      })
    : [];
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

  // 5. Load skill context, design system, memory recall (best-effort).
  const [skillContextSection, designSystem, digestHits] = await Promise.all([
    safeCall(() =>
      ports.skillContext.loadAvailableSkillsContext({
        orgId: input.orgId,
        employeeId: input.employeeId,
        conversationId: input.conversationId,
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      }),
    ),
    safeCall(() =>
      ports.designSystem.loadDesignSystem({
        orgId: input.orgId,
        employeeId: input.employeeId,
        conversationId: input.conversationId,
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      }),
    ),
    safeCall(() =>
      ports.memoryRead.recallDigest({
        scope: {
          kind: "employee",
          orgId: input.orgId,
          employeeId: input.employeeId,
        },
        query: input.prompt,
        limit: digestLimit,
      }),
    ),
  ]);

  // 6. Build minimal system instructions. The full prompt-fragment registry
  // lives in `packages/agent-core/src/prompts`. The turn loop composes a
  // compact runtime prompt: conversation/task framing, available memory,
  // optional design system / skill context.
  const instructions = buildInstructions({
    employeeId: input.employeeId,
    conversationId: input.conversationId,
    digestSnippets: digestHits ?? [],
    designSystem: designSystem ?? null,
    skillContextSection: skillContextSection ?? null,
  });

  // 7. Build tools.
  const tools = await ports.toolRegistry.buildTools({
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
  const availableToolNames = Object.keys(tools);

  // 8. Cancellation check before kicking the model stream.
  const preStreamCancel = await checkCancellation(ports);
  if (preStreamCancel !== null) return ok(preStreamCancel);

  // Assemble the messages array the model sees: history + new user turn.
  const userTurnMessage: ModelMessage = {
    role: "user",
    content: userContent,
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
      tools,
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
        const activeTools = selectTaskActiveToolNames({
          availableToolNames,
          stepNumber,
          priorToolNames: steps.flatMap((step) => stepToolNames(step)),
          loadedToolNames: loadedToolNamesFromSteps(steps),
        });
        const compactedMessages = prepareStepMessages<ModelMessage>(
          messages,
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

  // 11. Successful turn — return what was produced. Persistence of the
  // assistant UI messages is owned by the runtime wrapper because the
  // canonical persistence path differs (Convex mutation vs. SQLite ledger).
  return ok({
    cancelled: false,
    persistedAssistantMessageIds: streamResult.uiMessages.map(uiMessageId),
    stepCount: streamResult.steps.length,
  });
}

// ---------------------------------------------------------------------------
// Helpers (private)
// ---------------------------------------------------------------------------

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

async function safeCall<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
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

interface BuildInstructionsInput {
  readonly employeeId: string;
  readonly conversationId: string;
  readonly digestSnippets: readonly { readonly text: string; readonly score?: number }[];
  readonly designSystem: string | null;
  readonly skillContextSection: string | null;
}

function buildInstructions(input: BuildInstructionsInput): string {
  const digestBullets =
    input.digestSnippets.length > 0
      ? input.digestSnippets
          .slice(0, 5)
          .map((snippet) => `- ${snippet.text}`)
          .join("\n")
      : "(no relevant memory/RAG snippets found)";
  const designBlock = input.designSystem
    ? `\nDesign system:\n${input.designSystem}\n`
    : "";
  const skillBlock = input.skillContextSection
    ? `\n${input.skillContextSection}\n`
    : "";
  return [
    "You are an AI employee assisting an operator inside RevSmith.",
    `Employee: ${input.employeeId}.`,
    `Conversation: ${input.conversationId}.`,
    "",
    "Memory/RAG snippets (most relevant first):",
    digestBullets,
    designBlock,
    skillBlock,
  ]
    .filter((line) => line !== "")
    .join("\n");
}
