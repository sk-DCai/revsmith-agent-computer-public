// Focused public subpath for the shared Node host adapter (Wave 2 Lane B1).
//
// Exposed via the `@revsmith/agent-harness/runtime-host` package export so the
// desktop + server host wrappers can import the host port interface and the
// AI SDK `fullStream` normalizer WITHOUT pulling the bare barrel (`index.ts`)
// and WITHOUT colliding with the parallel B2 type-move edits to that barrel.
//
// Contents:
//   - `runAgentTurnHost` host adapter port + thin composition skeleton (the
//     neutral seam desktop + server hosts both compose; delegates to the
//     injected `runAgentTurn`).
//   - the AI SDK `fullStream` -> `StepLedgerPart` normalizer.
//   - the canonical `StepLedgerPart` shape (mirrors the Convex
//     `agentRunStepParts.kind` durability spine).

export {
  type HostCanonicalStore,
  type HostCodexRuntimeAdapterConfig,
  type HostHotStore,
  type HostLease,
  type HostLeaseLostError,
  type HostRuntimeAdapter,
  type HostRuntimeAdapterKind,
  type HostStepLedger,
  type HostStreamSink,
  type RunAgentTurnDelegate,
  type RunAgentTurnHostInput,
  runAgentTurnHost,
} from "./runtime/run-agent-turn-host.js";

export {
  createFullStreamNormalizer,
  type FullStreamNormalizer,
} from "./stream/full-stream-normalizer.js";

export {
  type CodexAppServerSeam,
  CodexApprovalBroker,
  type CodexApprovalPersistencePort,
  buildCodexAppServerSettings,
  createCodexAppServerProvider,
  createCodexApprovalServerRequests,
  createCodexFullStreamNormalizer,
  type CodexFullStreamNormalizer,
} from "./runtime/codex/index.js";

export {
  STEP_PART_PREVIEW_MAX_LEN,
  type StepLedgerPart,
  type StepLedgerPartKind,
  StepLedgerPartKindSchema,
  StepLedgerPartSchema,
  type StepLedgerUsage,
  StepLedgerUsageSchema,
} from "./stream/step-ledger-part.js";
