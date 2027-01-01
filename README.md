# RevSmith Agent Computer

An agent can finish an action on a laptop and lose its connection before the server receives the update. RevSmith keeps a local SQLite ledger and an outbox of pending updates so the agent can resume after a restart.

## Follow a failed sync

1. The [restart tests](packages/agent-harness/src/local-state/__tests__/crash-restart-replay.test.ts) close and reopen the database, then check the saved events, snapshots and queue.
2. The [outbox tests](packages/agent-harness/src/local-state/__tests__/outbox-recovery-drain.test.ts) exercise recovery when a sync fails partway through.
3. The [queue processor](packages/agent-core/src/projection/flush-projection-queue.ts) handles delivery through a replaceable writer, which lets the tests simulate a remote service.

This extract includes the agent core, harness, capability protocol and shared types. The desktop app and hosted infrastructure are separate.

## Local checks

The typecheck covers the agent core. The test command runs the core and the SQLite local-state suites. These exercise recovery locally without a live cloud account. The SQLite driver may require a C++ compiler and Python if a prebuilt binary is unavailable.

Use Node.js 24.15 or later in the 24.x series and `pnpm@10.17.0`.

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
```

## About this history

This public extract follows changes to the selected components on the main branch. It preserves dates for the included revisions. The export filters private material, replaces commit messages with file summaries and uses non-deliverable addresses for historical contributors. These changes produce new commit IDs. The local checks above apply to the current version.
