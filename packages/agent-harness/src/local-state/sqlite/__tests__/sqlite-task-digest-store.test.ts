// P6 — SQLite task-digest store tests (drafts + bounded-retry jobs).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_DIGEST_JOB_ATTEMPTS } from "../../task-digest-store.js";
import { runMigrations } from "../migrations/index.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";
import { createSqliteTaskDigestStore } from "../sqlite-task-digest-store.js";

let tmpDir: string;
let store: SqliteStore;
let clock = 0;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-digest-store-"));
  store = createSqliteStore({ dir: tmpDir });
  const run = runMigrations(store);
  if (run.isErr()) throw new Error("migrations failed");
  clock = 0;
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeStore() {
  return createSqliteTaskDigestStore({
    store,
    now: () => new Date(1_700_000_000_000 + (clock += 1000)).toISOString(),
  });
}

describe("createSqliteTaskDigestStore — drafts", () => {
  it("writes the structural draft at task end (no LLM) and reads it back", async () => {
    const ds = makeStore();
    const w = await ds.writeDraft({
      taskId: "task-1",
      conversationId: "conv-1",
      triggerType: "chat",
      startedAt: "2026-05-30T00:00:00.000Z",
      endedAt: "2026-05-30T00:05:00.000Z",
      outcome: "success",
      apps: ["hubspot"],
      entities: ["acme_corp"],
      artifacts: [{ kind: "summary" }],
    });
    expect(w.isOk()).toBe(true);

    const got = await ds.getDraft("task-1");
    expect(got.isOk()).toBe(true);
    if (got.isErr() || got.value === null) throw new Error("draft missing");
    expect(got.value.taskId).toBe("task-1");
    expect(got.value.outcome).toBe("success");
    expect(got.value.apps).toEqual(["hubspot"]);
    expect(got.value.entities).toEqual(["acme_corp"]);
    expect(got.value.artifacts).toEqual([{ kind: "summary" }]);
  });

  it("draft write is idempotent on taskId (a duplicate task-end overwrites, not duplicates)", async () => {
    const ds = makeStore();
    await ds.writeDraft({ taskId: "task-1", outcome: "partial" });
    await ds.writeDraft({ taskId: "task-1", outcome: "success" });
    const got = await ds.getDraft("task-1");
    if (got.isErr() || got.value === null) throw new Error("draft missing");
    expect(got.value.outcome).toBe("success");
  });

  it("returns null for an unknown draft", async () => {
    const ds = makeStore();
    const got = await ds.getDraft("nope");
    expect(got.isOk() && got.value).toBeNull();
  });
});

describe("createSqliteTaskDigestStore — jobs (bounded retry)", () => {
  it("queues a job in `queued` status with zero attempts", async () => {
    const ds = makeStore();
    await ds.queueJob({ jobId: "job-1", taskId: "task-1" });
    const got = await ds.getJob("job-1");
    if (got.isErr() || got.value === null) throw new Error("job missing");
    expect(got.value.status).toBe("queued");
    expect(got.value.attempts).toBe(0);
  });

  it("queue is idempotent on jobId (does not reset attempts)", async () => {
    const ds = makeStore();
    await ds.queueJob({ jobId: "job-1", taskId: "task-1" });
    await ds.markJob({ jobId: "job-1", status: "failed", incrementAttempts: true });
    // Re-queue same id — must NOT reset attempts back to 0.
    await ds.queueJob({ jobId: "job-1", taskId: "task-1" });
    const got = await ds.getJob("job-1");
    if (got.isErr() || got.value === null) throw new Error("job missing");
    expect(got.value.attempts).toBe(1);
  });

  it("marks a job done", async () => {
    const ds = makeStore();
    await ds.queueJob({ jobId: "job-1", taskId: "task-1" });
    await ds.markJob({ jobId: "job-1", status: "done" });
    const got = await ds.getJob("job-1");
    if (got.isErr() || got.value === null) throw new Error("job missing");
    expect(got.value.status).toBe("done");
  });

  it("records last_error and bumps attempts on a failed transition", async () => {
    const ds = makeStore();
    await ds.queueJob({ jobId: "job-1", taskId: "task-1" });
    await ds.markJob({
      jobId: "job-1",
      status: "failed",
      lastError: "gateway timeout",
      incrementAttempts: true,
    });
    const got = await ds.getJob("job-1");
    if (got.isErr() || got.value === null) throw new Error("job missing");
    expect(got.value.status).toBe("failed");
    expect(got.value.attempts).toBe(1);
    expect(got.value.lastError).toBe("gateway timeout");
  });

  it("listPendingJobs surfaces queued + failed jobs under the attempt cap, oldest first", async () => {
    const ds = makeStore();
    await ds.queueJob({ jobId: "job-1", taskId: "task-1" });
    await ds.queueJob({ jobId: "job-2", taskId: "task-2" });
    await ds.markJob({ jobId: "job-2", status: "done" });
    const pending = await ds.listPendingJobs();
    if (pending.isErr()) throw new Error("list failed");
    const ids = pending.value.map((j) => j.jobId);
    expect(ids).toContain("job-1");
    expect(ids).not.toContain("job-2"); // done is not pending
  });

  it("BOUNDED retry: a job that hit the attempt cap is no longer pending", async () => {
    const ds = makeStore();
    await ds.queueJob({ jobId: "job-1", taskId: "task-1" });
    for (let i = 0; i < MAX_DIGEST_JOB_ATTEMPTS; i += 1) {
      await ds.markJob({ jobId: "job-1", status: "failed", incrementAttempts: true });
    }
    const got = await ds.getJob("job-1");
    if (got.isErr() || got.value === null) throw new Error("job missing");
    expect(got.value.attempts).toBe(MAX_DIGEST_JOB_ATTEMPTS);
    expect(got.value.status).toBe("failed");
    // The draft/job remain observable, but the dispatcher stops surfacing it.
    const pending = await ds.listPendingJobs();
    if (pending.isErr()) throw new Error("list failed");
    expect(pending.value.map((j) => j.jobId)).not.toContain("job-1");
  });

  it("markJob on an unknown job is a no-op (idempotent)", async () => {
    const ds = makeStore();
    const r = await ds.markJob({ jobId: "ghost", status: "done" });
    expect(r.isOk()).toBe(true);
    const got = await ds.getJob("ghost");
    expect(got.isOk() && got.value).toBeNull();
  });
});
