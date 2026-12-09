---
type: contract
title: Connector Interface
related:
  - context/connector
  - architecture/connection-lifecycle
  - contracts/terminal-control
---

# Connector Interface

Connector composition separates persisted connection data, connector protocol behavior, and the operating system running Shelf. Consumers receive a `ConnectorRuntime`; they never select a client executable or infer the target OS from the connection method.

Authoritative definitions live in `src/main/connector/config.ts`, `runtime.ts`, `launch-plan.ts`, `types.ts`, and `index.ts`. Connection-type shapes live in `src/shared/types.ts`.

## Factory

`createConnector(connection: Connection): ConnectorRuntime` — `src/main/connector/index.ts`. The runtime owner keys and reuses a live generation by immutable `ConnectorConfig`. AppOS registry membership is the structural support list; the selected adapter creates protocol behavior and materializes terminal launch plans for the OS running Shelf. Establishing an external link remains deferred to `connect()`.

Companion exports (same file):

| Export | Signature | Purpose |
|--------|-----------|---------|
| `getAvailableTypes` | `(): ConnectionType[]` | Connection types selectable on the current OS (`wsl` is Windows-only). |
| `listDockerContainers` | `(): Promise<string[]>` | Enumerate running Docker containers for the picker. |
| `listWSLDistros` | `(): Promise<string[]>` | Enumerate WSL distros. Returns an empty array off Windows or after a successful empty Windows query. Rejects on Windows process failure. |
| `invalidateConnectorRuntime` | `(connection): void` | Invalidates the matching runtime generation so later terminal facts cannot reuse stale completion. |
| `cleanupConnectors` | `(): void` | App-quit hook; invalidates all runtime generations and terminates SSH ControlMaster sockets. |

Folder Picker is the sole consumer of WSL discovery through preload and IPC. It offers WSL on Windows through the AppOS registry. Microsoft's [quiet list implementation](https://github.com/microsoft/WSL/blob/master/src/windows/common/WslClient.cpp#L3421-L3469) skips the empty-list error used by the non-quiet list and returns zero after enumeration. Shelf treats successful empty output as an empty list and reports process failures with a short message. It does not infer that an ambiguous nonzero status means an empty list or match localized output. Older Windows inbox behavior has not been verified.

## Methods

Each runtime delegates ordinary target operations to a connector protocol implementation. `cwd` arguments are absolute paths in the target environment.

| Method | Signature | Purpose |
|--------|-----------|---------|
| `createCompatibilityLaunchPlan` | `(cwd, env?, requiredEnv?): TerminalLaunchPlan` | Materialize the connector's behavior-preserving terminal startup without target-shell classification. |
| `createInterpreterLaunchPlan` | `(cwd, interpreter, interpreterArgs, env?, requiredEnv?, preserveEnv?): TerminalLaunchPlan` | Materialize an explicit resolved target interpreter through the same AppOS/connector composition. |
| `spawnTerminalPlan` | `(plan): Shell` | Spawn an already materialized immutable plan; returns the connector-neutral `Shell` surface. |
| `createShell` | `(cwd, env?, requiredEnv?): Shell` | Compatibility wrapper for consumers that do not use runner selection. |
| `isConnected` | `(): Promise<boolean>` | Probe whether the link is currently reachable. |
| `connect` | `(password?: string): Promise<void>` | Establish/authenticate the link (e.g. SSH ControlMaster); `password` is used for SSH first-connect. |
| `exec` | `(cwd: string, cmd: string): Promise<ExecResult>` | Run a non-interactive command in the target env (e.g. git ops); returns `{ stdout, stderr }`. Not exposed as a generic IPC channel. |
| `listDir` | `(dirPath: string): Promise<FolderListResult>` | List directory entries for the folder picker. |
| `resolveHomePath` | `(): Promise<string>` | Authoritative home for deployment. Remote query failure, empty output, or non-absolute output rejects; no picker fallback. Resolve before any deploy write. |
| `copyFile` | `(localPath: string, targetPath: string): Promise<void>` | Copy a local file path to an absolute target path; caller creates the parent. Remote native transfer timeout is 180 seconds. No main-process payload Buffer. |
| `spawnProcess` | `(request: ProcessRequest): ChildProcessWithoutNullStreams` | Non-PTY target process with distinct stdin/stdout/stderr and native error/exit events; caller owns lifetime. |
| `homePath` | `(): Promise<string>` | Resolve the target user's home directory. |
| `uploadFile` | `(cwd: string, filename: string, buffer: Buffer): Promise<string>` | Write `buffer` into `<cwd>/.tmp/shelf/<prefix>-<filename>` (layout from the `upload` placement in `@shared/shelf-paths`); returns the target-side path. Implemented ON TOP of `putFile` + a separate non-clobber `.tmp/.gitignore` guard — not its own write command (`architecture/transport`). |
| `putFile` | `(remotePath: string, buffer: Buffer): Promise<void>` | Write `buffer` to an ABSOLUTE target path (mkdir parents). The connector's Buffer-write primitive: used by the type-declared transport (`transportPut`/`transportPutDir`) for control-plane files (MCP config, skills tree) AND by `uploadFile`. Not exposed over IPC. |
| `cleanupSession` | `(cwd: string, cutoffMs: number): Promise<number>` | Remove staged uploads older than `cutoffMs`; returns count removed. |
| `clearUploads` | `(cwd: string): Promise<number>` | Remove all staged uploads under `cwd`; returns count removed. |
| `getUploadsSize` | `(cwd: string): Promise<{ totalBytes: number; fileCount: number }>` | Size/count of `<cwd>/.tmp/shelf/` for Project Edit display; returns zeros on any failure (no error distinction). |

`Shell` exposes `onData(cb): Disposable`, `onExit(cb): Disposable`, `write(data)`, `resize(cols, rows)`, and `kill()`. `Disposable` is `{ dispose(): void }`. Terminal launch-plan and control-frame formats are specified in `contracts/terminal-control`.

## Pipe process and deployment operations

`ProcessRequest` is defined in `src/main/connector/types.ts`: `executable`, readonly `args`,
optional target `cwd`, project `env`, Shelf-owned `requiredEnv`, and remote POSIX `initScript`.
Local processes execute the requested executable directly with the resolved host environment;
remote processes apply init script, optional cwd, project/required env, then exec with quoted argv.
Project PATH merges with target PATH; required env is applied last. No terminal allocation or
terminal control protocol is involved. Local requests do not use `initScript`.

The returned process is a Node process handle, including spawn errors, exit status/signal,
stream EOF/backpressure and kill/stdin-close operations. It is not a raw SSH session. Agent
protocol consumers continue to own framing, readiness, diagnostics and shutdown.

SSH terminal, command, transfer and pipe-process operations share connector connection options:
Unix uses one ControlPath per target tuple and OpenSSH effective connection. Both app OS implementations use Shelf known_hosts and accept-new. Windows SSH uses independent connections. An explicit port uses `-P` for SCP and `-p` for SSH. An explicit identity uses `-i` and `IdentitiesOnly=yes`. OpenSSH resolves omitted fields from its configuration.
These operations do not call `connect(password)` or introduce password handling/retry; failures
reject (or emit the native process error/exit), and the caller with Project/tab context reports them.
A password-only Unix target requires its existing project-connect authentication before deploy.
On Windows, `connect()` checks noninteractive readiness and reports a dedicated failure for authentication denial. Later directory listing, launcher deployment, and Agent operations each open an independent SSH connection.

## Bounded preview consumer

`connector/preview-read.ts` composes `spawnProcess` without extending the Connector interface. It checks `isConnected` and the live generation, then reads a regular worker file via POSIX `sh`/`head` using positional argv. Content is bounded at the caller's limit (1 MiB for text and document resources, 16 MiB for direct image previews) plus one overflow byte. Stdout framing and stderr are bounded, and probe+read share a 15-second deadline. Read failure never invokes connect or host file reads. Shell startup output outside the random frame is rejected. Document guests also require worker-side `realpath` verification. The caller validates UTF-8 or the image format for the selected viewer. Missing worker capabilities produce an explicit read error.

### Primitive selection and lifecycle limits

| Connector | Existing execution / transfer primitives | Preview use |
|---|---|---|
| Local Unix/Windows | Direct process spawn, text exec, host file access, local-to-target copy/put | Bounded host file read; no remote interpretation |
| SSH Unix | Text exec, non-PTY SSH process streams, SCP local-to-target copy, streamed put; connectivity uses the existing ControlMaster | Existing authenticated source runtime supplies raw bytes; read does not call connect |
| SSH Windows client | Text exec, non-PTY SSH streams, SCP/put; connectivity is a short SSH probe without ControlMaster | Same byte-reader composition; target must support POSIX sh/head, independently of the app OS |
| Docker | Text exec, non-PTY docker exec streams, docker cp local-to-target copy, streamed put | Read inside the source container after its connectivity check |
| WSL | Text exec, wsl.exe process streams, local-to-target cp/put | Read inside the selected distribution with POSIX worker paths |

The interface has no generic download/read method. `exec` returns already decoded strings with execFile buffering, so it cannot supply the preview's original-byte UTF-8 validation and explicit stream bounds. Copy/put methods move data toward the worker and are not read alternatives.

The deadline bounds caller wait and buffered data; it is not a worker cancellation protocol. Preview currently has no in-flight Cancel UI/API. On timeout/output/transport failure the reader kills the local client handle and destroys its streams. The interface does not guarantee that a remote worker process terminates synchronously with its SSH/docker/wsl client. Guaranteeing remote cancellation would require worker process identity/termination acknowledgements or a worker-side watchdog; neither is claimed by this reader. Generation changes are checked before the probe, after it, and before accepting the completed read. Disconnection during the read fails through transport close/error or the deadline. A regular-file check precedes the read, but concurrent file replacement or a stalled filesystem may still delay the worker operation; the caller must not accept late content or fall back to host reads.

## Connection types

Defined as the discriminated union `Connection` in `src/shared/types.ts`; `createConnector` dispatches on `type`.

| `type` | Config fields | Implementation |
|--------|---------------|----------------|
| `local` | _(none)_ — `LocalConnection` | `local/unix.ts` / `local/win32.ts` (by platform) |
| `ssh` | `host`, optional `port`, `user`, `identityFile` and idle-shutdown minutes — `SSHConnection` | `ssh/unix.ts` / `ssh/win32.ts` (by platform) |
| `wsl` | `distro` — `WSLConnection` (Windows only) | `wsl.ts` |
| `docker` | `container` — `DockerConnection` | `docker.ts` |

See `src/shared/types.ts` for the full `SSHConnection` shape, including the SSH-only idle-shutdown boundary field (only SSH is not fate-shared with the client).
