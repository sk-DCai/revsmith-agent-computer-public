// Vitest suite for the AES-256-GCM body-encryption adapter and the env-backed
// KeyProvider (Phase 05 Chunk 7).
//
// Coverage:
// - env provider round-trip with a 32-byte base64 key
// - missing env var       -> validation_error
// - wrong-length key      -> validation_error
// - undecodable env value -> validation_error (encoding mismatch surfaces as
//   wrong length after Buffer.from() silently drops invalid chars)
// - createAesGcmAdapter.seal + open round-trip
// - ciphertext != plaintext; length == 1 + 12 + plaintext.length + 16
// - tampered ciphertext byte flip -> validation_error on open
// - wrong key on open -> validation_error
// - unknown header version -> validation_error
// - truncated ciphertext (< 29 bytes) -> validation_error
// DP-05-l: every failure path maps to `validation_error` (the documented
// schema-stable mapping); we never widen HarnessError.

import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createAesGcmAdapter,
  createEnvKeyProvider,
  ENCRYPTION_HEADER_VERSION,
} from "../encryption.js";

const ENV_VAR = "REVSMITH_LOCAL_STATE_KEK_TEST";

function makeKeyBase64(): string {
  return randomBytes(32).toString("base64");
}

function setEnv(value: string | undefined): void {
  if (value === undefined) {
    delete process.env[ENV_VAR];
  } else {
    process.env[ENV_VAR] = value;
  }
}

let savedEnv: string | undefined;

beforeEach(() => {
  savedEnv = process.env[ENV_VAR];
  setEnv(undefined);
});

afterEach(() => {
  setEnv(savedEnv);
});

describe("createEnvKeyProvider", () => {
  it("returns the decoded 32-byte key when the env var is set (base64)", async () => {
    const keyB64 = makeKeyBase64();
    setEnv(keyB64);
    const provider = createEnvKeyProvider({ envVar: ENV_VAR });
    const r = await provider.getKey();
    expect(r.isOk()).toBe(true);
    if (r.isOk()) {
      expect(r.value.byteLength).toBe(32);
      // Round-trip the base64 to bytes and compare element-wise.
      const expected = Buffer.from(keyB64, "base64");
      expect(Array.from(r.value)).toEqual(Array.from(expected));
    }
  });

  it("returns the decoded 32-byte key when the env var is set (hex)", async () => {
    const keyHex = randomBytes(32).toString("hex");
    setEnv(keyHex);
    const provider = createEnvKeyProvider({
      envVar: ENV_VAR,
      encoding: "hex",
    });
    const r = await provider.getKey();
    expect(r.isOk()).toBe(true);
    if (r.isOk()) {
      expect(r.value.byteLength).toBe(32);
      const expected = Buffer.from(keyHex, "hex");
      expect(Array.from(r.value)).toEqual(Array.from(expected));
    }
  });

  it("returns validation_error when the env var is missing", async () => {
    const provider = createEnvKeyProvider({ envVar: ENV_VAR });
    const r = await provider.getKey();
    expect(r.isErr()).toBe(true);
    if (r.isErr()) {
      expect(r.error.kind).toBe("validation_error");
    }
  });

  it("returns validation_error when the env var is an empty string", async () => {
    setEnv("");
    const provider = createEnvKeyProvider({ envVar: ENV_VAR });
    const r = await provider.getKey();
    expect(r.isErr()).toBe(true);
    if (r.isErr()) {
      expect(r.error.kind).toBe("validation_error");
    }
  });

  it("returns validation_error when the key is wrong length (16 bytes b64)", async () => {
    setEnv(randomBytes(16).toString("base64"));
    const provider = createEnvKeyProvider({ envVar: ENV_VAR });
    const r = await provider.getKey();
    expect(r.isErr()).toBe(true);
    if (r.isErr()) {
      expect(r.error.kind).toBe("validation_error");
      if (r.error.kind === "validation_error") {
        expect(r.error.message).toContain("32 bytes");
      }
    }
  });

  it("returns validation_error when a hex-encoded key decodes to wrong length", async () => {
    setEnv("zz"); // hex decode bails immediately, length = 0
    const provider = createEnvKeyProvider({
      envVar: ENV_VAR,
      encoding: "hex",
    });
    const r = await provider.getKey();
    expect(r.isErr()).toBe(true);
    if (r.isErr()) expect(r.error.kind).toBe("validation_error");
  });
});

describe("createAesGcmAdapter - seal + open round-trip", () => {
  it("round-trips arbitrary plaintext", async () => {
    setEnv(makeKeyBase64());
    const adapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const plaintext = new TextEncoder().encode("hello world");
    const sealed = await adapter.seal(plaintext);
    expect(sealed.isOk()).toBe(true);
    if (!sealed.isOk()) return;
    const opened = await adapter.open(sealed.value);
    expect(opened.isOk()).toBe(true);
    if (opened.isOk()) {
      expect(new TextDecoder().decode(opened.value)).toBe("hello world");
    }
  });

  it("ciphertext differs from plaintext and has the documented length", async () => {
    setEnv(makeKeyBase64());
    const adapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const plaintext = new Uint8Array([1, 2, 3, 4, 5]);
    const sealed = await adapter.seal(plaintext);
    if (!sealed.isOk()) throw new Error("seal failed");
    // Header(1) + Nonce(12) + plaintext(5) + Tag(16) = 34
    expect(sealed.value.byteLength).toBe(1 + 12 + plaintext.byteLength + 16);
    expect(sealed.value[0]).toBe(ENCRYPTION_HEADER_VERSION);
    // The 5 ciphertext bytes (indices 13..18) must not equal the 5 plaintext
    // bytes. AES-GCM is a stream cipher so equality at every byte is
    // cryptographically impossible without a key collision; one byte suffices.
    let differs = false;
    for (let i = 0; i < plaintext.byteLength; i += 1) {
      if (sealed.value[13 + i] !== plaintext[i]) {
        differs = true;
        break;
      }
    }
    expect(differs).toBe(true);
  });

  it("round-trips empty plaintext", async () => {
    setEnv(makeKeyBase64());
    const adapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const sealed = await adapter.seal(new Uint8Array(0));
    if (!sealed.isOk()) throw new Error("seal failed");
    expect(sealed.value.byteLength).toBe(1 + 12 + 0 + 16);
    const opened = await adapter.open(sealed.value);
    expect(opened.isOk()).toBe(true);
    if (opened.isOk()) expect(opened.value.byteLength).toBe(0);
  });
});

describe("createAesGcmAdapter - tamper / wrong-key / framing failures", () => {
  it("tampered ciphertext byte flip returns validation_error on open", async () => {
    setEnv(makeKeyBase64());
    const adapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const sealed = await adapter.seal(new TextEncoder().encode("integrity"));
    if (!sealed.isOk()) throw new Error("seal failed");
    const tampered = new Uint8Array(sealed.value);
    // Flip the first byte of the ciphertext body (index 13 = after header+nonce).
    tampered[13] = (tampered[13] ?? 0) ^ 0xff;
    const opened = await adapter.open(tampered);
    expect(opened.isErr()).toBe(true);
    if (opened.isErr()) {
      expect(opened.error.kind).toBe("validation_error");
      if (opened.error.kind === "validation_error") {
        expect(opened.error.message).toContain("authentication");
      }
    }
  });

  it("tampered auth tag returns validation_error on open", async () => {
    setEnv(makeKeyBase64());
    const adapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const sealed = await adapter.seal(new TextEncoder().encode("integrity"));
    if (!sealed.isOk()) throw new Error("seal failed");
    const tampered = new Uint8Array(sealed.value);
    // Flip a byte inside the 16-byte tag (last 16 bytes).
    const tagIndex = tampered.byteLength - 1;
    tampered[tagIndex] = (tampered[tagIndex] ?? 0) ^ 0x01;
    const opened = await adapter.open(tampered);
    expect(opened.isErr()).toBe(true);
    if (opened.isErr()) expect(opened.error.kind).toBe("validation_error");
  });

  it("wrong key returns validation_error on open", async () => {
    const sealKey = makeKeyBase64();
    setEnv(sealKey);
    const sealAdapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const sealed = await sealAdapter.seal(
      new TextEncoder().encode("integrity"),
    );
    if (!sealed.isOk()) throw new Error("seal failed");

    // Swap the key out for a different one before opening.
    setEnv(makeKeyBase64());
    const openAdapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const opened = await openAdapter.open(sealed.value);
    expect(opened.isErr()).toBe(true);
    if (opened.isErr()) expect(opened.error.kind).toBe("validation_error");
  });

  it("unknown version byte returns validation_error", async () => {
    setEnv(makeKeyBase64());
    const adapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const sealed = await adapter.seal(new TextEncoder().encode("integrity"));
    if (!sealed.isOk()) throw new Error("seal failed");
    const bad = new Uint8Array(sealed.value);
    bad[0] = 0xff; // not 0x01
    const opened = await adapter.open(bad);
    expect(opened.isErr()).toBe(true);
    if (opened.isErr()) {
      expect(opened.error.kind).toBe("validation_error");
      if (opened.error.kind === "validation_error") {
        expect(opened.error.message).toContain("unknown encryption version");
      }
    }
  });

  it("truncated ciphertext returns validation_error", async () => {
    setEnv(makeKeyBase64());
    const adapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    // Anything < 1 + 12 + 16 = 29 bytes cannot be a valid sealed payload.
    const tooShort = new Uint8Array(20);
    tooShort[0] = ENCRYPTION_HEADER_VERSION;
    const opened = await adapter.open(tooShort);
    expect(opened.isErr()).toBe(true);
    if (opened.isErr()) {
      expect(opened.error.kind).toBe("validation_error");
      if (opened.error.kind === "validation_error") {
        expect(opened.error.message.toLowerCase()).toContain("minimum");
      }
    }
  });

  it("seal propagates KeyProvider errors verbatim", async () => {
    // No env var set -> provider returns validation_error -> seal mirrors it.
    const adapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const r = await adapter.seal(new Uint8Array([1, 2, 3]));
    expect(r.isErr()).toBe(true);
    if (r.isErr()) expect(r.error.kind).toBe("validation_error");
  });

  it("open propagates KeyProvider errors verbatim", async () => {
    // Build a valid sealed payload first, then drop the env so open fails on
    // key fetch.
    setEnv(makeKeyBase64());
    const sealAdapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const sealed = await sealAdapter.seal(new Uint8Array([7, 8, 9]));
    if (!sealed.isOk()) throw new Error("seal failed");
    setEnv(undefined);
    const openAdapter = createAesGcmAdapter({
      keyProvider: createEnvKeyProvider({ envVar: ENV_VAR }),
    });
    const opened = await openAdapter.open(sealed.value);
    expect(opened.isErr()).toBe(true);
    if (opened.isErr()) expect(opened.error.kind).toBe("validation_error");
  });
});
