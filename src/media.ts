import {
  decodeDockerLogStream,
  dockerRequest,
  type DockerTransport,
} from "./docker.ts";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maxWire = 8 * 1024 * 1024;
const image = process.env.KNOTPLANE_MEDIA_WORKER_IMAGE ??
  "knotplane/media-worker:local";
const prefix = "io.knotplane.";
type Row = Record<string, unknown>;

function record(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Media request is invalid");
  }
  return value as Row;
}
function id(value: unknown, name: string): string {
  if (typeof value !== "string" || !uuid.test(value)) {
    throw new Error(`${name} is invalid`);
  }
  return value;
}
function body(
  value: unknown,
  maximum = 4 * 1024 * 1024,
  label = "Media input",
): string {
  if (
    typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length > Math.ceil(maximum * 4 / 3) + 8
  ) throw new Error(`${label} is invalid`);
  const decoded = Buffer.from(value, "base64url");
  if (
    !decoded.length || decoded.length > maximum ||
    decoded.toString("base64url") !== value
  ) throw new Error(`${label} is invalid`);
  return value;
}
function segment(value: string): string {
  return encodeURIComponent(value);
}
function tar(name: string, content: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, "ascii");
  header.write("0000644\0", 100, "ascii");
  header.write("0001751\0", 108, "ascii");
  header.write("0001751\0", 116, "ascii");
  header.write(
    content.length.toString(8).padStart(11, "0") + "\0",
    124,
    "ascii",
  );
  header.write("00000000000\0", 136, "ascii");
  header.fill(0x20, 148, 156);
  header.write("0", 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return Buffer.concat([
    header,
    content,
    Buffer.alloc((512 - content.length % 512) % 512),
    Buffer.alloc(1024),
  ]);
}
function untarOne(archive: Buffer, name: string): Buffer {
  if (archive.length < 1536) throw new Error("Media worker archive is invalid");
  const actual = archive.subarray(0, 100).toString("utf8").replace(/\0.*$/, ""),
    raw = archive.subarray(124, 136).toString("ascii").replace(/\0.*$/, " ")
      .trim();
  if (actual !== name || !/^[0-7]+$/.test(raw)) {
    throw new Error("Media worker archive is invalid");
  }
  const size = parseInt(raw, 8);
  if (
    !Number.isSafeInteger(size) || size < 1 || size > maxWire ||
    512 + size > archive.length
  ) throw new Error("Media worker archive is invalid");
  return archive.subarray(512, 512 + size);
}
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs a fixed image/browser worker with no network, no host mounts, no secrets,
 * tight resources, and guaranteed container deletion. Docker archive staging
 * requires a disposable writable root; process write access is restricted to
 * the dedicated /input directory and /tmp tmpfs. */
export async function executeMedia(
  docker: DockerTransport,
  action: string,
  raw: Row,
): Promise<unknown> {
  if (!["transform", "capture", "pdf"].includes(action)) {
    throw new Error("Media action is unsupported");
  }
  const input = record(raw),
    instanceId = id(input.instanceId, "instanceId"),
    groupId = id(input.groupId, "groupId"),
    operationId = id(input.operationId, "operationId");
  const payload = body(input.input);
  if (
    action === "transform" ? input.kind !== "image" : input.kind !== "browser"
  ) throw new Error("Media worker kind is invalid");
  const name = `knotplane-media-${operationId.replaceAll("-", "")}`;
  let containerId: string | null = null;
  try {
    const created = await dockerRequest(
      docker,
      "POST",
      `/containers/create?name=${segment(name)}`,
      {
        Image: image,
        User: "pwuser",
        WorkingDir: "/tmp",
        Cmd: [
          "node",
          "/app/src/media-worker/main.ts",
          "/input/input.json",
          "/tmp/output.json",
        ],
        Labels: {
          [`${prefix}managed`]: "true",
          [`${prefix}kind`]: "media-worker",
          [`${prefix}instance-id`]: instanceId,
          [`${prefix}media-group-id`]: groupId,
          [`${prefix}media-operation-id`]: operationId,
        },
        NetworkDisabled: true,
        HostConfig: {
          NetworkMode: "none",
          CapDrop: ["ALL"],
          SecurityOpt: ["no-new-privileges:true"],
          RestartPolicy: { Name: "no" },
          Memory: 384 * 1024 * 1024,
          NanoCpus: 750_000_000,
          // Chromium's multi-process renderer needs more than image transforms.
          // The media worker retains its 384 MiB memory, network, capability,
          // and tmpfs restrictions.
          PidsLimit: input.kind === "browser" ? 256 : 96,
          Tmpfs: { "/tmp": "rw,nosuid,nodev,mode=1777,size=32m" },
        },
      },
    ) as { Id?: unknown };
    if (typeof created.Id !== "string") {
      throw new Error("Media worker was not created");
    }
    containerId = created.Id;
    if (!docker.requestBuffer) {
      throw new Error("Media worker archive transport is unavailable");
    }
    await dockerRequest(
      docker,
      "POST",
      `/containers/${segment(containerId)}/start`,
    );
    const staged = await docker.requestBuffer(
      "PUT",
      `/containers/${segment(containerId)}/archive?path=%2Finput`,
      tar(
        "input.json",
        Buffer.from(JSON.stringify({ ...input, input: payload })),
      ),
      "application/x-tar",
      5 * 1024 * 1024 + 4096,
    );
    if (staged.status < 200 || staged.status >= 300) {
      throw new Error("Media worker input could not be staged");
    }
    const deadline = Date.now() + 15_000;
    let inspection:
      | { State?: { Running?: boolean; ExitCode?: number } }
      | null = null;
    while (Date.now() < deadline) {
      inspection = await dockerRequest(
        docker,
        "GET",
        `/containers/${segment(containerId)}/json`,
      ) as { State?: { Running?: boolean; ExitCode?: number } };
      if (!inspection.State?.Running) break;
      await sleep(50);
    }
    if (!inspection || inspection.State?.Running) {
      await docker.request("POST", `/containers/${segment(containerId)}/kill`)
        .catch(() => undefined);
      throw new Error("Media worker timed out");
    }
    const logs = await docker.requestBuffer(
      "GET",
      `/containers/${
        segment(containerId)
      }/logs?stdout=true&stderr=false&tail=1`,
      undefined,
      undefined,
      maxWire + 4096,
    );
    if (logs.status < 200 || logs.status >= 300) {
      throw new Error("Media worker did not produce output");
    }
    const output = record(JSON.parse(decodeDockerLogStream(logs.body)));
    if (typeof output.error === "string") {
      throw new Error("Media worker failed");
    }
    const result = body(output.body, maxWire, "Media worker output");
    if (
      typeof output.contentType !== "string" ||
      !/^[-+./A-Za-z0-9]+$/.test(output.contentType)
    ) throw new Error("Media worker output is invalid");
    return { body: result, contentType: output.contentType };
  } finally {
    if (containerId) {
      await docker.request(
        "DELETE",
        `/containers/${segment(containerId)}?force=true&v=true`,
      ).catch(() => undefined);
    }
  }
}
