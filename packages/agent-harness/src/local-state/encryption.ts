// Encryption-at-rest adapter for local SQLite bodies + preview cache. Phase
// 05 Chunk 7.
//
// DP-05-c (LOCKED): only `result_ref_bodies.bytes` and `preview_cache.bytes`
// flow through this adapter. Ledger, projection queue, and replay snapshots
// stay PLAINTEXT so post-crash diagnostics keep working (and because their
// payloads are already Zod-validated event envelopes with Phase-04 redaction
// applied).
// DP-05-j (LOCKED, DEFERRED): no key rotation in Phase 05. The first byte of
// every ciphertext is `version = 0x01` — that slot exists so a future
// rotation phase can recognize old payloads without breaking on-disk data.
// DP-05-k (LOCKED): `node:crypto` ONLY. No `libsodium`, no `@noble/ciphers`,
// no `@aws-crypto/*`. AES-256-GCM via `createCipheriv('aes-256-gcm', key, iv)`.
// DP-05-l (LOCKED): no HarnessError schema delta. Decryption / key-load
// failures map to `validation_error`. The KEK is treated as caller-supplied
// configuration (the env-provider returns `validation_error` on missing /
// short / malformed); a wrong key, tampered ciphertext, unknown version, or
// truncated payload all map to `validation_error` at the `open()` boundary.
// R4 (LOCKED): wire format `[version:1][nonce:12][ciphertext:N][tag:16]`,
// `version = 0x01`. This is locked here so Phase 14 doesn't refactor it.
//
// Implementation notes:
// - GCM auth tag is always 16 bytes (Node default, matches our header).
// - The nonce is generated via `crypto.randomBytes(12)` — never reused, never
//   counter-based.
// - We deliberately do NOT use AAD. The header bytes are not authenticated as
//   AAD because (1) the version byte is the only header field and (2) the
//   ciphertext itself encodes its own version-specific framing; adding AAD
//   would lock us into a specific salt that is harder to migrate at rotation
//   time.
// - `KeyProvider` returns `Result` so an unconfigured KEK surfaces as a typed
//   error rather than a thrown exception. The desktop wire-up in
//   `apps/desktop/electron/agent-host/key-provider.ts` (this chunk) layers
//   `safeStorage` on top.

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";

/**
 * Header byte that prefixes every sealed payload. Slot reserved for the
 * rotation phase deferred under DP-05-j: a future version may bump this and
 * pick a different cipher / nonce length / tag length. Phase 05 always writes
 * `0x01` and refuses to read anything else.
 */
export const ENCRYPTION_HEADER_VERSION = 0x01;

const NONCE_LENGTH_BYTES = 12;
const TAG_LENGTH_BYTES = 16;
const KEY_LENGTH_BYTES = 32; // AES-256
const HEADER_LENGTH_BYTES = 1; // [version:1]
const MIN_CIPHERTEXT_LENGTH =
  HEADER_LENGTH_BYTES + NONCE_LENGTH_BYTES + TAG_LENGTH_BYTES;

/**
 * Source of a 32-byte AES-256 KEK. The harness ships
 * `createEnvKeyProvider()` for dev / CI / tests. The desktop wire-up provides
 * a `safeStorage`-backed provider (DP-05-b) in
 * `apps/desktop/electron/agent-host/key-provider.ts`.
 *
 * Implementations MUST return exactly 32 bytes or a `HarnessError`. They MUST
 * NOT throw on a missing key — surface it as a typed error so callers can
 * decide whether to fall back or fail-stop.
 */
export interface KeyProvider {
  getKey(): Promise<Result<Uint8Array, HarnessError>>;
}

/**
 * Seal / open bytes at rest. The on-wire format is
 * `[version:1][nonce:12][ciphertext:N][tag:16]` per R4. `seal` always emits
 * `version = ENCRYPTION_HEADER_VERSION`; `open` refuses any other version.
 */
export interface BodyEncryptionAdapter {
  seal(plaintext: Uint8Array): Promise<Result<Uint8Array, HarnessError>>;
  open(ciphertext: Uint8Array): Promise<Result<Uint8Array, HarnessError>>;
}

export interface CreateEnvKeyProviderOptions {
  /** Defaults to `REVSMITH_LOCAL_STATE_KEK`. */
  readonly envVar?: string;
  /** Defaults to `"base64"`. */
  readonly encoding?: "base64" | "hex";
}

const DEFAULT_ENV_VAR = "REVSMITH_LOCAL_STATE_KEK";

// Security M4 (Phase 05 review): `Buffer.from(str, "base64")` silently drops
// invalid characters (including whitespace from a copy-paste mishap) and
// returns a possibly-short buffer. `Buffer.from(str, "hex")` stops at the
// first non-hex character. Both behaviors mean a misconfigured operator can
// silently end up with a key derived from sanitized input that differs from
// what they typed. We pre-validate the alphabet before decoding so the
// failure mode is "wrong format" instead of "decoded to a value you didn't
// expect".
const BASE64_RE = /^[A-Za-z0-9+/]+=*$/;
const HEX_RE = /^[0-9A-Fa-f]+$/;

function decodeKey(
  raw: string,
  encoding: "base64" | "hex",
): Result<Uint8Array, HarnessError> {
  if (encoding === "base64") {
    if (!BASE64_RE.test(raw)) {
      return err({
        kind: "validation_error",
        path: ["key"],
        message:
          "KEK base64 string must contain only [A-Za-z0-9+/] characters with optional trailing '=' padding; no whitespace or other characters allowed",
      });
    }
  } else {
    // hex: must be exactly 64 chars to decode to 32 bytes.
    if (raw.length !== KEY_LENGTH_BYTES * 2) {
      return err({
        kind: "validation_error",
        path: ["key"],
        message: `KEK hex string must be exactly ${KEY_LENGTH_BYTES * 2} characters; got ${raw.length}`,
      });
    }
    if (!HEX_RE.test(raw)) {
      return err({
        kind: "validation_error",
        path: ["key"],
        message: "KEK hex string must contain only [0-9A-Fa-f] characters",
      });
    }
  }

  let buf: Buffer;
  try {
    buf = Buffer.from(raw, encoding);
  } catch (caught) {
    return err({
      kind: "validation_error",
      path: ["key"],
      message: `key decode failed: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    });
  }
  if (buf.byteLength !== KEY_LENGTH_BYTES) {
    return err({
      kind: "validation_error",
      path: ["key"],
      message: `KEK must be ${KEY_LENGTH_BYTES} bytes; got ${buf.byteLength}`,
    });
  }
  // Normalize to a plain Uint8Array so callers never see a Node Buffer
  // subtype on the public surface.
  return ok(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
}

/**
 * Read a 32-byte KEK from `process.env`. Returns a `validation_error` if the
 * env var is missing, undecodable, or the wrong length. Reserved for
 * dev / CI / tests; production desktop uses the `safeStorage`-backed provider
 * in `apps/desktop/electron/agent-host/key-provider.ts` (DP-05-b).
 */
export function createEnvKeyProvider(
  options: CreateEnvKeyProviderOptions = {},
): KeyProvider {
  const envVar = options.envVar ?? DEFAULT_ENV_VAR;
  const encoding = options.encoding ?? "base64";
  return {
    async getKey(): Promise<Result<Uint8Array, HarnessError>> {
      const raw = process.env[envVar];
      if (raw === undefined || raw.length === 0) {
        return err({
          kind: "validation_error",
          path: ["env", envVar],
          message: `missing KEK env var: ${envVar}`,
        });
      }
      return decodeKey(raw, encoding);
    },
  };
}

export interface CreateAesGcmAdapterOptions {
  readonly keyProvider: KeyProvider;
}

/**
 * AES-256-GCM body encryption adapter using `node:crypto`. Wire format per
 * R4: `[version:1][nonce:12][ciphertext:N][tag:16]`. `seal` always writes
 * `version = ENCRYPTION_HEADER_VERSION`; `open` returns `validation_error`
 * for any other version, truncated payloads, or GCM tag mismatch (which
 * covers both wrong key and tampered ciphertext).
 */
export function createAesGcmAdapter(
  options: CreateAesGcmAdapterOptions,
): BodyEncryptionAdapter {
  const { keyProvider } = options;

  async function seal(
    plaintext: Uint8Array,
  ): Promise<Result<Uint8Array, HarnessError>> {
    const keyResult = await keyProvider.getKey();
    if (keyResult.isErr()) return err(keyResult.error);
    const key = keyResult.value;
    // Generate a fresh nonce per seal — required for GCM security.
    const nonce = randomBytes(NONCE_LENGTH_BYTES);
    let ciphertext: Buffer;
    let tag: Buffer;
    try {
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      tag = cipher.getAuthTag();
    } catch (caught) {
      // The vendor throws on programmer errors (wrong key length, invalid
      // nonce length, etc). We've validated lengths above, so anything here
      // is a programmer / install bug — surface it as `programmer_error`.
      return err({
        kind: "programmer_error",
        message: `aes-256-gcm seal failed: ${
          caught instanceof Error ? caught.message : String(caught)
        }`,
      });
    }
    const output = Buffer.concat([
      Buffer.from([ENCRYPTION_HEADER_VERSION]),
      nonce,
      ciphertext,
      tag,
    ]);
    // Normalize to a plain Uint8Array (Buffer is a subclass — keep the public
    // surface vendor-neutral).
    return ok(
      new Uint8Array(output.buffer, output.byteOffset, output.byteLength),
    );
  }

  async function open(
    ciphertext: Uint8Array,
  ): Promise<Result<Uint8Array, HarnessError>> {
    if (ciphertext.byteLength < MIN_CIPHERTEXT_LENGTH) {
      return err({
        kind: "validation_error",
        path: ["ciphertext"],
        message: `ciphertext shorter than minimum (${MIN_CIPHERTEXT_LENGTH} bytes)`,
      });
    }
    const version = ciphertext[0];
    if (version !== ENCRYPTION_HEADER_VERSION) {
      return err({
        kind: "validation_error",
        path: ["ciphertext", "version"],
        message: `unknown encryption version: 0x${(version ?? 0).toString(16)}`,
      });
    }
    const nonce = ciphertext.subarray(
      HEADER_LENGTH_BYTES,
      HEADER_LENGTH_BYTES + NONCE_LENGTH_BYTES,
    );
    const tag = ciphertext.subarray(ciphertext.byteLength - TAG_LENGTH_BYTES);
    const ct = ciphertext.subarray(
      HEADER_LENGTH_BYTES + NONCE_LENGTH_BYTES,
      ciphertext.byteLength - TAG_LENGTH_BYTES,
    );

    const keyResult = await keyProvider.getKey();
    if (keyResult.isErr()) return err(keyResult.error);
    const key = keyResult.value;

    let plaintext: Buffer;
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, nonce);
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ct), decipher.final()]);
    } catch (_caught) {
      // GCM tag verification throws here on (a) wrong key, (b) tampered
      // ciphertext, (c) tampered tag. All three are caller-visible failures
      // and indistinguishable at this layer; map to `validation_error` so the
      // caller can reject the row without crashing.
      //
      // Security M-1 (Phase 05 review): do NOT echo the underlying crypto
      // error message verbatim into `HarnessError.message` — future Node /
      // openssl versions may leak cipher state, partial buffers, or
      // parameter detail. The caller cannot distinguish wrong-key from
      // tampered-ciphertext anyway, so a fixed string is strictly more
      // useful and strictly less leaky.
      return err({
        kind: "validation_error",
        path: ["ciphertext"],
        message: "ciphertext authentication failed",
      });
    }
    return ok(
      new Uint8Array(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength),
    );
  }

  return { seal, open };
}
