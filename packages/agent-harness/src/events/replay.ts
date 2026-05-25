// Pure functional event replay reducer.
//
// Replay must not execute tools and must not mutate product state.
// Projectors are pure (state, event) -> state functions. Callers are
// responsible for producing new state values; this helper folds without
// touching the input list or input state.

import type { AgentRunEvent } from "./event-envelope.js";

export type ReplayProjector<S> = (state: S, event: AgentRunEvent) => S;

export function replayRunEvents<S>(
  events: Iterable<AgentRunEvent>,
  initial: S,
  projectors: ReadonlyArray<ReplayProjector<S>>,
): S {
  let state = initial;
  for (const event of events) {
    for (const project of projectors) {
      state = project(state, event);
    }
  }
  return state;
}
