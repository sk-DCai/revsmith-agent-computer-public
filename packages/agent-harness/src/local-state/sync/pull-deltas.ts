// Pull-and-apply mechanism for delta sync (P3 — mutable-entity delta sync).
//
// This is the reusable HALF of the desktop pull driver: it owns the
// pull→validate→apply→advance-cursor loop so the desktop agent-host file stays
// thin composition (contract §5 mechanics live in the harness; the app only
// wires the Convex client + the SqliteLocalState). It is runtime-agnostic — it
// takes a `DeltaSource` callable, NOT a Convex client — so it is unit-testable
// without Electron or a live Convex deployment.
//
// Boundary: this imports the delta DTO schemas from `@revsmith/capability-protocol`
// (agent-harness → capability-protocol is allowed) and re-validates every pulled
// row at the seam (R9 / contract §6 — Zod at the boundary) before applying it.
// A row that fails validation is skipped (not applied) and reported, so one bad
// row never poisons the batch or stalls the cursor on the good rows before it.

import {
  type MutableDelta,
  MutableDeltaSchema,
} from "@revsmith/capability-protocol";
import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../../runtime/errors.js";
import {
  type ApplyDeltaRow,
  type GraphSyncFields,
  type LocalSyncStore,
  type SyncFamily,
  syncCursorScopeKey,
} from "./local-sync-store.js";

/**
 * One page of mutable deltas as returned by a Convex `listDeltaSince` query.
 * `rows` are opaque (unknown) here — `pullMutableFamily` validates each with the
 * DTO schema. `nextRev` is the cursor to persist (null ⇒ empty page).
 */
export interface DeltaPage {
  readonly rows: readonly unknown[];
  readonly nextRev: number | null;
}

/**
 * Fetch one delta page for a family + scope since a cursor. The desktop driver
 * binds this to a Convex `query(api.<family>.listDeltaSince, ...)` call.
 */
export type DeltaSource = (args: {
  readonly family: SyncFamily;
  readonly scopeId: string;
  readonly sinceRev: number;
}) => Promise<DeltaPage>;

export interface PullMutableFamilyArgs {
  readonly family: SyncFamily;
  /** The pull-scope id: conversationId for tasks/approvals, employeeId for schedules. */
  readonly scopeId: string;
  readonly source: DeltaSource;
  readonly store: LocalSyncStore;
}

export interface PullMutableFamilyResult {
  readonly applied: number;
  /** Rows that failed DTO validation and were skipped (never silently lost). */
  readonly skipped: number;
  /** The cursor after this pull (the highest applied rev), or the prior cursor. */
  readonly cursorRev: number;
}

// The cursor's "nothing applied yet" sentinel. Convex `listDeltaSince` uses
// `gt("rev", sinceRev)`, and the lowest server rev is 0, so a sentinel of -1
// pulls from the very beginning (full hydration when no cursor exists).
const NO_CURSOR_SENTINEL = -1;

/** Convert a validated mutable DTO into the store's `ApplyDeltaRow` shape. */
function toApplyRow(delta: MutableDelta, scopeId: string): ApplyDeltaRow {
  if (delta.family === "task") {
    return {
      family: "task",
      entityId: delta.taskId,
      scopeKey: scopeId,
      orgId: delta.orgId,
      rev: delta.rev,
      deletedAt: delta.deletedAt,
      requestId: delta.requestId,
      payload: delta.payload,
    };
  }
  if (delta.family === "approval") {
    return {
      family: "approval",
      entityId: delta.approvalId,
      scopeKey: scopeId,
      orgId: delta.orgId,
      rev: delta.rev,
      deletedAt: delta.deletedAt,
      requestId: delta.requestId,
      payload: delta.payload,
    };
  }
  if (delta.family === "memory") {
    // Memory rows mirror into three local tables; the apply store needs the
    // FTS5 + vector columns alongside the common sync fields. The scope key is
    // the employeeId (the live-row index axis); the cursor scope is the
    // composite `<orgId>:<employeeId>` handled by the caller.
    return {
      family: "memory",
      entityId: delta.memoryId,
      scopeKey: delta.employeeId,
      orgId: delta.orgId,
      rev: delta.rev,
      deletedAt: delta.deletedAt,
      requestId: delta.requestId,
      payload: delta.payload,
      memory: {
        employeeId: delta.employeeId,
        workspaceId: delta.workspaceId,
        channel: delta.channel,
        type: delta.type,
        category: delta.category,
        content: delta.content,
        variants: delta.variants,
        confidence: delta.confidence,
        pinnedByUser: delta.pinnedByUser,
        supersededAt: delta.supersededAt,
        lastConfirmedAt: delta.lastConfirmedAt,
        embeddingStatus: delta.embeddingStatus,
        embeddingVersion: delta.embeddingVersion,
        embedding: delta.embedding,
      },
    };
  }
  if (delta.family === "graph") {
    // The entity graph mirrors four ORG-shared tables (Scope model LOCKED). The
    // kind-specific structural fields ride in the payload (the server builds it
    // weight-stripped per the derived-counter rule; `weight` is read locally
    // from the payload for ranking only — never authoritative client state).
    return {
      family: "graph",
      entityId: delta.entityRowId,
      scopeKey: scopeId,
      orgId: delta.orgId,
      rev: delta.rev,
      deletedAt: delta.deletedAt,
      requestId: delta.requestId,
      payload: delta.payload,
      graph: graphFieldsFromPayload(delta.kind, delta.payload),
    };
  }
  return {
    family: "schedule",
    entityId: delta.scheduleId,
    scopeKey: scopeId,
    orgId: delta.orgId,
    rev: delta.rev,
    deletedAt: delta.deletedAt,
    requestId: delta.requestId,
    payload: delta.payload,
  };
}

// Extract `GraphSyncFields` from a graph delta payload. Defensive reads (the
// payload is an opaque record at the boundary); missing fields fall back to safe
// defaults so a malformed row never crashes the apply. `weight` is read from the
// payload for local ranking (server-derived; not a last-write field).
function graphFieldsFromPayload(
  kind: "entity" | "link" | "relation" | "lookup",
  payload: Readonly<Record<string, unknown>>,
): GraphSyncFields {
  const str = (k: string): string | undefined =>
    typeof payload[k] === "string" ? (payload[k] as string) : undefined;
  const num = (k: string): number | undefined =>
    typeof payload[k] === "number" ? (payload[k] as number) : undefined;
  const strArr = (k: string): string[] =>
    Array.isArray(payload[k])
      ? (payload[k] as unknown[]).filter((v): v is string => typeof v === "string")
      : [];
  if (kind === "entity") {
    const meta = payload.metadata;
    return {
      kind,
      type: str("type"),
      name: str("name"),
      normalizedName: str("normalizedName"),
      aliases: strArr("aliases"),
      metadata:
        meta && typeof meta === "object"
          ? (meta as Record<string, string>)
          : null,
    };
  }
  if (kind === "link") {
    return {
      kind,
      memoryId: str("memoryId"),
      entityId: str("entityId"),
      relation: str("relation"),
      weight: num("weight") ?? 0,
    };
  }
  if (kind === "relation") {
    return {
      kind,
      fromEntityId: str("fromEntityId"),
      toEntityId: str("toEntityId"),
      relation: str("relation"),
      weight: num("weight") ?? 0,
      sourceMessageIds: strArr("sourceMessageIds"),
      stale: payload.stale === true,
    };
  }
  // lookup
  const entries = Array.isArray(payload.entries)
    ? (payload.entries as unknown[])
        .map((e) => {
          if (typeof e !== "object" || e === null) return null;
          const r = e as Record<string, unknown>;
          if (typeof r.memoryId !== "string" || typeof r.weight !== "number") {
            return null;
          }
          return { memoryId: r.memoryId, weight: r.weight };
        })
        .filter((e): e is { memoryId: string; weight: number } => e !== null)
    : [];
  return { kind, entries };
}

/**
 * Pull one mutable family for one scope and apply the deltas into SQLite,
 * advancing the per-scope cursor. Idempotent: re-running with the same cursor
 * is a no-op (the apply rule ignores lower/equal rev; `setCursor` is an upsert).
 *
 * Flow (contract §5):
 *   1. read the local cursor (rev high-water mark) for this scope;
 *   2. pull the delta page since the cursor;
 *   3. validate each row with `MutableDeltaSchema` (skip + count bad rows);
 *   4. `applyDelta` the validated rows (last-write-by-rev + tombstones);
 *   5. advance the cursor to the page's `nextRev` (only when the apply succeeds).
 */
export async function pullMutableFamily(
  args: PullMutableFamilyArgs,
): Promise<Result<PullMutableFamilyResult, HarnessError>> {
  const { family, scopeId, source, store } = args;
  const scopeKey = syncCursorScopeKey(family, scopeId);

  const cursorResult = await store.getCursor(scopeKey);
  if (cursorResult.isErr()) return err(cursorResult.error);
  const sinceRev = cursorResult.value?.lastRev ?? NO_CURSOR_SENTINEL;

  let page: DeltaPage;
  try {
    page = await source({ family, scopeId, sinceRev });
  } catch (caught) {
    return err({
      kind: "tool_error",
      toolName: "sync",
      code: "external",
      message: `delta source failed for ${family}:${scopeId}: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    });
  }

  const applyRows: ApplyDeltaRow[] = [];
  let skipped = 0;
  for (const raw of page.rows) {
    const parsed = MutableDeltaSchema.safeParse(raw);
    if (!parsed.success) {
      skipped += 1;
      continue;
    }
    if (parsed.data.family !== family) {
      // A row for the wrong family in this page — defensive skip.
      skipped += 1;
      continue;
    }
    applyRows.push(toApplyRow(parsed.data, scopeId));
  }

  if (applyRows.length > 0) {
    const applied = await store.applyDelta(family, applyRows);
    if (applied.isErr()) return err(applied.error);
  }

  // Advance the cursor only after a successful apply. `nextRev` is the highest
  // rev in the page; if the page was empty (or all rows were skipped) keep the
  // prior cursor so we re-pull from the same point next time.
  const cursorRev =
    page.nextRev !== null && applyRows.length > 0
      ? page.nextRev
      : sinceRev;
  if (page.nextRev !== null && applyRows.length > 0) {
    const set = await store.setCursor({ scopeKey, lastRev: page.nextRev });
    if (set.isErr()) return err(set.error);
  }

  return ok({ applied: applyRows.length, skipped, cursorRev });
}
