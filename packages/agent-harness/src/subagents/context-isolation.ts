// Subagent context isolation helper.
//
// Per DP-04-g (LOCKED) and docs/contracts/agent-harness-contract.md, the only
// state visible to a child subagent run is:
//   - the parent run id (for audit/event-log correlation),
//   - the verbatim `instructions` from the spawn input,
//   - the optional curated `relevantContext` string (NOT the parent message
//     history),
//   - the frozen set of `allowedToolNames`,
//   - the explicit `inheritedRefIds` list (scoped refs only).
//
// The parent's todos, memory, and full message history MUST NOT cross the
// boundary. This module enforces that by construction: the returned object
// has exactly the documented fields and nothing else, and is frozen at
// runtime so a downstream caller cannot graft extra fields onto the same
// reference.

import type { AgentRunId } from "../runtime/run-config.js";
import type { SubagentRunId, SubagentSpawnInput } from "./subagent-types.js";

export interface IsolatedContext {
  readonly subagentRunId: SubagentRunId;
  readonly parentAgentRunId: AgentRunId;
  readonly instructions: string;
  readonly relevantContext?: string;
  readonly allowedToolNames: ReadonlyArray<string>;
  readonly inheritedRefIds: ReadonlyArray<string>;
  // `parentTodos` is intentionally absent at the type level. The parent's
  // todo list, parent memory, and parent message history MUST NOT cross the
  // boundary. Encoding this as a missing field (rather than `never`) keeps
  // exact-keys structural typing honest and round-trips through JSON.
}

/**
 * Pure builder. Returns a frozen object containing exactly the documented
 * fields and nothing else. Does not read or copy any unrelated keys from
 * `input`. The `allowedToolNames` array is frozen so a child cannot extend
 * its own tool surface in-place.
 */
export function buildIsolatedContext(
  input: SubagentSpawnInput,
  subagentRunId: SubagentRunId,
): IsolatedContext {
  const allowedToolNames = Object.freeze([...input.allowedToolNames]);
  const inheritedRefIds = Object.freeze([...input.inheritedRefIds]);
  const isolated: IsolatedContext = {
    subagentRunId,
    parentAgentRunId: input.parentAgentRunId,
    instructions: input.instructions,
    ...(input.relevantContext === undefined
      ? {}
      : { relevantContext: input.relevantContext }),
    allowedToolNames,
    inheritedRefIds,
  };
  return Object.freeze(isolated);
}
