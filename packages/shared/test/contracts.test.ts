import assert from "node:assert/strict";
import { bridgeFilePathSchema, bridgeFileReadParamsSchema } from "../desktop/file-operations-bridge";
import {
  createConvexStorageUri,
  createLocalStorageUri,
  isConvexStorageUri,
  isLocalStorageUri,
  parseConvexStorageUri,
  parseLocalStorageUri,
} from "../storage/uri";
import {
  flagDefinitions,
  getFlagSnapshot,
  parseFlagValue,
  readEnvFlag,
} from "../flags";

const localUri = createLocalStorageUri({
  nodeId: "node_1",
  workspaceGrantId: "grant_1",
  fileId: "file_1",
});

assert.equal(localUri, "local://node_1/grant_1/file_1");
assert.deepEqual(parseLocalStorageUri(localUri), {
  nodeId: "node_1",
  workspaceGrantId: "grant_1",
  fileId: "file_1",
});
assert.equal(isLocalStorageUri(localUri), true);
assert.equal(isLocalStorageUri("local://node_1/grant_1/../secret"), false);
assert.equal(isLocalStorageUri("local://node_1/grant_1/folder/file"), false);
assert.deepEqual(parseLocalStorageUri("local://node:1/grant|1/file.1"), {
  nodeId: "node:1",
  workspaceGrantId: "grant|1",
  fileId: "file.1",
});

const convexUri = createConvexStorageUri("storage_1");
assert.equal(convexUri, "convex://_storage/storage_1");
assert.deepEqual(parseConvexStorageUri(convexUri), { storageId: "storage_1" });
assert.equal(isConvexStorageUri(convexUri), true);

assert.equal(bridgeFilePathSchema.parse(localUri), localUri);
assert.equal(bridgeFilePathSchema.parse("reports/q1.md"), "reports/q1.md");
assert.deepEqual(bridgeFileReadParamsSchema.parse({ path: "reports/q1.md" }), {
  path: "reports/q1.md",
});
assert.deepEqual(bridgeFileReadParamsSchema.parse({
  path: "reports/q1.md",
  offsetBytes: 10,
  maxBytes: 20,
}), {
  path: "reports/q1.md",
  offsetBytes: 10,
  maxBytes: 20,
});

for (const path of [
  "/Users/alice/report.md",
  "\\Users\\alice\\report.md",
  "C:/Users/alice/report.md",
  "C:\\Users\\alice\\report.md",
  "C:report.md",
  "C:.",
  "C:..\\secrets.txt",
  "../secrets.txt",
  "reports/../secrets.txt",
  "reports\\..\\secrets.txt",
]) {
  assert.equal(bridgeFilePathSchema.safeParse(path).success, false, path);
}

const snapshot = getFlagSnapshot({});
assert.equal(snapshot.desktopAlpha, false);
assert.equal(parseFlagValue("enabled"), true);
assert.equal(parseFlagValue("OFF"), false);
assert.equal(parseFlagValue("unknown"), undefined);

const definition = flagDefinitions.localFiles;
assert.equal(
  readEnvFlag("localFiles", {
    [definition.envVar]: "true",
    [definition.publicEnvVar]: "false",
  }),
  true,
);
