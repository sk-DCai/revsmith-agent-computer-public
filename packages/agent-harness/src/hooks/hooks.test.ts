import { err, ok } from "neverthrow";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createCancellationToken } from "../runtime/cancellation.js";
import {
  CancellationConventions,
  assertNotCancelled,
  linkCancellationToAbortSignal,
} from "./cancellation-conventions.js";
import { defineHarnessHook } from "./define-hook.js";
import { type HookToken, HookTokenSchema, hookToken } from "./hook-token.js";
import {
  InterruptCreatedPayloadSchema,
  InterruptResumedPayloadSchema,
  buildInterruptCreatedPayload,
  redactToolArgsForDisplay,
} from "./interrupt-envelope.js";
import { type ResumeHookHandler, resumeHarnessHook } from "./resume-hook.js";

const TOKEN_A: HookToken = HookTokenSchema.parse("tok_a");
const TOKEN_B: HookToken = HookTokenSchema.parse("tok_b");

describe("hookToken", () => {
  it("accepts a non-empty string", () => {
    const result = hookToken("tok_1");
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBe("tok_1");
    }
  });

  it("rejects empty strings as validation_error", () => {
    const result = hookToken("");
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });
});

describe("defineHarnessHook", () => {
  const PayloadSchema = z.object({ approved: z.boolean(), comment: z.string() });
  type Payload = z.infer<typeof PayloadSchema>;

  it("stores name, kind, and schema", () => {
    const hook = defineHarnessHook<Payload>({
      name: "approval_send_email",
      kind: "approval",
      payloadSchema: PayloadSchema,
    });
    expect(hook.name).toBe("approval_send_email");
    expect(hook.kind).toBe("approval");
    expect(hook.payloadSchema).toBe(PayloadSchema);
  });

  it("parse() validates a well-formed payload", () => {
    const hook = defineHarnessHook<Payload>({
      name: "h",
      kind: "approval",
      payloadSchema: PayloadSchema,
    });
    const parsed = hook.parse({ approved: true, comment: "ok" });
    expect(parsed.isOk()).toBe(true);
    if (parsed.isOk()) {
      expect(parsed.value).toEqual({ approved: true, comment: "ok" });
    }
  });

  it("parse() rejects a malformed payload as validation_error", () => {
    const hook = defineHarnessHook<Payload>({
      name: "h",
      kind: "approval",
      payloadSchema: PayloadSchema,
    });
    const parsed = hook.parse({ approved: "yes" });
    expect(parsed.isErr()).toBe(true);
    if (parsed.isErr()) {
      expect(parsed.error.kind).toBe("validation_error");
    }
  });
});

describe("redactToolArgsForDisplay", () => {
  it("truncates strings longer than maxStringLen", () => {
    const long = "x".repeat(500);
    const result = redactToolArgsForDisplay({ note: long }, 4, 200);
    expect(result).toEqual({ note: "<truncated:500>" });
  });

  it("redacts sensitive-looking keys at any depth", () => {
    const input = {
      apiKey: "abc123",
      nested: {
        AUTH_TOKEN: "xyz",
        secretValue: "shh",
        password: "p",
        Authorization: "Bearer x",
        BearerToken: "b",
        ok: "fine",
      },
    };
    const result = redactToolArgsForDisplay(input);
    expect(result).toEqual({
      apiKey: "<redacted>",
      nested: {
        AUTH_TOKEN: "<redacted>",
        secretValue: "<redacted>",
        password: "<redacted>",
        Authorization: "<redacted>",
        BearerToken: "<redacted>",
        ok: "fine",
      },
    });
  });

  it("truncates at maxDepth", () => {
    const input = { a: { b: { c: { d: { e: "deep" } } } } };
    const result = redactToolArgsForDisplay(input, 2);
    // depth 0 -> {a:...}, depth 1 -> {b:...}, depth 2 -> {c:...},
    // depth 3 is past maxDepth=2 -> entire `c` value is replaced.
    expect(result).toEqual({ a: { b: { c: "<truncated:depth>" } } });
  });

  it("handles circular references without throwing", () => {
    type Cyc = { name: string; self?: Cyc };
    const c: Cyc = { name: "a" };
    c.self = c;
    expect(() => redactToolArgsForDisplay(c)).not.toThrow();
    const result = redactToolArgsForDisplay(c) as { name: string; self: string };
    expect(result.name).toBe("a");
    expect(result.self).toBe("<circular>");
  });

  it("passes numbers, booleans, and null through unchanged", () => {
    const input = { n: 42, b: true, z: null };
    expect(redactToolArgsForDisplay(input)).toEqual({ n: 42, b: true, z: null });
  });
});

describe("buildInterruptCreatedPayload", () => {
  it("redacts before validation and produces a valid payload", () => {
    const result = buildInterruptCreatedPayload({
      interruptId: "int_1",
      kind: "approval",
      hookToken: TOKEN_A,
      rawPayload: { token: "secret-bearer", body: "hi" },
      createdAt: "2026-05-25T00:00:00.000Z",
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.displaySafePayload).toEqual({
        token: "<redacted>",
        body: "hi",
      });
      expect(result.value.interruptId).toBe("int_1");
      expect(result.value.kind).toBe("approval");
    }
  });

  it("rejects an empty interruptId via validation_error", () => {
    const result = buildInterruptCreatedPayload({
      interruptId: "",
      kind: "approval",
      hookToken: TOKEN_A,
      rawPayload: {},
      createdAt: "2026-05-25T00:00:00.000Z",
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });

  it("uses provided createdAt verbatim", () => {
    const created = "2026-05-25T12:34:56.000Z";
    const result = buildInterruptCreatedPayload({
      interruptId: "int_2",
      kind: "user_input",
      hookToken: TOKEN_A,
      rawPayload: { x: 1 },
      createdAt: created,
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.createdAt).toBe(created);
    }
  });
});

describe("InterruptCreatedPayloadSchema", () => {
  it("accepts a valid fixture", () => {
    expect(
      InterruptCreatedPayloadSchema.safeParse({
        interruptId: "int_1",
        kind: "approval",
        hookToken: "tok_1",
        displaySafePayload: { ok: true },
        createdAt: "2026-05-25T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("rejects unknown hook kind", () => {
    expect(
      InterruptCreatedPayloadSchema.safeParse({
        interruptId: "int_1",
        kind: "bogus",
        hookToken: "tok_1",
        displaySafePayload: null,
        createdAt: "2026-05-25T00:00:00.000Z",
      }).success,
    ).toBe(false);
  });
});

describe("InterruptResumedPayloadSchema", () => {
  it("accepts a valid fixture", () => {
    expect(
      InterruptResumedPayloadSchema.safeParse({
        interruptId: "int_1",
        idempotencyKey: "idem-1",
        actor: { id: "user_1" },
        decisionKind: "allow",
      }).success,
    ).toBe(true);
  });

  it("accepts a fixture without decisionKind", () => {
    expect(
      InterruptResumedPayloadSchema.safeParse({
        interruptId: "int_1",
        idempotencyKey: "idem-1",
        actor: { id: "user_1" },
      }).success,
    ).toBe(true);
  });

  it("rejects empty idempotencyKey", () => {
    expect(
      InterruptResumedPayloadSchema.safeParse({
        interruptId: "int_1",
        idempotencyKey: "",
        actor: { id: "user_1" },
      }).success,
    ).toBe(false);
  });

  it("rejects invalid decisionKind", () => {
    expect(
      InterruptResumedPayloadSchema.safeParse({
        interruptId: "int_1",
        idempotencyKey: "idem-1",
        actor: { id: "user_1" },
        decisionKind: "maybe",
      }).success,
    ).toBe(false);
  });
});

describe("resumeHarnessHook", () => {
  const PayloadSchema = z.object({ approved: z.boolean() });
  type Payload = z.infer<typeof PayloadSchema>;
  const hook = defineHarnessHook<Payload>({
    name: "approval_demo",
    kind: "approval",
    payloadSchema: PayloadSchema,
  });

  it("happy path: handler receives parsed payload and idempotency key is recorded", async () => {
    const seen = new Set<string>();
    const handler: ResumeHookHandler = vi.fn(async () => ok({ resumed: true }));
    const result = await resumeHarnessHook<Payload>({
      hook,
      hookToken: TOKEN_A,
      payload: { approved: true },
      actor: { id: "user_1" },
      idempotencyKey: "idem-1",
      seenKeys: seen,
      handler,
    });
    expect(result.isOk()).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
    const mock = vi.mocked(handler);
    const call = mock.mock.calls[0]?.[0];
    expect(call).toBeDefined();
    if (call) {
      expect(call.payload).toEqual({ approved: true });
      expect(call.actor).toEqual({ id: "user_1" });
      expect(call.idempotencyKey).toBe("idem-1");
      expect(call.hookToken).toBe(TOKEN_A);
    }
    expect(seen.has("idem-1")).toBe(true);
  });

  it("invalid payload returns validation_error without calling the handler", async () => {
    const seen = new Set<string>();
    const handler: ResumeHookHandler = vi.fn(async () => ok({ resumed: true }));
    const result = await resumeHarnessHook<Payload>({
      hook,
      hookToken: TOKEN_A,
      payload: { approved: "nope" },
      actor: { id: "user_1" },
      idempotencyKey: "idem-2",
      seenKeys: seen,
      handler,
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
    expect(handler).not.toHaveBeenCalled();
    expect(seen.has("idem-2")).toBe(false);
  });

  it("duplicate idempotency key returns ok({resumed:false}) without calling the handler", async () => {
    const seen = new Set<string>(["idem-3"]);
    const handler: ResumeHookHandler = vi.fn(async () => ok({ resumed: true }));
    const result = await resumeHarnessHook<Payload>({
      hook,
      hookToken: TOKEN_B,
      payload: { approved: false },
      actor: { id: "user_2" },
      idempotencyKey: "idem-3",
      seenKeys: seen,
      handler,
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual({ resumed: false });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("does not consume idempotency key when the resume handler fails", async () => {
    const seen = new Set<string>();
    const handler: ResumeHookHandler = vi.fn(async () =>
      err({
        kind: "vendor_error",
        vendor: "workflow",
        message: "temporary failure",
      } as const),
    );
    const result = await resumeHarnessHook<Payload>({
      hook,
      hookToken: TOKEN_B,
      payload: { approved: false },
      actor: { id: "user_2" },
      idempotencyKey: "idem-4",
      seenKeys: seen,
      handler,
    });
    expect(result.isErr()).toBe(true);
    expect(seen.has("idem-4")).toBe(false);
  });
});

describe("linkCancellationToAbortSignal", () => {
  it("external abort triggers token.cancel('external')", () => {
    const token = createCancellationToken();
    const controller = new AbortController();
    linkCancellationToAbortSignal(token, controller.signal);
    expect(token.isCancelled()).toBe(false);
    controller.abort();
    expect(token.isCancelled()).toBe(true);
    expect(token.reason()).toBe("external");
  });

  it("unlink prevents the external abort from cancelling the token", () => {
    const token = createCancellationToken();
    const controller = new AbortController();
    const unlink = linkCancellationToAbortSignal(token, controller.signal);
    unlink();
    controller.abort();
    expect(token.isCancelled()).toBe(false);
  });

  it("already-aborted signal cancels the token immediately", () => {
    const controller = new AbortController();
    controller.abort();
    const token = createCancellationToken();
    linkCancellationToAbortSignal(token, controller.signal);
    expect(token.isCancelled()).toBe(true);
    expect(token.reason()).toBe("external");
  });
});

describe("assertNotCancelled", () => {
  it("returns ok when not cancelled", () => {
    const token = createCancellationToken();
    const result = assertNotCancelled(token);
    expect(result.isOk()).toBe(true);
  });

  it("returns err with the cancellation reason when cancelled", () => {
    const token = createCancellationToken();
    token.cancel("timeout");
    const result = assertNotCancelled(token);
    expect(result.isErr()).toBe(true);
    if (result.isErr() && result.error.kind === "cancelled") {
      expect(result.error.reason).toBe("timeout");
    } else {
      expect.fail("expected cancelled error");
    }
  });
});

describe("CancellationConventions", () => {
  it("exposes documented conventions", () => {
    expect(CancellationConventions.TOOLS_MUST_CHECK_AT_IO_BOUNDARIES).toContain(
      "assertNotCancelled",
    );
    expect(CancellationConventions.STREAM_CANCELLED_BY_ABORTING_WRITABLE).toContain(
      "writable",
    );
    expect(CancellationConventions.RESUMED_RUNS_REQUIRE_FRESH_TOKEN).toContain(
      "fresh",
    );
  });
});
