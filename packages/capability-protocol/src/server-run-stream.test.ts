import { describe, expect, it } from "vitest";
import {
  SERVER_RUN_STREAM_PART_TOPIC,
  ServerRunStreamSubscriptionTokenSchema,
  serverRunStreamChannelName,
} from "./index.js";

describe("server run stream contract", () => {
  it("builds the run-scoped realtime channel name", () => {
    expect(serverRunStreamChannelName("run_1")).toBe("server-run:run_1");
    expect(SERVER_RUN_STREAM_PART_TOPIC).toBe("part");
  });

  it("validates the browser subscription token envelope", () => {
    expect(
      ServerRunStreamSubscriptionTokenSchema.parse({
        agentRunId: "run_1",
        channel: "server-run:run_1",
        topics: ["part"],
        key: "rt_key",
        apiBaseUrl: "https://api.inngest.com",
      }),
    ).toEqual({
      agentRunId: "run_1",
      channel: "server-run:run_1",
      topics: ["part"],
      key: "rt_key",
      apiBaseUrl: "https://api.inngest.com",
    });
  });

  it("rejects tokens missing the bounded part topic", () => {
    expect(
      ServerRunStreamSubscriptionTokenSchema.safeParse({
        agentRunId: "run_1",
        channel: "server-run:run_1",
        topics: ["other"],
        key: "rt_key",
      }).success,
    ).toBe(false);
  });
});
