import { describe, expect, it } from "vitest";
import { createInMemoryCredentialBroker } from "../in-memory-credential-broker.js";
import type { CredentialRequest } from "../credential-request.js";
import type { CredentialType } from "../credential-type.js";

function baseRequest(
  overrides: Partial<CredentialRequest> = {},
): CredentialRequest {
  return {
    type: "oauth_app_connection",
    requestId: "req-1",
    scope: {
      orgId: "org-1",
      employeeId: "emp-1",
      runId: "run-1",
    },
    ...overrides,
  };
}

describe("createInMemoryCredentialBroker", () => {
  it("rejects malformed CredentialRequest with a validation error", async () => {
    const broker = createInMemoryCredentialBroker();
    const result = await broker.requestCredential({
      // Invalid: empty requestId, missing scope fields after cast.
      type: "oauth_app_connection",
      requestId: "",
      scope: {
        orgId: "org-1",
        employeeId: "emp-1",
        runId: "run-1",
      },
    } satisfies CredentialRequest);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
    }
  });

  it("rejects unknown credential type with a validation error", async () => {
    const broker = createInMemoryCredentialBroker();
    const result = await broker.requestCredential({
      type: "not_a_real_type",
      requestId: "req-bad",
      scope: { orgId: "o", employeeId: "e", runId: "r" },
    } as unknown as CredentialRequest);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
    }
  });

  it("is idempotent on requestId: same id returns the same envelope", async () => {
    let counter = 0;
    const broker = createInMemoryCredentialBroker({
      idFactory: () => `id-${++counter}`,
    });
    const first = await broker.requestCredential(baseRequest());
    const second = await broker.requestCredential(baseRequest());
    expect(first).toEqual(second);
    // Only one id should have been minted across the two calls.
    expect(counter).toBe(1);
  });

  it("distinct requestIds produce distinct results", async () => {
    let counter = 0;
    const broker = createInMemoryCredentialBroker({
      idFactory: () => `id-${++counter}`,
    });
    const a = await broker.requestCredential(baseRequest({ requestId: "a" }));
    const b = await broker.requestCredential(baseRequest({ requestId: "b" }));
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (a.ok && b.ok && a.value.kind === "scoped_client" && b.value.kind === "scoped_client") {
      expect(a.value.clientId).not.toBe(b.value.clientId);
    }
  });

  it("allowList blocks unlisted credential types with denied envelope", async () => {
    const broker = createInMemoryCredentialBroker({
      allowList: new Set<CredentialType>(["oauth_app_connection"]),
    });
    const result = await broker.requestCredential(
      baseRequest({ type: "env_var", requestId: "req-env" }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("denied");
      if (result.value.kind === "denied") {
        expect(result.value.code).toBe("credential_type_not_allowed");
      }
    }
  });

  it("allowList lets through listed credential types", async () => {
    const broker = createInMemoryCredentialBroker({
      allowList: new Set<CredentialType>(["oauth_app_connection"]),
    });
    const result = await broker.requestCredential(baseRequest());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("scoped_client");
    }
  });

  it("returns scoped_client for oauth_app_connection and api_key_provider", async () => {
    const broker = createInMemoryCredentialBroker();
    const oauth = await broker.requestCredential(baseRequest({ requestId: "o" }));
    const api = await broker.requestCredential(
      baseRequest({ type: "api_key_provider", requestId: "a" }),
    );
    expect(oauth.ok && oauth.value.kind === "scoped_client").toBe(true);
    expect(api.ok && api.value.kind === "scoped_client").toBe(true);
  });

  it("returns token_lease for os_keychain_secret and env_var", async () => {
    const broker = createInMemoryCredentialBroker();
    const keychain = await broker.requestCredential(
      baseRequest({ type: "os_keychain_secret", requestId: "k" }),
    );
    const envVar = await broker.requestCredential(
      baseRequest({ type: "env_var", requestId: "e" }),
    );
    expect(keychain.ok && keychain.value.kind === "token_lease").toBe(true);
    expect(envVar.ok && envVar.value.kind === "token_lease").toBe(true);
  });

  it("honors clock and ttlMs: expiresAt = clock() + ttlMs", async () => {
    const fixedNow = 1_700_000_000_000;
    const ttlMs = 90_000;
    const broker = createInMemoryCredentialBroker({
      clock: () => fixedNow,
      ttlMs,
    });
    const result = await broker.requestCredential(baseRequest());
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "scoped_client") {
      expect(result.value.expiresAt).toBe(fixedNow + ttlMs);
    }
  });

  it("honors injected idFactory", async () => {
    const broker = createInMemoryCredentialBroker({
      idFactory: () => "deterministic-id",
    });
    const result = await broker.requestCredential(baseRequest());
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "scoped_client") {
      expect(result.value.clientId).toBe("in-memory-deterministic-id");
    }
  });

  it("token_lease scope encodes orgId:employeeId:runId", async () => {
    const broker = createInMemoryCredentialBroker({
      idFactory: () => "x",
    });
    const result = await broker.requestCredential(
      baseRequest({
        type: "env_var",
        requestId: "req-env",
        scope: { orgId: "acme", employeeId: "ada", runId: "run-42" },
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "token_lease") {
      expect(result.value.scope).toBe("acme:ada:run-42");
    }
  });

  it("releaseLease returns ok for a known scoped_client handle", async () => {
    let counter = 0;
    const broker = createInMemoryCredentialBroker({
      idFactory: () => `id-${++counter}`,
    });
    const issued = await broker.requestCredential(baseRequest());
    expect(issued.ok).toBe(true);
    if (issued.ok && issued.value.kind === "scoped_client") {
      const released = await broker.releaseLease(issued.value.clientId);
      expect(released.ok).toBe(true);
    }
  });

  it("releaseLease returns ok for a known token_lease handle", async () => {
    const broker = createInMemoryCredentialBroker({
      idFactory: () => "x",
    });
    const issued = await broker.requestCredential(
      baseRequest({ type: "env_var", requestId: "e" }),
    );
    expect(issued.ok).toBe(true);
    if (issued.ok && issued.value.kind === "token_lease") {
      const released = await broker.releaseLease(issued.value.leaseId);
      expect(released.ok).toBe(true);
    }
  });

  it("releaseLease returns not_found for an unknown lease id", async () => {
    const broker = createInMemoryCredentialBroker();
    const released = await broker.releaseLease("does-not-exist");
    expect(released.ok).toBe(false);
    if (!released.ok) {
      expect(released.error.kind).toBe("not_found");
    }
  });

  it("releaseLease is single-use: releasing the same lease twice returns not_found the second time", async () => {
    const broker = createInMemoryCredentialBroker({
      idFactory: () => "x",
    });
    const issued = await broker.requestCredential(
      baseRequest({ type: "env_var", requestId: "e" }),
    );
    if (issued.ok && issued.value.kind === "token_lease") {
      const first = await broker.releaseLease(issued.value.leaseId);
      expect(first.ok).toBe(true);
      const second = await broker.releaseLease(issued.value.leaseId);
      expect(second.ok).toBe(false);
    }
  });
});
