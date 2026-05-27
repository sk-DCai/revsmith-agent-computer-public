// Tests for `createInMemoryConnectionLookupPort` (Phase 12 / Chunk 5).

import { describe, expect, it } from "vitest";
import { createInMemoryConnectionLookupPort } from "../in-memory-connection-lookup.js";

const QUERY = {
  orgId: "org_1",
  employeeId: "emp_1",
  appSlug: "gmail",
} as const;

describe("createInMemoryConnectionLookupPort", () => {
  it("returns Ok(null) for unseeded keys", async () => {
    const port = createInMemoryConnectionLookupPort();
    const r = await port.lookup(QUERY);
    expect(r.isOk()).toBe(true);
    if (r.isOk()) {
      expect(r.value).toBeNull();
    }
  });

  it("returns the seeded result for an exact key match", async () => {
    const port = createInMemoryConnectionLookupPort();
    port.seed(QUERY, {
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: ["gmail.send"],
    });
    const r = await port.lookup(QUERY);
    expect(r.isOk()).toBe(true);
    if (r.isOk()) {
      expect(r.value).not.toBeNull();
      expect(r.value?.connectionId).toBe("conn_1");
      expect(r.value?.status).toBe("active");
      expect(r.value?.scopes).toEqual(["gmail.send"]);
    }
  });

  it("isolates entries per (orgId, employeeId, appSlug) tuple", async () => {
    const port = createInMemoryConnectionLookupPort();
    port.seed(QUERY, {
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: [],
    });
    const otherOrg = await port.lookup({ ...QUERY, orgId: "org_2" });
    const otherEmp = await port.lookup({ ...QUERY, employeeId: "emp_2" });
    const otherSlug = await port.lookup({ ...QUERY, appSlug: "hubspot" });
    expect(otherOrg.isOk() && otherOrg.value).toBeNull();
    expect(otherEmp.isOk() && otherEmp.value).toBeNull();
    expect(otherSlug.isOk() && otherSlug.value).toBeNull();
  });

  it("seed is idempotent — last write wins on the same key", async () => {
    const port = createInMemoryConnectionLookupPort();
    port.seed(QUERY, {
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: ["gmail.send"],
    });
    port.seed(QUERY, {
      appSlug: "gmail",
      connectionId: "conn_2",
      status: "expired",
      scopes: ["gmail.readonly"],
    });
    const r = await port.lookup(QUERY);
    expect(r.isOk()).toBe(true);
    if (r.isOk()) {
      expect(r.value?.connectionId).toBe("conn_2");
      expect(r.value?.status).toBe("expired");
    }
  });

  it("unseed removes the row", async () => {
    const port = createInMemoryConnectionLookupPort();
    port.seed(QUERY, {
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: [],
    });
    expect(port.unseed(QUERY)).toBe(true);
    const r = await port.lookup(QUERY);
    expect(r.isOk() && r.value).toBeNull();
    expect(port.unseed(QUERY)).toBe(false);
  });

  it("list returns a snapshot of seeded rows", async () => {
    const port = createInMemoryConnectionLookupPort();
    port.seed(QUERY, {
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: [],
    });
    port.seed(
      { ...QUERY, appSlug: "hubspot" },
      {
        appSlug: "hubspot",
        connectionId: "conn_2",
        status: "expired",
        scopes: [],
      },
    );
    const all = port.list();
    expect(all).toHaveLength(2);
  });

  it("returns Err(validation) when query is invalid", async () => {
    const port = createInMemoryConnectionLookupPort();
    const r = await port.lookup({
      orgId: "",
      employeeId: "emp_1",
      appSlug: "gmail",
    });
    expect(r.isErr()).toBe(true);
    if (r.isErr()) {
      expect(r.error.kind).toBe("validation");
      expect(r.error.message).toContain("orgId");
    }
  });

  it("supports providerConnectedAccountId pass-through", async () => {
    const port = createInMemoryConnectionLookupPort();
    port.seed(QUERY, {
      appSlug: "gmail",
      connectionId: "conn_1",
      status: "active",
      scopes: [],
      providerConnectedAccountId: "ca_xyz",
    });
    const r = await port.lookup(QUERY);
    expect(r.isOk()).toBe(true);
    if (r.isOk()) {
      expect(r.value?.providerConnectedAccountId).toBe("ca_xyz");
    }
  });
});
