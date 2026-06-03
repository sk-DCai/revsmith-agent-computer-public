// Context-assembly hook ports (pure compile-time type, zero deps).
//
// W2-B2 (Package Boundary Review, WAVE-0 step 2): the `AssembleContextHooks`
// interface was re-homed DOWN from `@revsmith/agent-harness`
// (`context/assemble-context.ts`) into the zod-only `capability-protocol` leaf.
// It is a pure TS interface of optional hook functions over opaque
// (`unknown`) messages — no zod, neverthrow, `HarnessError`, or runtime
// coupling. agent-core's turn-loop (`context-compaction.ts`, `types.ts`) and
// the capabilities/convex compaction wiring pass an implementation of this
// shape across the boundary, so the TYPE belongs in the leaf.
//
// The RUNTIME mechanics stay in the harness: the `assembleContext` function,
// its `AssembleContextInputSchema` / `AssembleContextResultSchema` zod schemas
// (which depend on neverthrow + `HarnessError` + `AgentRunIdSchema`), and the
// `AssembleContextInput` / `AssembleContextResult` zod-inferred types all remain
// in `context/assemble-context.ts`, which re-exports the type below so
// harness-internal importers and the harness barrel keep their existing paths.

export interface AssembleContextHooks {
  readonly compactMessages?: (
    messages: ReadonlyArray<unknown>,
    limits: { readonly maxBytes?: number; readonly maxMessages?: number },
  ) => ReadonlyArray<unknown>;
  readonly truncateToolArgs?: (
    messages: ReadonlyArray<unknown>,
  ) => ReadonlyArray<unknown>;
  // `summarizeHistory` and `offloadHistory` are declared here so the compaction
  // pipeline can be wired without changing the public boundary.
  readonly summarizeHistory?: (
    messages: ReadonlyArray<unknown>,
  ) => Promise<{
    summary: string;
    offloadedPath: string;
    offloadedMessageCount: number;
    offloadedByteCount: number;
  }>;
  readonly offloadHistory?: (
    messages: ReadonlyArray<unknown>,
  ) => Promise<{
    offloadedPath: string;
    offloadedMessageCount: number;
    offloadedByteCount: number;
  }>;
}
