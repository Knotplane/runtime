export type DockerResponse = {
  status: number;
  body: unknown;
};

export interface DockerTransport {
  request(method: string, path: string, body?: unknown): Promise<DockerResponse>;
  /** Used only for Docker's registry auth transport header. */
  requestWithHeaders?(method: string, path: string, body: unknown, headers: Record<string, string>): Promise<DockerResponse>;
  requestBuffer?(method: string, path: string, body?: unknown, contentType?: string, maximumBytes?: number): Promise<{ status: number; body: Buffer }>;
}

export class DockerApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "DockerApiError";
    this.status = status;
  }
}

export function dockerErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "message" in body) {
    const message = (body as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return fallback;
}

export async function dockerRequest(
  transport: DockerTransport,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const response = await transport.request(method, path, body);
  if (response.status < 200 || response.status >= 300) {
    throw new DockerApiError(dockerErrorMessage(response.body, `Docker API returned ${response.status}`), response.status);
  }
  return response.body;
}

/** Docker multiplexes non-TTY stdout and stderr in eight-byte framed chunks. */
export function decodeDockerLogStream(buffer: Buffer): string {
  return decodeDockerMultiplexedStream(buffer).toString("utf8");
}

/** Returns the merged stdout/stderr payload from a non-TTY Docker stream. */
export function decodeDockerMultiplexedStream(buffer: Buffer): Buffer {
  if (buffer.length < 8) return buffer;
  const chunks: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(offset + 4);
    const end = offset + 8 + size;
    if (end > buffer.length) return buffer;
    chunks.push(buffer.subarray(offset + 8, end));
    offset = end;
  }
  return offset === buffer.length ? Buffer.concat(chunks) : buffer;
}

/** Extracts only stdout from a non-TTY Docker stream, preserving binary output. */
export function decodeDockerStdoutStream(buffer: Buffer, strict = false): Buffer {
  if (buffer.length === 0) return buffer;
  if (buffer.length < 8) {
    if (strict) throw new Error("Docker exec stream is malformed");
    return buffer;
  }
  const chunks: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const stream = buffer[offset];
    const size = buffer.readUInt32BE(offset + 4);
    const end = offset + 8 + size;
    if (end > buffer.length) {
      if (strict) throw new Error("Docker exec stream is malformed");
      return buffer;
    }
    if (stream !== 1 && stream !== 2) {
      if (strict) throw new Error("Docker exec stream is malformed");
      return buffer;
    }
    if (stream === 1) chunks.push(buffer.subarray(offset + 8, end));
    offset = end;
  }
  if (offset === buffer.length) return Buffer.concat(chunks);
  if (strict) throw new Error("Docker exec stream is malformed");
  return buffer;
}
