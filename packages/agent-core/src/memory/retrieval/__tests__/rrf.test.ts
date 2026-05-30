import { describe, expect, it } from "vitest";
import { RRF_K, fuse, type RankedStream } from "../rrf.js";

describe("RRF fuse — rank math", () => {
  it("scores a single stream as 1 / (k + rank)", () => {
    const streams: RankedStream[] = [{ ids: ["a", "b", "c"] }];
    const fused = fuse(streams);
    expect(fused.map((f) => f.id)).toEqual(["a", "b", "c"]);
    expect(fused[0]?.score).toBeCloseTo(1 / (RRF_K + 0));
    expect(fused[1]?.score).toBeCloseTo(1 / (RRF_K + 1));
    expect(fused[2]?.score).toBeCloseTo(1 / (RRF_K + 2));
  });

  it("sums contributions for an id present in multiple streams", () => {
    // "a" is rank 0 in stream 1 and rank 1 in stream 2.
    const streams: RankedStream[] = [
      { ids: ["a", "b"] },
      { ids: ["x", "a"] },
    ];
    const fused = fuse(streams);
    const a = fused.find((f) => f.id === "a");
    expect(a?.score).toBeCloseTo(1 / (RRF_K + 0) + 1 / (RRF_K + 1));
    // "a" appears in two streams so it outranks single-stream "b" / "x".
    expect(fused[0]?.id).toBe("a");
  });

  it("ranks an id that two streams agree on above any single-stream id", () => {
    const streams: RankedStream[] = [
      { ids: ["solo1", "shared"] },
      { ids: ["solo2", "shared"] },
    ];
    const fused = fuse(streams);
    expect(fused[0]?.id).toBe("shared");
  });
});

describe("RRF fuse — adaptive renormalization on empty streams", () => {
  it("ignores an empty stream entirely (only non-empty streams contribute)", () => {
    const withEmpty = fuse([{ ids: ["a", "b"] }, { ids: [] }]);
    const withoutEmpty = fuse([{ ids: ["a", "b"] }]);
    // An empty stream contributes nothing — scores are identical with or
    // without it (implicit renormalization over the live streams).
    expect(withEmpty.map((f) => [f.id, f.score])).toEqual(
      withoutEmpty.map((f) => [f.id, f.score]),
    );
  });

  it("renormalizes across the surviving stream when the vector stream is skipped", () => {
    // lexical-only turn (vector empty) still produces a sane ranking.
    const lexicalOnly = fuse([
      { ids: ["m1", "m2", "m3"] },
      { ids: [] },
      { ids: [] },
    ]);
    expect(lexicalOnly.map((f) => f.id)).toEqual(["m1", "m2", "m3"]);
    expect(lexicalOnly[0]?.score).toBeGreaterThan(0);
  });
});

describe("RRF fuse — all-empty cold start", () => {
  it("returns [] (never NaN / never divide-by-zero) when every stream is empty", () => {
    const fused = fuse([{ ids: [] }, { ids: [] }, { ids: [] }]);
    expect(fused).toEqual([]);
  });

  it("returns [] for zero streams", () => {
    expect(fuse([])).toEqual([]);
  });

  it("never yields a NaN score", () => {
    const fused = fuse([{ ids: ["a"] }, { ids: [] }]);
    for (const f of fused) expect(Number.isNaN(f.score)).toBe(false);
  });
});

describe("RRF fuse — N streams (P7 graph slot ready)", () => {
  it("accepts an arbitrary number of streams", () => {
    const streams: RankedStream[] = [
      { ids: ["a"] }, // lexical
      { ids: ["b"] }, // vector
      { ids: ["c"] }, // graph (P7)
      { ids: ["d"] }, // a hypothetical 4th stream
    ];
    const fused = fuse(streams);
    expect(new Set(fused.map((f) => f.id))).toEqual(
      new Set(["a", "b", "c", "d"]),
    );
  });

  it("is deterministic: ties broken by first-seen order", () => {
    // a and b both rank 0 in their own stream → same score; a seen first.
    const fused = fuse([{ ids: ["a"] }, { ids: ["b"] }]);
    expect(fused.map((f) => f.id)).toEqual(["a", "b"]);
    expect(fused[0]?.score).toBeCloseTo(fused[1]?.score ?? Number.NaN);
  });
});
