import assert from "node:assert/strict";
import {
  contentFromParts,
  hasRenderableUiParts,
  sanitizeUiParts,
} from "../src/messages/ui-parts";

// ── contentFromParts ───────────────────────────────────────────────────────

assert.equal(
  contentFromParts([
    { type: "text", text: "Hello " },
    { type: "reasoning", text: "ignored" },
    { type: "text", text: "world" },
  ]),
  "Hello world",
);
assert.equal(contentFromParts([]), "");
assert.equal(contentFromParts([{ type: "text" }]), "");
assert.equal(contentFromParts([{ type: "tool-foo", input: {} }]), "");

// ── hasRenderableUiParts ───────────────────────────────────────────────────

assert.equal(hasRenderableUiParts([{ type: "text", text: "hi" }]), true);
assert.equal(hasRenderableUiParts([{ type: "text", text: "" }]), false);
assert.equal(hasRenderableUiParts([{ type: "reasoning", text: "x" }]), true);
assert.equal(hasRenderableUiParts([{ type: "reasoning", text: "" }]), false);
assert.equal(hasRenderableUiParts([{ type: "data-status", data: {} }]), true);
assert.equal(hasRenderableUiParts([{ type: "tool-bash", state: "x" }]), true);
assert.equal(hasRenderableUiParts([{ type: "dynamic-tool" }]), true);
assert.equal(hasRenderableUiParts([{ type: "file" }]), true);
assert.equal(hasRenderableUiParts([{ type: "data-foo" }]), true);
assert.equal(hasRenderableUiParts([]), false);
assert.equal(hasRenderableUiParts([{ type: "unknown-thing" }]), false);
assert.equal(hasRenderableUiParts(["not-an-object"]), false);

// ── sanitizeUiParts: passthrough + drop ────────────────────────────────────

// A plain text part round-trips unchanged.
assert.deepEqual(sanitizeUiParts([{ type: "text", text: "hi" }]), [
  { type: "text", text: "hi" },
]);

// undefined-valued fields are stripped (JSON-safety); non-finite numbers -> null.
assert.deepEqual(
  sanitizeUiParts([{ type: "text", text: "hi", extra: undefined, n: Number.POSITIVE_INFINITY }]),
  [{ type: "text", text: "hi", n: null }],
);

// A non-local tool part is left structurally intact (no redaction).
assert.deepEqual(
  sanitizeUiParts([
    { type: "tool-web_search", state: "output-available", output: { results: ["a"] } },
  ]),
  [{ type: "tool-web_search", state: "output-available", output: { results: ["a"] } }],
);

// ── sanitizeUiParts: local-tool payload redaction ──────────────────────────

// A local file read tool with a large string output gets redacted, and a
// `localBytesSummary` is appended.
const redacted = sanitizeUiParts([
  {
    type: "tool-read",
    state: "output-available",
    output: { content: "secret file contents", path: "/etc/passwd" },
  },
]) as Array<Record<string, unknown>>;
assert.equal(redacted.length, 1);
const firstPart = redacted[0] as Record<string, unknown>;
const out = firstPart.output as Record<string, unknown>;
// The sensitive `content` field is removed; `path` is preserved.
assert.equal("content" in out, false);
assert.equal(out.path, "/etc/passwd");
const summary = firstPart.localBytesSummary as Record<string, unknown>;
assert.equal(summary.redacted, true);
assert.equal(typeof summary.fieldCount, "number");
assert.ok((summary.fieldCount as number) >= 1);

// A string passed directly as `output` (not an object) is redacted to a
// `{ redacted, byteLength }` shape.
const stringOut = sanitizeUiParts([
  { type: "tool-bash", state: "output-available", output: "raw stdout text" },
]) as Array<Record<string, unknown>>;
const stringOutput = stringOut[0]?.output as Record<string, unknown>;
assert.equal(stringOutput.redacted, true);
assert.equal(typeof stringOutput.byteLength, "number");

// `method`-driven local-tool detection: a part whose type is a generic tool but
// whose input carries a local `method` is still treated as a local-output tool.
const methodDriven = sanitizeUiParts([
  {
    type: "dynamic-tool",
    state: "output-available",
    input: { method: "local_file.read" },
    output: { contents: "abc" },
  },
]) as Array<Record<string, unknown>>;
const methodOut = methodDriven[0]?.output as Record<string, unknown>;
assert.equal("contents" in methodOut, false);

// eslint-disable-next-line no-console
console.log("ui-parts.test.ts: all assertions passed");
