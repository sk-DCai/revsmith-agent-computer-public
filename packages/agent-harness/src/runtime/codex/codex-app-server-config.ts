// Codex app-server provider factory + baseline config scaffold (Wave 3 Lane C3,
// STREAM HALF). Constructs `createCodexAppServer` in the `codexAppServer`
// transport mode — the TRUE delta-streaming mode with `serverRequests`
// approvals (NOT `codexExec`, which delivers the whole response in one chunk;
// `codexCli` is a back-compat alias for exec mode — do not use it). The
// provider targets AI SDK v6 `LanguageModelV3` and is consumed through
// `streamText().fullStream`; its parts are normalized by
// `codex-full-stream-normalizer.ts`.
//
// APPROVAL SEAM FOR C4 (lane C4 adds the approval half ON TOP of this branch):
// the approval handler (`serverRequests.onCommandExecutionApproval` and the
// other `serverRequests.*` callbacks) is INTENTIONALLY NOT implemented here.
// C4 plugs it in by passing `serverRequests` through
// `CodexAppServerSeam.serverRequests` into `buildCodexAppServerSettings()`.
// This module owns the durability-critical baseline (threadMode/persist/
// approvalPolicy/sandboxPolicy/autoApprove=false/timeouts) so C4 only adds the
// blocking JSON-RPC handler that persists a RevSmith approval/tool-intent row
// before returning a `{ decision }` object. Nothing else about the config
// shape needs to change in C4.
//
// Config baseline is the durability plan's "CodexStreamWriter Spike":
//   threadMode: 'persistent', persistExtendedHistory: true,
//   approvalPolicy: 'on-request', sandboxPolicy: 'workspace-write',
//   autoApprove: false, includeRawChunks: true,
//   requestTimeoutMs: 120_000, idleTimeoutMs: 300_000.

import {
  type CodexAppServerProvider,
  type CodexAppServerRequestHandlers,
  type CodexAppServerSettings,
  createCodexAppServer,
} from "ai-sdk-provider-codex-cli";

/** Provider-options metadata key the Codex app-server provider reads/writes. */
export const CODEX_APP_SERVER_PROVIDER_KEY = "codex-app-server" as const;

/**
 * Durability-critical baseline for RevSmith Codex app-server runs, taken from
 * the plan's CodexStreamWriter Spike. Frozen so callers cannot mutate the
 * shared defaults in place (immutability discipline).
 *
 * `autoApprove` is FALSE on purpose: the no-handler fallback silently
 * accepts/declines, which would bypass RevSmith's durable approval ledger. C4
 * supplies the explicit blocking handler; until then a Codex run with
 * `approvalPolicy: 'on-request'` and no handler will rely on the provider's
 * own no-handler behavior (acceptable for the stream-half scaffold, which is
 * never wired to a live caller — see lane note).
 */
export const CODEX_APP_SERVER_BASELINE: Readonly<CodexAppServerSettings> =
  Object.freeze({
    threadMode: "persistent",
    persistExtendedHistory: true,
    approvalPolicy: "on-request",
    sandboxPolicy: "workspace-write",
    autoApprove: false,
    includeRawChunks: true,
    requestTimeoutMs: 120_000,
    idleTimeoutMs: 300_000,
  } satisfies CodexAppServerSettings);

/**
 * The seam C4 plugs into. Everything here is OPTIONAL and additive on top of
 * {@link CODEX_APP_SERVER_BASELINE}:
 *
 * - `serverRequests` — **C4's approval-handler injection point.** C4 passes a
 *   `CodexAppServerRequestHandlers` whose `onCommandExecutionApproval` (and
 *   other `serverRequests.*` callbacks) persists a RevSmith approval/tool-intent
 *   row and returns the `{ decision }` object. C3 leaves it undefined.
 * - `cwd` / `codexPath` / `env` — sandbox-scoped process placement (the server
 *   run must stay inside the Daytona sandbox; C2 owns wiring those values).
 * - `overrides` — any additional `CodexAppServerSettings` the caller needs that
 *   layer over the baseline (e.g. `resume`, `developerInstructions`,
 *   `mcpServers`). Applied AFTER the baseline, BEFORE `serverRequests`.
 */
export interface CodexAppServerSeam {
  /**
   * C4 APPROVAL HANDLER SEAM. Left undefined by the C3 stream-half scaffold.
   * When C4 supplies it, it rides straight through onto the provider settings
   * and Codex treats it as a synchronous blocking approval gate.
   */
  readonly serverRequests?: CodexAppServerRequestHandlers;
  /** Working directory for the spawned Codex process (Daytona-scoped). */
  readonly cwd?: string;
  /** Path to the Codex CLI binary (image-pinned in production). */
  readonly codexPath?: string;
  /** Isolated process env (e.g. a scoped `CODEX_HOME`). */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Additional settings layered over the baseline. Used for per-run knobs the
   * baseline does not fix (resume threadId, developer instructions, etc.).
   * `serverRequests` here is ignored in favor of the explicit field above so
   * the C4 seam stays unambiguous.
   */
  readonly overrides?: Readonly<Omit<CodexAppServerSettings, "serverRequests">>;
}

/**
 * Compose the effective `CodexAppServerSettings` from the frozen baseline plus
 * the seam. Pure: returns a NEW object, never mutates the baseline. The
 * `serverRequests` field is attached last so C4's handler always wins, and is
 * omitted entirely when C3 leaves the seam empty (so the provider sees no
 * `serverRequests` key rather than `undefined`).
 */
export function buildCodexAppServerSettings(
  seam: CodexAppServerSeam = {},
): CodexAppServerSettings {
  const settings: CodexAppServerSettings = {
    ...CODEX_APP_SERVER_BASELINE,
    ...seam.overrides,
    ...(seam.cwd !== undefined ? { cwd: seam.cwd } : {}),
    ...(seam.codexPath !== undefined ? { codexPath: seam.codexPath } : {}),
    ...(seam.env !== undefined ? { env: { ...seam.env } } : {}),
  };
  // C4 seam: only attach the handler set when present. Keeping it off the
  // object when absent means `autoApprove: false` + no handler is explicit,
  // not an accidental `serverRequests: undefined`.
  if (seam.serverRequests !== undefined) {
    settings.serverRequests = seam.serverRequests;
  }
  return settings;
}

/**
 * Construct the Codex app-server provider with the RevSmith baseline applied as
 * `defaultSettings`. The returned provider maintains a shared JSON-RPC process;
 * the caller MUST `provider.close()` / `provider.dispose()` when finished
 * (ownership belongs to the host adapter / C2, not this factory).
 *
 * The provider is consumed via the AI SDK: `provider(modelId)` yields a
 * `LanguageModelV3` for `streamText({ model, ... })`; the normalizer binds to
 * `result.fullStream`.
 */
export function createCodexAppServerProvider(
  seam: CodexAppServerSeam = {},
): CodexAppServerProvider {
  return createCodexAppServer({
    defaultSettings: buildCodexAppServerSettings(seam),
  });
}
