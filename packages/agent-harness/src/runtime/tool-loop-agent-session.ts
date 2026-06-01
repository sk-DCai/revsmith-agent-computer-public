import { ToolLoopAgent } from "ai";
import type { ToolLoopAgentSettings, ToolSet } from "ai";
import { type Result, err, ok } from "neverthrow";
import { type HarnessError, toHarnessError } from "./errors.js";
import { type AgentRunId } from "./run-config.js";

// tool-loop-agent-session wraps the AI SDK `ToolLoopAgent` (from the cloud-safe
// `ai` package) the same way `durable-agent-session` wraps `@workflow/ai`'s
// `DurableAgent`.
//
// THE INVERSION (push -> pull):
//   - DurableAgent.stream({ messages, writable }) PUSHES chunks into a
//     `writable` the caller owns.
//   - ToolLoopAgent.stream(options) RETURNS a `StreamTextResult` the caller
//     PULLS from (`result.toUIMessageStream()`). It takes NO `writable`.
// Same event semantics on both runtimes — only the stream direction changes.
//
// CONVEX-SAFETY (W0.5): this module imports ONLY from `ai` + local safe modules
// (`./errors.js`, `./run-config.js`). It must NEVER import `@workflow/ai`,
// `workflow`, `better-sqlite3`, or any native/Node-only surface, because it is
// re-exported from the Convex-safe `convex-runtime` barrel and bundled into the
// Convex V8 isolate by W4's cloud action.

export interface CreateToolLoopAgentSessionConfig<TTools extends ToolSet = ToolSet> {
  readonly agentRunId: AgentRunId;
  readonly agentOptions: ToolLoopAgentSettings<never, TTools>;
}

export interface ToolLoopAgentSession<TTools extends ToolSet = ToolSet> {
  readonly agentRunId: AgentRunId;
  // Mirror `ToolLoopAgent<TTools>["stream"]` exactly via Parameters/ReturnType
  // — the same pattern `DurableAgentSession` uses for `DurableAgent["stream"]`.
  // (`ToolLoopAgentCallSettings` is not exported from `ai@6.0.188`, so we derive
  // the call-arg/result types from the class method itself.) The arg is
  // `ToolLoopAgentCallSettings & Prompt`; the result is the pull-based
  // `StreamTextResult` — there is NO `writable` parameter.
  stream(
    options: Parameters<ToolLoopAgent<never, TTools>["stream"]>[0],
  ): ReturnType<ToolLoopAgent<never, TTools>["stream"]>;
  getAgent(): ToolLoopAgent<never, TTools>;
}

export function createToolLoopAgentSession<TTools extends ToolSet = ToolSet>(
  config: CreateToolLoopAgentSessionConfig<TTools>,
): Result<ToolLoopAgentSession<TTools>, HarnessError> {
  let agent: ToolLoopAgent<never, TTools>;
  try {
    agent = new ToolLoopAgent<never, TTools>(config.agentOptions);
  } catch (cause: unknown) {
    return err(toHarnessError(cause));
  }

  const session: ToolLoopAgentSession<TTools> = {
    agentRunId: config.agentRunId,
    stream(options) {
      return agent.stream(options);
    },
    getAgent(): ToolLoopAgent<never, TTools> {
      return agent;
    },
  };
  return ok(session);
}
