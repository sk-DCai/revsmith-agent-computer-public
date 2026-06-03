// Codex app-server runtime adapter (Wave 3 Lane C3, stream half).
//
// Public surface for the Codex adapter. C4 (approval half) adds the blocking
// `serverRequests` approval handler + the durable approval broker on top of
// C3's stream-half scaffold. The handler is plugged through
// `CodexAppServerSeam.serverRequests` into `buildCodexAppServerSettings` /
// `createCodexAppServerProvider`.

export {
  CODEX_APP_SERVER_BASELINE,
  CODEX_APP_SERVER_PROVIDER_KEY,
  type CodexAppServerSeam,
  buildCodexAppServerSettings,
  createCodexAppServerProvider,
} from "./codex-app-server-config.js";
export {
  CodexApprovalBroker,
  type CodexApprovalBrokerClock,
  type CodexApprovalBrokerState,
  type CodexApprovalDecision,
  type CodexApprovalOutcome,
  CodexApprovalWaitError,
  type CodexApprovalWaitErrorReason,
  type WaitForDecisionOptions,
} from "./codex-approval-broker.js";
export {
  type CodexApprovalCorrelation,
  type CodexApprovalCreateArgs,
  type CodexApprovalHandlerOptions,
  type CodexApprovalKind,
  type CodexApprovalPersistencePort,
  type CodexApprovalResolveArgs,
  createCodexApprovalServerRequests,
  type SweepOrphanedApprovalsResult,
  sweepOrphanedApprovalsOnBoot,
} from "./codex-approval-handler.js";
export {
  type CodexFinishCorrelation,
  extractCodexFinishCorrelation,
  extractCodexItemId,
} from "./codex-correlation.js";
export {
  type CodexFullStreamNormalizer,
  createCodexFullStreamNormalizer,
} from "./codex-full-stream-normalizer.js";
