// P6 — task boundary + continuation detection (heuristic, NO LLM on the hot
// path).
//
// memory-and-tasks.md "Task boundaries within a session" (LOCKED):
//   `UserPromptSubmit` is the default boundary. Each new user prompt:
//     1. closes the current candidate (fires task-end if promoted),
//     2. starts a new candidate.
//   Continuation detection: if the new prompt is clearly clarifying ("yes,
//   test mode", "no, the other one"), MERGE into the current task instead of
//   starting a new one. Default to "new task" if uncertain — over-splitting
//   recovers via shared entity/workspace retrieval; under-splitting muddles
//   extraction permanently.
//
// Open question #1 in the design: continuation detection accuracy. We ship a
// cheap, runtime-observable heuristic and INSTRUMENT it (see
// `BoundaryDecision.signals`) so real-conversation accuracy can be measured
// before any LLM classifier is considered. NO LLM here.

const MAX_CONTINUATION_CHARS = 64;
const MAX_CONTINUATION_WORDS = 8;

// Short affirmations/negations + clarifying lead-ins that, on their own, almost
// always continue the prior task rather than open a new one. Lowercased,
// punctuation-stripped match.
const CONTINUATION_LEADS: ReadonlyArray<string> = [
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "ok",
  "okay",
  "no",
  "nope",
  "correct",
  "right",
  "exactly",
  "the first one",
  "the second one",
  "the other one",
  "that one",
  "do it",
  "go ahead",
  "please do",
  "continue",
  "keep going",
  "proceed",
  "sounds good",
  "looks good",
  "test mode",
];

// A new prompt opening with one of these almost always starts a NEW intent,
// even if it is short. These OUTWEIGH the continuation heuristic.
const NEW_TASK_LEADS: ReadonlyArray<string> = [
  "now ",
  "next ",
  "also ",
  "new task",
  "switch to",
  "let's ",
  "lets ",
  "can you ",
  "could you ",
  "please ",
  "i need ",
  "i want ",
  "go and ",
  "create ",
  "build ",
  "write ",
  "find ",
  "look up ",
  "search ",
  "send ",
  "draft ",
  "schedule ",
];

function normalize(text: string): string {
  return text
    .trim()
    .toLowerCase()
    // Drop sentence punctuation anywhere so a lead like "yes, test mode"
    // normalizes to "yes test mode" and matches the "yes" continuation lead.
    .replace(/[.!?,;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type BoundaryAction = "continue" | "new_task";

export interface BoundaryDecision {
  readonly action: BoundaryAction;
  /** Instrumentation: the signals that drove the decision (for measurement). */
  readonly signals: {
    readonly charCount: number;
    readonly wordCount: number;
    readonly hasContinuationLead: boolean;
    readonly hasNewTaskLead: boolean;
    readonly endsWithQuestion: boolean;
    readonly hadOpenCandidate: boolean;
  };
}

export interface DetectBoundaryArgs {
  /** The newly-submitted user prompt text. */
  readonly promptText: string;
  /** Whether there is an OPEN candidate to potentially continue. */
  readonly hasOpenCandidate: boolean;
}

/**
 * Decide whether a newly-submitted user prompt CONTINUES the current candidate
 * task or starts a NEW one. Heuristic only.
 *
 * Rules (in order):
 *   - No open candidate → always `new_task` (nothing to continue).
 *   - An explicit new-task lead ("now ...", "can you ...", an imperative verb)
 *     → `new_task`, even if short.
 *   - A short clarifying prompt (≤ MAX_CONTINUATION_WORDS words AND
 *     ≤ MAX_CONTINUATION_CHARS chars) that starts with a continuation lead
 *     and is not itself a question → `continue`.
 *   - Otherwise default to `new_task` (design: default to new when uncertain).
 */
export function detectTaskBoundary(args: DetectBoundaryArgs): BoundaryDecision {
  const normalized = normalize(args.promptText);
  const words = normalized.length === 0 ? [] : normalized.split(" ");
  const charCount = normalized.length;
  const wordCount = words.length;
  const endsWithQuestion = args.promptText.trim().endsWith("?");
  const hasContinuationLead = CONTINUATION_LEADS.some(
    (lead) => normalized === lead || normalized.startsWith(`${lead} `),
  );
  const hasNewTaskLead = NEW_TASK_LEADS.some((lead) =>
    normalized.startsWith(lead.trim() === lead ? `${lead} ` : lead),
  );

  const signals = {
    charCount,
    wordCount,
    hasContinuationLead,
    hasNewTaskLead,
    endsWithQuestion,
    hadOpenCandidate: args.hasOpenCandidate,
  } as const;

  if (!args.hasOpenCandidate) {
    return { action: "new_task", signals };
  }
  // An explicit new-task lead always wins (e.g. "now look up Beacon").
  if (hasNewTaskLead) {
    return { action: "new_task", signals };
  }
  // Short clarifying affirmation/negation that continues the prior intent.
  const isShort =
    wordCount > 0 &&
    wordCount <= MAX_CONTINUATION_WORDS &&
    charCount <= MAX_CONTINUATION_CHARS;
  if (isShort && hasContinuationLead && !endsWithQuestion) {
    return { action: "continue", signals };
  }
  // Default to new task when uncertain (design-locked bias).
  return { action: "new_task", signals };
}
