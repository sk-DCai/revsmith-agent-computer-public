// W6 — context-window compaction for the shared turn loop.
//
// Before this, the live turn loop had NO context-window management: long
// conversations grew unbounded until the provider rejected the request. The
// `assembleContext` / `summarizeHistory` / `truncateToolArgs` pipeline (the
// 80k-token trigger, keep-last-10, VFS offload) was built + tested in
// `@revsmith/agent-harness` but no caller ever passed `AssembleContextHooks`
// into a runtime session, so the trigger never fired.
//
// This module supplies the SEAM: a default `AssembleContextHooks` whose
// `compactMessages` fires the 80k-token threshold and, when over, applies the
// loop's existing AI-SDK-aware `prepareStepMessages` pruner (keep-last-N,
// tool-pair-safe). The async summarize/offload half of the pipeline needs a
// real per-run VFS + a `generateText` fn; a runtime that has those can inject
// its own richer hooks (see `RunAgentTurnPorts.assembleContextHooks`). The
// default below is VFS-free and safe for every runtime.
//
// SHAPE NOTE: the harness `createCompactMessages` hook operates on
// `HarnessMessage` (which requires a per-message `id` and a top-level
// `toolCallId` on tool messages). AI SDK `ModelMessage`s carry neither, so
// feeding them through the harness hook would mis-drop tool messages. We
// therefore implement a ModelMessage-aware `compactMessages` here that delegates
// to `prepareStepMessages` (which uses the AI SDK `pruneMessages` primitive and
// understands `ModelMessage` tool pairing).

import type { ModelMessage } from "ai";
import { type AssembleContextHooks } from "@revsmith/capability-protocol";
import {
  createThresholdPolicy,
  estimateTokens,
  type CompactionThresholdPolicy,
} from "@revsmith/agent-harness/convex-runtime";
import { prepareStepMessages } from "./prepare-task-step.js";

export interface CreateDefaultCompactionHooksOptions {
  /**
   * Token-threshold policy. Defaults to the harness default (100k limit, 0.8
   * trigger ratio → fires at 80k estimated tokens, keep-last-10).
   */
  readonly policy?: CompactionThresholdPolicy;
  /**
   * Number of trailing messages that keep full content after a compaction
   * fires. Defaults to the threshold policy's `recentMessagesToKeep`.
   */
  readonly recentMessagesToKeep?: number;
}

/**
 * Builds the default, VFS-free `AssembleContextHooks` for the turn loop. Only
 * the synchronous `compactMessages` hook is supplied:
 *   - estimate tokens over the message list (char/4 heuristic),
 *   - when at/above the 80k-token trigger, prune via `prepareStepMessages`
 *     (AI-SDK `pruneMessages`: drops stale tool content before the last N
 *     messages, strips non-final reasoning, preserves tool-call/result pairs).
 *
 * `summarizeHistory` / `offloadHistory` are intentionally omitted — they require
 * a real VFS + model and are runtime-supplied (a follow-up for the desktop
 * runtime, which owns a per-run VFS).
 */
export function createDefaultCompactionHooks(
  options: CreateDefaultCompactionHooksOptions = {},
): AssembleContextHooks {
  const policy = options.policy ?? createThresholdPolicy();
  const recentMessagesToKeep =
    options.recentMessagesToKeep ?? policy.recentMessagesToKeep;

  return {
    compactMessages: (messages) => {
      const estimated = estimateTokens(messages);
      if (!policy.shouldCompact(estimated)) {
        return messages;
      }
      // `prepareStepMessages` is generic and AI-SDK-aware; the loop only ever
      // passes ModelMessage arrays here.
      return prepareStepMessages(messages as readonly ModelMessage[], {
        toolRetentionMessages: recentMessagesToKeep,
      });
    },
  };
}
