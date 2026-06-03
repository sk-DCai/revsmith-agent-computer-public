// Codex app-server runtime adapter (Wave 3 Lane C3, stream half).
//
// Public surface for the Codex adapter. C4 adds the approval half on top of
// this branch and plugs its `serverRequests` handler through
// `CodexAppServerSeam.serverRequests` into `buildCodexAppServerSettings` /
// `createCodexAppServerProvider` — no change to this barrel's exports needed
// for the seam (C4 may add an approval-handler export here later).

export {
  CODEX_APP_SERVER_BASELINE,
  CODEX_APP_SERVER_PROVIDER_KEY,
  type CodexAppServerSeam,
  buildCodexAppServerSettings,
  createCodexAppServerProvider,
} from "./codex-app-server-config.js";
export {
  type CodexFinishCorrelation,
  extractCodexFinishCorrelation,
  extractCodexItemId,
} from "./codex-correlation.js";
export {
  type CodexFullStreamNormalizer,
  createCodexFullStreamNormalizer,
} from "./codex-full-stream-normalizer.js";
