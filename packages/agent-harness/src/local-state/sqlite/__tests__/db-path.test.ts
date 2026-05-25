// Vitest suite for db-path.ts (Chunk 1).

import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_LOCAL_STATE_FILENAME, resolveDbPath } from "../db-path.js";

describe("resolveDbPath", () => {
  it("joins the supplied dir with the default filename", () => {
    const dir = "/tmp/example";
    const resolved = resolveDbPath({ dir });
    expect(resolved).toBe(path.join(dir, DEFAULT_LOCAL_STATE_FILENAME));
  });

  it("honors a custom filename when provided", () => {
    const dir = "/tmp/example";
    const resolved = resolveDbPath({ dir, filename: "alt.sqlite" });
    expect(resolved).toBe(path.join(dir, "alt.sqlite"));
  });

  it("rejects an empty dir", () => {
    expect(() => resolveDbPath({ dir: "" })).toThrow();
  });

  it("rejects an empty filename when provided explicitly", () => {
    expect(() => resolveDbPath({ dir: "/tmp", filename: "" })).toThrow();
  });
});
