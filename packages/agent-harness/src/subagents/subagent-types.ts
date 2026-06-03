// Subagent input/result schemas and the SubagentRunId brand.
//
// The subagent contract type-schemas (`SubagentRunIdSchema` + `SubagentRunId`,
// `SubagentSpawnInputSchema` + `SubagentSpawnInput`, `SubagentResultSchema` +
// `SubagentResult`) are now DEFINED in the zod-only
// `@revsmith/capability-protocol` leaf (`subagent-contract.ts`, W2-B2 boundary
// move) so agent-core's turn-loop subagent-runner validates against
// `SubagentRunIdSchema` from the leaf instead of through the harness bare
// barrel. They are pure zod with no neverthrow / `HarnessError` / runtime
// coupling. The RUNTIME mechanics stay in the harness: `spawnSubagent` /
// `createSubagentRunner` (`subagents/spawn.ts`) and `buildIsolatedContext`
// (`subagents/context-isolation.ts`).
//
// Re-exported here so existing harness-internal importers (and the harness
// barrel) keep their import paths unchanged.
export {
  SubagentResultSchema,
  SubagentRunIdSchema,
  SubagentSpawnInputSchema,
} from "@revsmith/capability-protocol";
export type {
  SubagentResult,
  SubagentRunId,
  SubagentSpawnInput,
} from "@revsmith/capability-protocol";
