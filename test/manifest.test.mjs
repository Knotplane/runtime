import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { configureDockerHost, dockerRequest } from "../src/docker.ts";

test("runtime manifest declares only supported Docker capabilities", async () => {
  const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.apiVersion, "knotplane.extensions/v1");
  assert.deepEqual(manifest.runtime.serviceKinds, ["web", "bot", "job"]);
  assert.deepEqual(manifest.capabilities, [
    "docker.service-reconcile",
    "docker.jobs",
    "docker.dynamic-runtime",
    "docker.media-transform",
    "docker.browser-capture",
  ]);
});

test("runtime accepts a Core-provided Docker transport", async () => {
  const source = await readFile(new URL("../src/docker.ts", import.meta.url), "utf8");
  assert.match(source, /export interface DockerTransport/);
  assert.doesNotMatch(source, /class UnixDockerTransport/);
  assert.doesNotMatch(source, /function decodeDockerMultiplexedStream/);
});

test("runtime delegates Docker helpers to its injected Core host", async () => {
  class CoreDockerError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }
  const expected = new CoreDockerError("missing", 404);
  configureDockerHost({
    DockerApiError: CoreDockerError,
    dockerRequest: async () => { throw expected; },
    decodeDockerStdoutStream: (value) => value,
    decodeDockerLogStream: (value) => value.toString("utf8"),
  });
  const transport = { request: async () => ({ status: 200, body: {} }) };
  await assert.rejects(() => dockerRequest(transport, "GET", "/missing"), (error) => error === expected);
});
