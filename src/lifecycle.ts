/**
 * The runtime never opens a Docker socket. Core supplies this small operation
 * interface after applying its transport, audit, and error handling policy.
 */
export type DockerOperations = {
  request(method: string, path: string, body?: unknown): Promise<unknown>;
  hasStatus(error: unknown, status: number): boolean;
};

export type ContainerCreateInput = {
  image: string;
  kind?: "web" | "bot" | "job";
  command?: string[];
  env: string[];
  labels: Record<string, string>;
  networkName: string;
  endpoints: Record<string, { Aliases?: string[] }>;
  mounts: readonly { Type: "volume"; Source: string; Target: string; ReadOnly: boolean }[];
  limits?: { cpu?: number; memoryMB?: number; pids?: number };
  /** An explicit host mapping is only supplied for a direct public service. */
  publishedPort?: { containerPort: number; hostPort: number; bindAddress: string };
};

type Inspection = { State?: { Running?: boolean; Health?: { Status?: string } } };

function segment(value: string): string {
  return encodeURIComponent(value);
}

export function buildContainerCreatePayload(input: ContainerCreateInput): Record<string, unknown> {
  const publishedPort = input.publishedPort;
  const portKey = publishedPort ? `${publishedPort.containerPort}/tcp` : undefined;
  return {
    Image: input.image,
    ...(input.kind === "job" ? { Entrypoint: input.command, Cmd: [] } : {}),
    ...(input.env.length > 0 ? { Env: input.env } : {}),
    Labels: input.labels,
    HostConfig: {
      NetworkMode: input.networkName,
      ...(input.kind === "job" ? { RestartPolicy: { Name: "no" } } : {}),
      ...(input.mounts.length > 0 ? { Mounts: input.mounts } : {}),
      ...(input.limits?.cpu ? { NanoCpus: Math.round(input.limits.cpu * 1_000_000_000) } : {}),
      ...(input.limits?.memoryMB ? { Memory: input.limits.memoryMB * 1024 * 1024 } : {}),
      ...(input.limits?.pids ? { PidsLimit: input.limits.pids } : {}),
      ...(publishedPort && portKey ? {
        PortBindings: {
          [portKey]: [{ HostIp: publishedPort.bindAddress, HostPort: String(publishedPort.hostPort) }],
        },
      } : {}),
    },
    ...(portKey ? { ExposedPorts: { [portKey]: {} } } : {}),
    NetworkingConfig: { EndpointsConfig: input.endpoints },
  };
}

export async function createContainer(
  operations: DockerOperations,
  name: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const created = await operations.request(
    "POST",
    `/containers/create?name=${segment(name)}`,
    payload,
  );
  const id = created && typeof created === "object" ? (created as { Id?: unknown }).Id : undefined;
  if (typeof id !== "string" || id.length === 0) throw new Error("Docker did not return a container ID");
  return id;
}

export async function startContainer(operations: DockerOperations, id: string): Promise<void> {
  try {
    await operations.request("POST", `/containers/${segment(id)}/start`);
  } catch (error) {
    if (!operations.hasStatus(error, 304)) throw error;
  }
}

export async function stopContainer(operations: DockerOperations, id: string): Promise<void> {
  try {
    await operations.request("POST", `/containers/${segment(id)}/stop?t=10`);
  } catch (error) {
    if (!operations.hasStatus(error, 304)) throw error;
  }
}

export async function waitForContainerReadiness(
  operations: DockerOperations,
  id: string,
  options: { web: boolean; probe?: () => Promise<void>; timeoutMs?: number; sleep?: (milliseconds: number) => Promise<void> },
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const sleep = options.sleep ?? ((milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const deadline = Date.now() + timeoutMs;
  let lastProbeError: Error | null = null;
  while (Date.now() < deadline) {
    const inspection = await operations.request("GET", `/containers/${segment(id)}/json`) as Inspection;
    if (!inspection.State?.Running) throw new Error("Container exited before it became ready");
    const health = inspection.State.Health?.Status;
    if (health === undefined || health === "healthy") {
      if (options.web && options.probe) {
        try {
          await options.probe();
        } catch (error) {
          lastProbeError = error instanceof Error ? error : new Error("Ingress TCP readiness probe failed");
          await sleep(250);
          continue;
        }
      }
      return;
    }
    if (health === "unhealthy") throw new Error("Container health check failed");
    await sleep(250);
  }
  throw lastProbeError ?? new Error("Timed out waiting for container readiness");
}
