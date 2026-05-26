// Phase 08 Chunk 2: pure fragment builders.
//
// Each builder takes already-prepared product values and produces a
// `PromptFragment` (or `null` when the caller supplied no content). No disk
// I/O, no network, no Convex access — see DP-08-h. Bounded caps mirror
// apps/web behavior: memory digest ≤ 5 items, active work/pending approvals
// ≤ 8 lines, context tail ≤ 8 messages.

import {
  ActiveWorkFragmentSchema,
  ContextTailFragmentSchema,
  DesignSystemFragmentSchema,
  MemoryDigestFragmentSchema,
  PendingApprovalsFragmentSchema,
  PROMPT_FRAGMENT_TEXT_MAX_CHARS,
  PROMPT_FRAGMENT_TOOL_NAMES_MAX,
  RunningBriefFragmentSchema,
  SystemRulesFragmentSchema,
  ToolIntroFragmentSchema,
  type ActiveWorkFragment,
  type ContextTailFragment,
  type DesignSystemFragment,
  type MemoryDigestFragment,
  type PendingApprovalsFragment,
  type RunningBriefFragment,
  type SystemRulesFragment,
  type ToolIntroFragment,
} from "./prompt-fragment.js";

const ELLIPSIS = "…";

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,127}$/;

const MEMORY_DIGEST_MAX_ITEMS = 5;
const MEMORY_DIGEST_ITEM_MAX_CHARS = 300;

const ACTIVE_WORK_MAX_ITEMS = 8;
const ACTIVE_WORK_TITLE_MAX_CHARS = 200;

const PENDING_APPROVALS_MAX_ITEMS = 8;
const PENDING_APPROVALS_SUMMARY_MAX_CHARS = 200;

const CONTEXT_TAIL_MAX_MESSAGES = 8;
const CONTEXT_TAIL_PREVIEW_MAX_CHARS = 400;

/**
 * Truncates `text` to `maxChars`. When truncation occurs we try to break at
 * the last sentence-ending boundary before the cap; if no boundary is found
 * we just slice and append the ellipsis marker. `maxChars` is inclusive of
 * the ellipsis.
 */
function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const slice = text.slice(0, maxChars - ELLIPSIS.length);
  const sentenceEnd = Math.max(
    slice.lastIndexOf(". "),
    slice.lastIndexOf("! "),
    slice.lastIndexOf("? "),
    slice.lastIndexOf(".\n"),
    slice.lastIndexOf("!\n"),
    slice.lastIndexOf("?\n"),
  );
  if (sentenceEnd > maxChars / 2) {
    return `${slice.slice(0, sentenceEnd + 1)}${ELLIPSIS}`;
  }
  return `${slice}${ELLIPSIS}`;
}

function nonEmptyTrim(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function buildSystemRulesFragment(text: string): SystemRulesFragment {
  const trimmed = nonEmptyTrim(text);
  if (trimmed === null) {
    throw new Error(
      "buildSystemRulesFragment: text must be a non-empty string",
    );
  }
  return SystemRulesFragmentSchema.parse({
    kind: "system_rules",
    text: truncateText(trimmed, PROMPT_FRAGMENT_TEXT_MAX_CHARS),
  });
}

export function buildToolIntroFragment(
  toolNames: readonly string[],
): ToolIntroFragment {
  for (const name of toolNames) {
    if (!TOOL_NAME_PATTERN.test(name)) {
      throw new Error(
        `buildToolIntroFragment: invalid tool name "${name}" (must be snake_case)`,
      );
    }
  }
  const unique = Array.from(new Set(toolNames));
  unique.sort();
  const capped = unique.slice(0, PROMPT_FRAGMENT_TOOL_NAMES_MAX);
  const header =
    capped.length === 0
      ? "Tools available: (none)"
      : "Tools available:";
  const body = capped.length === 0 ? "" : `\n${capped.join(", ")}`;
  const text = truncateText(`${header}${body}`, PROMPT_FRAGMENT_TEXT_MAX_CHARS);
  return ToolIntroFragmentSchema.parse({
    kind: "tool_intro",
    text,
    toolNames: capped,
  });
}

export interface ContextTailMessage {
  readonly role: string;
  readonly preview: string;
}

export function buildContextTailFragment(
  messages: readonly ContextTailMessage[],
): ContextTailFragment {
  const tail = messages.slice(-CONTEXT_TAIL_MAX_MESSAGES);
  const lines =
    tail.length === 0
      ? ["(no recent messages)"]
      : tail.map((msg) => {
          const role = nonEmptyTrim(msg.role) ?? "unknown";
          const preview = truncateText(
            nonEmptyTrim(msg.preview) ?? "",
            CONTEXT_TAIL_PREVIEW_MAX_CHARS,
          );
          return `[${role}] ${preview}`;
        });
  const text = truncateText(lines.join("\n"), PROMPT_FRAGMENT_TEXT_MAX_CHARS);
  return ContextTailFragmentSchema.parse({
    kind: "context_tail",
    text,
  });
}

export function buildDesignSystemFragment(
  designSystemText: string | null | undefined,
): DesignSystemFragment | null {
  const trimmed = nonEmptyTrim(designSystemText);
  if (trimmed === null) {
    return null;
  }
  return DesignSystemFragmentSchema.parse({
    kind: "design_system",
    text: truncateText(trimmed, PROMPT_FRAGMENT_TEXT_MAX_CHARS),
  });
}

export interface MemoryDigestItem {
  readonly text: string;
  readonly score?: number;
}

export function buildMemoryDigestFragment(
  items: readonly MemoryDigestItem[],
): MemoryDigestFragment {
  if (items.length === 0) {
    return MemoryDigestFragmentSchema.parse({
      kind: "memory_digest",
      text: "(no memory digest)",
      itemCount: 0,
    });
  }
  // Stable sort: pair items with their original index so equal scores preserve
  // the input order.
  const indexed = items.map((item, index) => ({ item, index }));
  indexed.sort((a, b) => {
    const sa = typeof a.item.score === "number" ? a.item.score : 0;
    const sb = typeof b.item.score === "number" ? b.item.score : 0;
    if (sa === sb) {
      return a.index - b.index;
    }
    return sb - sa;
  });
  const top = indexed.slice(0, MEMORY_DIGEST_MAX_ITEMS).map(({ item }) => {
    const itemText = truncateText(
      nonEmptyTrim(item.text) ?? "",
      MEMORY_DIGEST_ITEM_MAX_CHARS,
    );
    return `- ${itemText}`;
  });
  const text = truncateText(top.join("\n"), PROMPT_FRAGMENT_TEXT_MAX_CHARS);
  return MemoryDigestFragmentSchema.parse({
    kind: "memory_digest",
    text,
    itemCount: top.length,
  });
}

export interface ActiveWorkTask {
  readonly title: string;
  readonly status?: string;
}

export function buildActiveWorkFragment(
  tasks: readonly ActiveWorkTask[],
): ActiveWorkFragment {
  if (tasks.length === 0) {
    return ActiveWorkFragmentSchema.parse({
      kind: "active_work",
      text: "(no active tasks)",
      taskCount: 0,
    });
  }
  const top = tasks.slice(0, ACTIVE_WORK_MAX_ITEMS).map((task) => {
    const title = truncateText(
      nonEmptyTrim(task.title) ?? "Untitled task",
      ACTIVE_WORK_TITLE_MAX_CHARS,
    );
    const status = nonEmptyTrim(task.status);
    return status === null ? `- ${title}` : `- [${status}] ${title}`;
  });
  const text = truncateText(top.join("\n"), PROMPT_FRAGMENT_TEXT_MAX_CHARS);
  return ActiveWorkFragmentSchema.parse({
    kind: "active_work",
    text,
    taskCount: top.length,
  });
}

export interface PendingApproval {
  readonly summary: string;
}

export function buildPendingApprovalsFragment(
  approvals: readonly PendingApproval[],
): PendingApprovalsFragment {
  if (approvals.length === 0) {
    return PendingApprovalsFragmentSchema.parse({
      kind: "pending_approvals",
      text: "(no pending approvals)",
      approvalCount: 0,
    });
  }
  const top = approvals
    .slice(0, PENDING_APPROVALS_MAX_ITEMS)
    .map((approval) => {
      const summary = truncateText(
        nonEmptyTrim(approval.summary) ?? "(no summary)",
        PENDING_APPROVALS_SUMMARY_MAX_CHARS,
      );
      return `- ${summary}`;
    });
  const text = truncateText(top.join("\n"), PROMPT_FRAGMENT_TEXT_MAX_CHARS);
  return PendingApprovalsFragmentSchema.parse({
    kind: "pending_approvals",
    text,
    approvalCount: top.length,
  });
}

export function buildRunningBriefFragment(
  text: string | null | undefined,
): RunningBriefFragment | null {
  const trimmed = nonEmptyTrim(text);
  if (trimmed === null) {
    return null;
  }
  return RunningBriefFragmentSchema.parse({
    kind: "running_brief",
    text: truncateText(trimmed, PROMPT_FRAGMENT_TEXT_MAX_CHARS),
  });
}
