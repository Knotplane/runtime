/** The Agent owns Docker I/O and installs these shared helpers at startup. */
export type DockerResponse = { status: number; body: unknown };

export interface DockerTransport {
  request(method: string, path: string, body?: unknown): Promise<DockerResponse>;
  requestWithHeaders?(method: string, path: string, body: unknown, headers: Record<string, string>): Promise<DockerResponse>;
  requestBuffer?(method: string, path: string, body?: unknown, contentType?: string, maximumBytes?: number): Promise<{ status: number; body: Buffer }>;
}

export type DockerApiErrorInstance = Error & { readonly status: number };
export type DockerApiErrorConstructor = new (message: string, status: number) => DockerApiErrorInstance;
/** Installed from the host so `instanceof` preserves the Core error type. */
export let DockerApiError: DockerApiErrorConstructor;

type Host = {
  DockerApiError: DockerApiErrorConstructor;
  dockerRequest(docker: DockerTransport, method: string, path: string, body?: unknown): Promise<unknown>;
  decodeDockerStdoutStream(buffer: Buffer, strict?: boolean): Buffer;
  decodeDockerLogStream(buffer: Buffer): string;
};
let host: Host | undefined;

/** Called by the Agent integration. Consumers may supply a test host. */
export function configureDockerHost(next: Host): void {
  host = next;
  DockerApiError = next.DockerApiError;
}
function active(): Host {
  if (!host) throw new Error("Runtime Docker host is unavailable");
  return host;
}
export async function dockerRequest(docker: DockerTransport, method: string, path: string, body?: unknown): Promise<unknown> {
  return active().dockerRequest(docker, method, path, body);
}
export function decodeDockerStdoutStream(buffer: Buffer, strict = false): Buffer {
  return active().decodeDockerStdoutStream(buffer, strict);
}
export function decodeDockerLogStream(buffer: Buffer): string {
  return active().decodeDockerLogStream(buffer);
}
