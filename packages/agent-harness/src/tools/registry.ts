// Tool registry: in-memory descriptor + adapter store.
//
// Per DP-04-h (LOCKED), Phase 04 ships a schema-only descriptor + an in-memory
// registry only. No persistence, no remote dispatch, no approval policy. The
// registry holds typed entries internally but exposes a type-erased lookup so
// the generic `executeTool` path does not have to thread `TInput`/`TOutput`
// through the call site.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";
import type {
  ToolDescriptor,
  ToolDescriptorMetadata,
  ToolRuntimeLocation,
} from "./tool-contract.js";
import type { ToolError } from "./tool-call.js";
import type { ToolExecutionContext } from "./tool-execution-context.js";

export type ToolAdapter<TInput, TOutput> = (
  input: TInput,
  ctx: ToolExecutionContext,
) => Promise<Result<TOutput, ToolError>>;

export interface ToolRegistryEntry<TInput, TOutput> {
  readonly descriptor: ToolDescriptor<TInput, TOutput>;
  readonly adapter: ToolAdapter<TInput, TOutput>;
}

export interface ToolRegistryListFilter {
  readonly runtimeLocation?: ToolRuntimeLocation;
}

export interface ToolRegistry {
  register<TInput, TOutput>(
    entry: ToolRegistryEntry<TInput, TOutput>,
  ): Result<void, HarnessError>;
  lookup(name: string): ToolRegistryEntry<unknown, unknown> | undefined;
  list(filter?: ToolRegistryListFilter): ReadonlyArray<ToolDescriptorMetadata>;
}

export function createInMemoryToolRegistry(): ToolRegistry {
  // Type-erased internal storage. The generic register() preserves the typed
  // descriptor/adapter pair via an unchecked widening at insertion (safe
  // because the registry only ever reads the entry back through `lookup`,
  // which returns the unknown-typed entry).
  const byName = new Map<string, ToolRegistryEntry<unknown, unknown>>();

  return {
    register<TInput, TOutput>(
      entry: ToolRegistryEntry<TInput, TOutput>,
    ): Result<void, HarnessError> {
      const name = entry.descriptor.metadata.name;
      if (byName.has(name)) {
        return err({
          kind: "validation_error",
          path: ["name"],
          message: `tool name already registered: ${name}`,
        });
      }
      byName.set(
        name,
        entry as unknown as ToolRegistryEntry<unknown, unknown>,
      );
      return ok(undefined);
    },
    lookup(name: string): ToolRegistryEntry<unknown, unknown> | undefined {
      return byName.get(name);
    },
    list(
      filter?: ToolRegistryListFilter,
    ): ReadonlyArray<ToolDescriptorMetadata> {
      const out: ToolDescriptorMetadata[] = [];
      for (const entry of byName.values()) {
        const m = entry.descriptor.metadata;
        if (
          filter?.runtimeLocation !== undefined &&
          m.runtimeLocation !== filter.runtimeLocation
        ) {
          continue;
        }
        out.push(m);
      }
      return out;
    },
  };
}
