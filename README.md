# Knotplane Runtime

This package contains the Docker adapters used by Knotplane services, dynamic
Workers and Sessions, and the isolated media worker. It is a private extension
repository. Core selects this bundled release and injects a Docker transport
and per-operation limits into it. Only Core opens the host Docker socket.

The runtime supports Web, Bot, and Job containers. It requires a Linux host
with a Docker Engine socket. It does not accept an arbitrary Docker socket,
host credentials, or unapproved bindings from application code. The control
plane retains source validation, route publication, credential selection,
authorization, approval, and audit responsibilities.

`src/runtime.ts`, `src/media.ts`, and `src/docker.ts` are independently
testable adapters. `src/lifecycle.ts` builds constrained service containers,
starts and stops them, and waits for readiness through Core-injected Docker
operations. Core retains source validation, delivery, route publication, and
reconciliation state. The public manifest deliberately does not claim OCI
registry distribution, signature verification, or rollback orchestration yet.
