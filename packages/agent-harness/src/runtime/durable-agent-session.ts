import { DurableAgent } from "@workflow/ai/agent";
import type { DurableAgentOptions } from "@workflow/ai/agent";
import type { ToolSet } from "ai";
import { type Result, err, ok } from "neverthrow";
import { type HarnessError, toHarnessError } from "./errors.js";
import { type AgentRunId } from "./run-config.js";

export interface CreateDurableAgentSessionConfig<TTools extends ToolSet = ToolSet> {
  readonly agentRunId: AgentRunId;
  readonly agentOptions: DurableAgentOptions<TTools>;
}

export interface DurableAgentSession<TTools extends ToolSet = ToolSet> {
  readonly agentRunId: AgentRunId;
  stream(
    args: Parameters<DurableAgent<TTools>["stream"]>[0],
  ): ReturnType<DurableAgent<TTools>["stream"]>;
  getAgent(): DurableAgent<TTools>;
}

export function createDurableAgentSession<TTools extends ToolSet = ToolSet>(
  config: CreateDurableAgentSessionConfig<TTools>,
): Result<DurableAgentSession<TTools>, HarnessError> {
  let agent: DurableAgent<TTools>;
  try {
    agent = new DurableAgent<TTools>(config.agentOptions);
  } catch (cause: unknown) {
    return err(toHarnessError(cause));
  }

  const session: DurableAgentSession<TTools> = {
    agentRunId: config.agentRunId,
    stream(args) {
      return agent.stream(args);
    },
    getAgent(): DurableAgent<TTools> {
      return agent;
    },
  };
  return ok(session);
}
