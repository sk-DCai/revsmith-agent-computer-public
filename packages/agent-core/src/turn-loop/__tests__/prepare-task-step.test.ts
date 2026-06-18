// Regression tests for the activeTools gating in `prepare-task-step.ts`.
//
// The agent loop runs with a gated tool set: only the initial read tools (and
// the tool_search/tool_load meta tools) are active at the start. A tool the
// model wants to call must first be loaded via `tool_load`, after which it
// becomes active on the next step. The promotion path is:
//
//   loadedToolNamesFromSteps(steps)  -> reads prior `tool_load` results
//     -> selectTaskActiveToolNames({ loadedToolNames })  -> adds them to active
//
// A real `tool_load` result is the AI-SDK tool result
// `toolResults[i].output.modelVisible.descriptors[].name` (the adapter returns
// `{ descriptors, missing }`, wrapped under `modelVisible` then `output`). A
// prior bug only traversed `output/result/data/tools`, so the loaded names were
// never extracted, no tool was ever promoted, and the model could only loop on
// `tool_search`. These tests pin the realistic envelope shape.

import { describe, expect, it } from "vitest";
import {
  loadedToolNamesFromSteps,
  selectTaskActiveToolNames,
} from "../prepare-task-step.js";

/**
 * The exact shape the AI SDK stores for a `tool_load` tool result after the
 * harness wraps the adapter's `{ descriptors, missing }` return value.
 * Mirrors: tool-load.ts (adapter) -> result-normalizer.ts (modelVisible) ->
 * execute.ts (outcome envelope) -> descriptor-to-toolset.ts (envelopeToOutput).
 */
function toolLoadStep(loadedNames: string[]) {
  return {
    toolCalls: [{ toolName: "tool_load", toolCallId: "call_load_1" }],
    toolResults: [
      {
        toolName: "tool_load",
        toolCallId: "call_load_1",
        output: {
          outcome: "ok",
          modelVisible: {
            descriptors: loadedNames.map((name) => ({
              name,
              description: `desc for ${name}`,
              display: { title: name },
            })),
            missing: [],
          },
          uiVisible: undefined,
          refs: [],
          durationMs: 1,
        },
      },
    ],
  };
}

describe("loadedToolNamesFromSteps", () => {
  it("extracts loaded tool names from a realistic tool_load result envelope", () => {
    const steps = [toolLoadStep(["write_file"])];
    expect(loadedToolNamesFromSteps(steps)).toEqual(["write_file"]);
  });

  it("extracts multiple loaded names from one tool_load result", () => {
    const steps = [toolLoadStep(["write_file", "edit_file"])];
    expect(loadedToolNamesFromSteps(steps).sort()).toEqual([
      "edit_file",
      "write_file",
    ]);
  });

  it("does NOT promote tools from a tool_search result (only tool_load loads)", () => {
    // tool_search returns `{ matches: [{ name, ... }] }`. It must not be treated
    // as a load — merely discovering a tool should not make it callable.
    const searchStep = {
      toolCalls: [{ toolName: "tool_search", toolCallId: "call_search_1" }],
      toolResults: [
        {
          toolName: "tool_search",
          toolCallId: "call_search_1",
          output: {
            outcome: "ok",
            modelVisible: {
              matches: [{ name: "write_file", description: "writes a file" }],
            },
          },
        },
      ],
    };
    expect(loadedToolNamesFromSteps([searchStep])).toEqual([]);
  });

  it("ignores non-tool_load steps and malformed entries", () => {
    expect(loadedToolNamesFromSteps([null, {}, { toolResults: "x" }])).toEqual(
      [],
    );
  });
});

describe("selectTaskActiveToolNames with loaded tools", () => {
  const available = ["tool_search", "tool_load", "write_file", "edit_file"];

  it("excludes a non-initial tool until it has been loaded", () => {
    const active = selectTaskActiveToolNames({
      availableToolNames: available,
      stepNumber: 0,
      priorToolNames: [],
      loadedToolNames: [],
    });
    expect(active).toContain("tool_search");
    expect(active).toContain("tool_load");
    expect(active).not.toContain("write_file");
  });

  it("includes a tool once it appears in loadedToolNames", () => {
    const loaded = loadedToolNamesFromSteps([toolLoadStep(["write_file"])]);
    const active = selectTaskActiveToolNames({
      availableToolNames: available,
      stepNumber: 1,
      priorToolNames: ["tool_search", "tool_load"],
      loadedToolNames: loaded,
    });
    // The regression: this assertion failed before the fix because `loaded`
    // came back empty, so write_file was filtered out on every step.
    expect(active).toContain("write_file");
    expect(active).not.toContain("edit_file");
  });
});
