// Tests for `ConnectionLookupQuery/Result/Error` schemas (Phase 12 / Chunk 5).
//
// The port's runtime contract is exercised through the in-memory impl
// (see `in-memory-connection-lookup.test.ts`); these tests focus on
// schema validation at the typed boundary.

import { describe, expect, it } from "vitest";
import {
  ConnectionLookupErrorSchema,
  ConnectionLookupQuerySchema,
  ConnectionLookupResultSchema,
  ConnectionStatusSchema,
} from "../connection-lookup-port.js";

describe("ConnectionStatusSchema", () => {
  it("accepts the closed taxonomy", () => {
    for (const value of ["active", "pending", "missing", "expired", "revoked"]) {
      expect(ConnectionStatusSchema.parse(value)).toBe(value);
    }
  });

  it("rejects unknown status values", () => {
    expect(ConnectionStatusSchema.safeParse("disabled").success).toBe(false);
    expect(ConnectionStatusSchema.safeParse("").success).toBe(false);
    expect(ConnectionStatusSchema.safeParse(null).success).toBe(false);
  });
});

describe("ConnectionLookupQuerySchema", () => {
  it("accepts a valid query", () => {
    const r = ConnectionLookupQuerySchema.safeParse({
      orgId: "org_1",
      employeeId: "emp_1",
      appSlug: "gmail",
    });
    expect(r.success).toBe(true);
  });

  it("rejects empty fields", () => {
    expect(
      ConnectionLookupQuerySchema.safeParse({
        orgId: "",
        employeeId: "emp_1",
        appSlug: "gmail",
      }).success,
    ).toBe(false);
    expect(
      ConnectionLookupQuerySchema.safeParse({
        orgId: "org_1",
        employeeId: "",
        appSlug: "gmail",
      }).success,
    ).toBe(false);
    expect(
      ConnectionLookupQuerySchema.safeParse({
        orgId: "org_1",
        employeeId: "emp_1",
        appSlug: "",
      }).success,
    ).toBe(false);
  });

  it("rejects fields longer than 64 chars", () => {
    const tooLong = "a".repeat(65);
    expect(
      ConnectionLookupQuerySchema.safeParse({
        orgId: tooLong,
        employeeId: "emp_1",
        appSlug: "gmail",
      }).success,
    ).toBe(false);
  });

  it("rejects extra/unknown fields (strict)", () => {
    const r = ConnectionLookupQuerySchema.safeParse({
      orgId: "org_1",
      employeeId: "emp_1",
      appSlug: "gmail",
      extra: "x",
    });
    expect(r.success).toBe(false);
  });
});

describe("ConnectionLookupResultSchema", () => {
  it("accepts a minimal valid result", () => {
    const r = ConnectionLookupResultSchema.safeParse({
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: [],
    });
    expect(r.success).toBe(true);
  });

  it("accepts a full result with provider account id", () => {
    const r = ConnectionLookupResultSchema.safeParse({
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "expired",
      scopes: ["gmail.send", "gmail.readonly"],
      providerConnectedAccountId: "ca_abc",
    });
    expect(r.success).toBe(true);
  });

  it("rejects > 64 scopes", () => {
    const tooMany = Array.from({ length: 65 }, (_, i) => `scope_${i}`);
    const r = ConnectionLookupResultSchema.safeParse({
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: tooMany,
    });
    expect(r.success).toBe(false);
  });

  it("rejects scope strings > 128 chars", () => {
    const r = ConnectionLookupResultSchema.safeParse({
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: ["a".repeat(129)],
    });
    expect(r.success).toBe(false);
  });

  it("rejects unknown status", () => {
    const r = ConnectionLookupResultSchema.safeParse({
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "disabled",
      scopes: [],
    });
    expect(r.success).toBe(false);
  });
});

describe("ConnectionLookupErrorSchema", () => {
  it("accepts each discriminant", () => {
    for (const kind of ["validation", "not_found", "internal"] as const) {
      const r = ConnectionLookupErrorSchema.safeParse({
        kind,
        message: "x",
      });
      expect(r.success).toBe(true);
    }
  });

  it("rejects unknown kind", () => {
    expect(
      ConnectionLookupErrorSchema.safeParse({
        kind: "boom",
        message: "x",
      }).success,
    ).toBe(false);
  });

  it("rejects missing message", () => {
    expect(
      ConnectionLookupErrorSchema.safeParse({
        kind: "internal",
      }).success,
    ).toBe(false);
  });
});
