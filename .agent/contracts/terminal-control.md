---
type: contract
title: Terminal Control Protocol
related:
  - architecture/terminal-io
  - contracts/connector-interface
  - contracts/ipc-channels
  - context/terminal-pty
---

# Terminal Control Protocol

This contract covers the immutable terminal launch boundary, target-facts response, PTY initialization frames, and renderer presentation phases. Authoritative definitions live in `src/main/connector/launch-plan.ts`, `src/main/connector/target-facts.ts`, `src/shared/shelf-osc.ts`, `src/shared/terminal-init-osc.ts`, and `src/shared/types.ts`.

## Terminal launch plan

Connector composition materializes one immutable plan; the runner selects either a compatibility request or an explicit interpreter request.

```ts
interface TerminalLaunchPlan {
  kind: 'compatibility' | 'interpreter';
  executable: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  logContext: string;
}
```

`compatibility` preserves connector terminal behavior when target facts for the default shell are unavailable. `interpreter` freezes the resolved target shell and runner environment. Local Windows resolves bare names through the application PATH and passes the executable path directly to the PTY. POSIX remote connectors quote the executable and each argument when assembling the target command.

For each new tab, Main first reads the canonical project's optional `terminalShell`, a bare executable name or an absolute target path. Without an override, Local Windows reads `localWindowsTerminalShell`. Its `auto` default checks `pwsh.exe`, `powershell.exe`, then `cmd.exe` on PATH and selects the first present executable. The remaining targets use the target default. An explicit choice bypasses default probing and stays selected when its executable is unavailable. POSIX remote executable checks distinguish a nonce-bound negative result from a failed transport.

Project Edit owns the project override. Settings → General owns the Local Windows preference. Saving either value leaves open Terminal tabs running with their original interpreter.

## Target-facts exec frame

For target-default selection outside Local Windows, the resolver runs ordered POSIX and PowerShell candidates through the connector's bounded non-interactive command path. A successful candidate emits exactly one line:

```text
__SHELF_TARGET_FACTS_V1__:<nonce>:<base64url-json>
```

Decoded Unix payload:

```json
{"targetOS":"unix","defaultShell":"/bin/zsh"}
```

Decoded Windows payload:

```json
{"targetOS":"windows","defaultShell":"powershell.exe"}
```

The resolver requires one matching nonce-bound frame, bounded stdout and payload sizes, and the exact schema. Noise around the line is allowed. Missing, duplicate, malformed, oversized, stale-generation, or non-positive candidates produce one cached probe failure for the runtime generation; they do not infer the other operating system.

## Shelf OSC envelope

Shelf-owned PTY control messages share one bounded streaming router:

```text
ESC ] 6973 ; <route> ; <version> ; <payload> BEL
```

`ST` (`ESC \\`) is also accepted as the terminator. Unknown routes and versions remain ordinary visible PTY bytes. A handler consumes bytes only while it owns the corresponding lifecycle transition.

## `terminal-init` route

Version 1 uses a base64url-encoded JSON payload:

```json
{"nonce":"<session nonce>","phase":"runner","result":"ready"}
```

Allowed phase/result pairs:

| `phase` | Allowed `result` | Meaning |
|---|---|---|
| `runner` | `ready`, `isolation-unconfirmed` | Explicit runner reached its first controlled boundary; the latter keeps the shell usable without claiming project-history isolation. |
| `init-script` | `success`, `failure`, `cancelled` | The supported runner completed Shelf's internal project initScript. |

Main accepts only the current session nonce and expected phase. Malformed, oversized, nonce-mismatched, or unexpected-phase frames never advance the lifecycle. After the terminal is ready, matching-looking bytes return to the visible output path.

Zsh and Bash hooks first emit the runner result, then consume one nonce-bound main-to-shell directive:

```text
: __SHELF_INIT_DIRECTIVE__ <nonce> normal
```

The normal directive authorizes internal `initScript` execution without storing the directive or script as an interactive history entry. On the 10-second runner fallback, main writes the fallback directive and configured automatic commands atomically; a delayed hook consumes the directive and skips duplicate internal execution.

Windows PowerShell and pwsh execute the same encoded bootstrap in the selected interpreter. The bootstrap sends readiness and the init script result directly. A readiness timeout produces a startup failure. Only a successful init script authorizes `tabCmd`. Failure or cancellation leaves the live shell interactive and shows the result in the terminal.

## Renderer presentation phase

Main publishes `PtyInitPhasePayload` over `pty:init-phase`:

```ts
interface PtyInitPhasePayload {
  tabId: string;
  phase: 'initializing' | 'init-script' | 'ready' | 'failed';
}
```

`initializing` is globally covered. `init-script` is visible but main accepts only Ctrl+C. `ready` allows normal input. The renderer stores and displays these phases; it does not interpret runner, connector, history, nonce, or OSC state.

Main sends launch, missing executable and initialization diagnostics through the terminal output stream. The message identifies the selected shell and gives a repair hint. A shell that cannot become interactive receives the failed presentation phase. Presentation replay preserves the diagnostic. A normal exit goes through `pty:exit`. Startup diagnostics omit raw exceptions, hidden bootstrap output and environment data.

## Shell integration and replay

Shells emit public OSC 133 markers. `A` and `B` bracket the primary prompt, `C` precedes command output, and `D;<status>` closes a completed command. `D` without a status can mark a prompt reset. Shelf uses the documented `aid` parameter on each marker to associate it with the launched shell. OSC 7 carries a `file://<host>/<encoded-path>` report between `A` and `B`. BEL and ST delimit the frames. The stream observer preserves these bytes for the terminal renderer and ignores alternate-screen content and OSC embedded in another terminal control string. Shelf's OSC 6973 remains the initialization gate. [OSC 133 Shell Integration](https://iterm2.com/documentation-escape-codes.html#shell-integrationfinalterm) · [OSC 7 Working Directory](https://ghostty.org/docs/vt/osc/7)

Main observes only interactive live data for each shell attempt. It creates timing only for a complete accepted `A → B → C → D;<status>` sequence and uses the Main process monotonic clock for both timestamps. Early output, init scripts and replay cannot advance this state. PowerShell emits completion status and cwd with timing unavailable. It uses a changed native exit code for a failed command and uses a generic failure code if the previous native code may be stale. Bash before 4.4 omits the command-start marker. Native runners do not publish integration state.

Main resolves an exact hostname through the launching connector independently of PTY output. An OSC 7 candidate must match that hostname and fall inside the launch-owned prompt markers. Markers with a missing or different `aid` cannot start or complete a Main-tracked command or prompt. The parser bounds URI length, decodes the path once, and rejects malformed encoding, nonabsolute paths, control characters, query/fragment, other authorities and UNC forms. Main associates each command ID with its prompt's cwd. Terminal file previews accept a relative filename and optional command ID. Main checks the registered tab, canonical project, current presentation owner and original connector lease, then resolves the path against the command cwd or launch root.

`pty:data` identifies `live` and `replay` sources. Validated `B`, `C` and `D` boundaries carry a command ID and the UTF-16 offset just after their OSC frame. `B` carries cwd and `D` may carry exit code and elapsed time. Replay retains the existing 128 KiB display suffix and rebases surviving boundary offsets without elapsed times. `pty:shell-state` carries the separately tracked live state and is tagged `snapshot` at initialization and on attach. Only a complete live pair can supply elapsed time for completion notifications.

## Gutter actions

The gutter menu copies visible cells between `B` and `C` for the command and between `C` and `D` for output. Missing endpoints disable the corresponding copy action. Restore to Input requires a complete historical block whose single-line command matches input observed on the live prompt. It also requires a fresh live prompt at its original cursor position, an interactive normal buffer and no pending renderer writes. Editing keys, replayed history and input sequences of unknown origin fail the recall check.

Main checks the registered tab and presentation owner on `pty:recall-command`. The prompt ID must still be the live empty prompt in a ready session. Input invalidates that ID. Main rejects line breaks and control characters and writes only the command text, leaving execution to the next user Enter.

## Selection actions

Right-click opens the Terminal selection menu only when xterm reports nonempty selection text. While TUI mouse tracking is active, the gesture requires Shift. Copy writes the selected text to the clipboard. Add selection to Agent draft is available when the source project has an editable Agent tab. The menu supports arrow navigation and Enter. Escape returns focus to Terminal.

The optional **Add terminal selection to Agent draft** shortcut starts unbound. The capture-phase handler opens the same preview only from the focused Terminal with a nonempty selection and an eligible Agent target. Composition, repeat and renderer overlays block the shortcut.

The preview uses xterm's visible selection and the originating tab's trusted live cwd, falling back to the project cwd when no live value is available. Selection works in sessions without OSC 133 command boundaries. The shared [Agent draft contract](agent-routing.md) covers size, target selection and confirmation.
