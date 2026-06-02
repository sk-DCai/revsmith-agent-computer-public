// Subagent spawn contract.
//
// Defines the `SubagentRunner` interface and the public `spawnSubagent`
// boundary. The real runner — a nested `runAgentTurn` loop — is bound by the
// turn loop (`@revsmith/agent-core` `createSubagentRunner`, W7). The previous
// inert `createNotImplementedRunner` (which always returned a `not_implemented`
// tool_error) was deleted once that real runner landed.
//
// `spawnSubagent` is the public boundary; it validates `unknown` input,
// delegates to the injected runner, and re-validates the runner's success
// payload via `SubagentResultSchema` so a misbehaving runner cannot leak a
// malformed envelope to the host. Validation failures from both ends are
// reported as `HarnessError` per DP-04-i.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";
import {
  type SubagentResult,
  SubagentResultSchema,
  type SubagentSpawnInput,
  SubagentSpawnInputSchema,
} from "./subagent-types.js";

export type SubagentRunner = (
  input: SubagentSpawnInput,
) => Promise<Result<SubagentResult, HarnessError>>;

function normalizePath(
  path: ReadonlyArray<PropertyKey>,
): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

/**
 * Public boundary for subagent spawn. Validates the input shape, hands the
 * validated input to the injected runner, and re-validates the runner's
 * success payload before returning. Programmer errors from the runner are
 * NOT caught here; they bubble per DP-04-i and are converted at the public
 * boundary by `toHarnessError(unknown)`.
 */
export async function spawnSubagent(
  input: unknown,
  runner: SubagentRunner,
): Promise<Result<SubagentResult, HarnessError>> {
  const parsedInput = SubagentSpawnInputSchema.safeParse(input);
  if (!parsedInput.success) {
    const first = parsedInput.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? normalizePath(first.path) : [],
      message: first ? first.message : "invalid subagent spawn input",
    });
  }

  const runnerResult = await runner(parsedInput.data);
  if (runnerResult.isErr()) {
    return err(runnerResult.error);
  }

  const parsedResult = SubagentResultSchema.safeParse(runnerResult.value);
  if (!parsedResult.success) {
    const first = parsedResult.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? normalizePath(first.path) : [],
      message: first ? first.message : "invalid subagent result",
    });
  }
  return ok(parsedResult.data);
}
