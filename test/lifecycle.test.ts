import assert from "node:assert/strict";
import test from "node:test";
import {
  buildContainerCreatePayload,
  createContainer,
  startContainer,
  stopContainer,
  waitForContainerReadiness,
  type DockerOperations,
} from "../src/lifecycle.ts";

class StatusError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Docker request failed");
    this.status = status;
  }
}

test("lifecycle builds and starts a constrained job container through injected operations", async () => {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const operations: DockerOperations = {
    async request(method, path, body) {
      calls.push({ method, path, body });
      if (path.includes("/create")) return { Id: "created-1" };
      return {};
    },
    hasStatus: (error, status) => error instanceof StatusError && error.status === status,
  };
  const payload = buildContainerCreatePayload({
    image: "busybox:1.36", kind: "job", command: ["echo", "ok"], env: ["SAFE=value"],
    labels: { "io.knotplane.managed": "true" }, networkName: "environment-1",
    endpoints: { "environment-1": {} }, mounts: [], limits: { memoryMB: 64, pids: 32 },
  });
  const id = await createContainer(operations, "service revision", payload);
  await startContainer(operations, id);
  assert.equal(id, "created-1");
  assert.equal(calls[0]?.path, "/containers/create?name=service%20revision");
  assert.deepEqual((payload.HostConfig as Record<string, unknown>).RestartPolicy, { Name: "no" });
  assert.equal(calls[1]?.path, "/containers/created-1/start");
});

test("lifecycle handles already-running and readiness probe retries", async () => {
  let probes = 0;
  let inspections = 0;
  const operations: DockerOperations = {
    async request(_method, path) {
      if (path.endsWith("/start") || path.endsWith("/stop?t=10")) throw new StatusError(304);
      if (path.endsWith("/json")) return { State: { Running: true, Health: { Status: "healthy" } } };
      return {};
    },
    hasStatus: (error, status) => error instanceof StatusError && error.status === status,
  };
  await startContainer(operations, "same");
  await stopContainer(operations, "same");
  await waitForContainerReadiness(operations, "same", {
    web: true,
    probe: async () => { probes += 1; if (probes === 1) throw new Error("not ready"); },
    sleep: async () => { inspections += 1; },
  });
  assert.equal(probes, 2);
  assert.equal(inspections, 1);
});
