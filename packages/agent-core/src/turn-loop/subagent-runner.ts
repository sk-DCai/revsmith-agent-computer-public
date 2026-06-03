// W7 — real subagent runner + spawn tool for the shared turn loop.
//
// `spawnSubagent` (in @revsmith/agent-harness) is the public boundary; before
// this module the ONLY runner bound to it was `createNotImplementedRunner`,
// which always returned a `not_implemented` tool_error — so spawning a subagent
// failed by construction, and the tool was never even registered.
//
// This module supplies:
//   1. `createSubagentRunner(...)` — a real `SubagentRunner` that runs a NESTED
//      `runAgentTurn` loop with an ISOLATED child context (the spawn input's
//      instructions + curated `relevantContext` only — never the parent's
//      message history, todos, or memory).
//   2. `createSpawnSubagentTool(...)` — the model-facing `spawn_subagent` tool.
//      Its input schema carries ONLY model-authored fields (instructions,
//      curated context, allowed tools, inherited refs). The `parentAgentRunId`
//      and the child ports are injected server-side and NEVER appear in the
//      schema — no runtime context / grants / creds are smuggled to the model.
//
// SECURITY — tool-scoping is ENFORCED here, not just declared. The child's
// ToolRegistry is wrapped so it can only ever build the intersection of the
// parent's tools and the spawn input's `allowedToolNames`. The spawn tool
// itself is always stripped from the child (no recursive fork-bombs) regardless
// of what the parent requested.

import { tool } from "ai";
import { err, ok } from "neverthrow";
import { z } from "zod";
import {
  type SubagentResult,
  SubagentRunIdSchema,
  type SubagentSpawnInput,
} from "@revsmith/capability-protocol";
import {
  type SubagentRunner,
  spawnSubagent,
} from "@revsmith/agent-harness/convex-runtime";
import { runAgentTurn } from "./run-agent-turn.js";
import type {
  RunAgentTurnInput,
  RunAgentTurnPorts,
  ToolRegistry,
} from "./types.js";
import type { ToolSet } from "ai";

const SPAWN_SUBAGENT_TOOL_NAME = "spawn_subagent";

// Hard ceiling on nested spawn depth so a misbehaving chain cannot recurse
// without bound even if a parent re-adds the spawn tool to a child's allow-list.
const DEFAULT_MAX_SUBAGENT_DEPTH = 1;

export interface CreateSubagentRunnerOptions {
  /**
   * The parent run's ports. The child reuses history-independent ports
   * (streamWriter, billing, projectionWriter, etc.) but gets a TOOL-SCOPED
   * registry derived from `parentPorts.toolRegistry`.
   */
  readonly parentPorts: RunAgentTurnPorts;
  /** Identity/conversation fields the child turn inherits from the parent. */
  readonly base: {
    readonly orgId: string;
    readonly employeeId: string;
    readonly conversationId: string;
    readonly userId?: string;
    readonly modelId?: string;
  };
  /** Child run-id factory. Defaults to `${parentRunId}:sub:${n}`. */
  readonly nextSubagentRunId?: () => string;
  /** Wall clock for durationMs. Defaults to `Date.now`. */
  readonly now?: () => number;
  /**
   * Current spawn depth (parent = 0). The runner refuses to spawn past
   * `maxDepth`. Used to break recursion.
   */
  readonly depth?: number;
  readonly maxDepth?: number;
}

/**
 * Wraps a parent ToolRegistry so the child can only build the intersection of
 * the parent's tools and `allowedToolNames`, with the spawn tool always removed.
 * This is the runtime enforcement of the schema-level tool-scoping contract.
 */
function scopeToolRegistry(
  parent: ToolRegistry,
  allowedToolNames: readonly string[],
): ToolRegistry {
  const allowed = new Set(allowedToolNames);
  return {
    buildTools: async (input) => {
      const full = await parent.buildTools(input);
      const scoped: Record<string, unknown> = {};
      for (const [name, def] of Object.entries(full)) {
        if (name === SPAWN_SUBAGENT_TOOL_NAME) continue; // no recursive spawn
        if (!allowed.has(name)) continue;
        scoped[name] = def;
      }
      return scoped as unknown as ToolSet;
    },
  };
}

function extractAssistantText(
  uiMessages: readonly { role?: unknown; parts?: unknown }[],
): string {
  const chunks: string[] = [];
  for (const message of uiMessages) {
    if (message.role !== "assistant") continue;
    const parts = message.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (part === null || typeof part !== "object") continue;
      const rec = part as { type?: unknown; text?: unknown };
      if (rec.type === "text" && typeof rec.text === "string") {
        chunks.push(rec.text);
      }
    }
  }
  return chunks.join("\n").trim();
}

/**
 * Builds a real `SubagentRunner`. The runner runs a nested `runAgentTurn` with
 * an isolated child input and a tool-scoped registry, then maps the loop result
 * into a `SubagentResult` envelope `spawnSubagent` re-validates.
 */
export function createSubagentRunner(
  options: CreateSubagentRunnerOptions,
): SubagentRunner {
  const now = options.now ?? ((): number => Date.now());
  const depth = options.depth ?? 0;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_SUBAGENT_DEPTH;
  let seq = 0;
  const nextSubagentRunId =
    options.nextSubagentRunId ??
    ((): string => {
      seq += 1;
      return `${options.parentPorts.runtimeMetadata.getRunId()}:sub:${seq}`;
    });

  const runner: SubagentRunner = async (input: SubagentSpawnInput) => {
    const startedAt = now();
    const subagentRunId = SubagentRunIdSchema.parse(nextSubagentRunId());

    if (depth >= maxDepth) {
      return err({
        kind: "tool_error",
        toolName: SPAWN_SUBAGENT_TOOL_NAME,
        code: "max_depth_exceeded",
        message: `subagent spawn refused: max depth ${maxDepth} reached`,
      });
    }

    // Build the ISOLATED child ports: scoped tools, fresh empty history (the
    // parent's history must NOT cross), and the curated `relevantContext` seeded
    // as a system message via the child's own history provider.
    const childPorts: RunAgentTurnPorts = {
      ...options.parentPorts,
      toolRegistry: scopeToolRegistry(
        options.parentPorts.toolRegistry,
        input.allowedToolNames,
      ),
      history: {
        loadHistory: async () =>
          input.relevantContext !== undefined &&
          input.relevantContext.length > 0
            ? [
                {
                  role: "system" as const,
                  content: input.relevantContext,
                },
              ]
            : [],
        loadInboundAttachments: async () => [],
      },
      runtimeMetadata: {
        getRunId: () => subagentRunId,
      },
    };

    const childInput: RunAgentTurnInput = {
      orgId: options.base.orgId,
      employeeId: options.base.employeeId,
      conversationId: options.base.conversationId,
      inputMessageId: `${subagentRunId}:in`,
      prompt: input.instructions,
      hasAttachments: false,
      agentRunId: subagentRunId,
      ...(options.base.userId !== undefined
        ? { userId: options.base.userId }
        : {}),
      ...(input.model?.modelId !== undefined
        ? { modelId: input.model.modelId }
        : options.base.modelId !== undefined
          ? { modelId: options.base.modelId }
          : {}),
      triggerType: "subagent",
    };

    const result = await runAgentTurn(childInput, childPorts);
    const durationMs = Math.max(0, Math.round(now() - startedAt));

    if (!result.ok) {
      return err({
        kind: "tool_error",
        toolName: SPAWN_SUBAGENT_TOOL_NAME,
        code: result.error.kind,
        message: result.error.message,
      });
    }

    const cancelled = result.value.cancelled;
    // The loop returns projected message ids, not the assistant body. We give
    // the parent a usable summary from the run outcome + the caller's expected
    // output marker (surfacing the child's full text is a deferred hardening
    // step — see the W7 report note).
    const summarySource = cancelled
      ? `Subagent cancelled${
          result.value.reason ? `: ${result.value.reason}` : ""
        }`
      : input.expectedOutput
        ? `Subagent completed. Expected output: ${input.expectedOutput}`
        : "Subagent completed.";

    const subagentResult: SubagentResult = {
      subagentRunId,
      summary: summarySource.slice(0, 8000),
      resultRefIds: [...input.inheritedRefIds].slice(0, 50),
      durationMs,
      terminated: cancelled,
    };

    return ok(subagentResult);
  };

  return runner;
}

// ---------------------------------------------------------------------------
// Model-facing spawn tool
// ---------------------------------------------------------------------------

/**
 * The model-facing input schema for `spawn_subagent`. Deliberately a SUBSET of
 * `SubagentSpawnInput`: `parentAgentRunId` is injected server-side (never
 * model-authored), and grants/creds/identity never appear here.
 */
const SpawnSubagentToolInputSchema = z
  .object({
    instructions: z
      .string()
      .min(1)
      .max(8000)
      .describe("Standalone instructions for the child agent."),
    relevantContext: z
      .string()
      .max(20000)
      .optional()
      .describe(
        "A compact, curated context summary for the child. The parent's full history is NOT shared.",
      ),
    expectedOutput: z
      .string()
      .max(2000)
      .optional()
      .describe("What the child should return."),
    allowedToolNames: z
      .array(z.string().regex(/^[a-z][a-z0-9_]{1,62}$/))
      .max(100)
      .describe("snake_case tool names the child may use."),
    inheritedRefIds: z
      .array(z.string().min(1))
      .max(100)
      .default([])
      .describe("Result-ref ids to scope into the child."),
  })
  .strict();

export type SpawnSubagentToolInput = z.infer<
  typeof SpawnSubagentToolInputSchema
>;

export interface CreateSpawnSubagentToolOptions {
  readonly runner: SubagentRunner;
  /** Injected server-side; NOT part of the model-facing schema. */
  readonly parentAgentRunId: string;
}

/**
 * Builds the `spawn_subagent` AI SDK tool. On execute it merges the injected
 * `parentAgentRunId` with the model-authored fields and runs the boundary
 * `spawnSubagent(input, runner)`, returning a JSON-serializable envelope.
 */
export function createSpawnSubagentTool(
  options: CreateSpawnSubagentToolOptions,
): ToolSet {
  return {
    [SPAWN_SUBAGENT_TOOL_NAME]: tool({
      description:
        "Spawn an isolated child agent to handle a self-contained subtask. " +
        "The child sees only your instructions and curated context — not this " +
        "conversation's history. Returns a short summary when it finishes.",
      inputSchema: SpawnSubagentToolInputSchema,
      execute: async (modelInput: SpawnSubagentToolInput) => {
        const spawnInput = {
          parentAgentRunId: options.parentAgentRunId,
          instructions: modelInput.instructions,
          allowedToolNames: modelInput.allowedToolNames,
          inheritedRefIds: modelInput.inheritedRefIds,
          ...(modelInput.relevantContext !== undefined
            ? { relevantContext: modelInput.relevantContext }
            : {}),
          ...(modelInput.expectedOutput !== undefined
            ? { expectedOutput: modelInput.expectedOutput }
            : {}),
        };
        const result = await spawnSubagent(spawnInput, options.runner);
        if (result.isErr()) {
          return {
            ok: false as const,
            error: result.error,
          };
        }
        return {
          ok: true as const,
          subagentRunId: result.value.subagentRunId,
          summary: result.value.summary,
          resultRefIds: result.value.resultRefIds,
          durationMs: result.value.durationMs,
          terminated: result.value.terminated,
        };
      },
    }),
  } as unknown as ToolSet;
}

export { SPAWN_SUBAGENT_TOOL_NAME };
