---
type: contract
title: External URL Intent
related:
  - architecture/terminal-io
  - contracts/ipc-channels
  - contracts/terminal-control
  - context/external-url-intent
---

# External URL Intent

## Link Open entry

`src/shared/link-open-intent.ts` defines `LinkOpenInput`, `LinkOpenResult`, DOM source attributes and the `link-open:submit` channel. `shelfApi.linkOpen` routes direct user clicks through main validation. The original `url` is preserved; `destination` defaults to `shelf`, with `external` explicit. Source is `project-tab`, `project-note` (projectId/noteId), `skills-preview` (skillName/filePath), or `app-window`; capture reads the owning DOM surface and original href rather than resolved `anchor.href`.

- Project HTTP(S) returns a validated Web-tab action; renderer checks tab availability and activates the owning project. Missing projects or full tabs show an error. Agent `browser_open` still uses its separate per-call approval.
- Project file references resolve against canonical project cwd. Absolute paths, file URLs and `#L12` / `:12:3` suffixes are supported. Preview accepts only regular UTF-8 files up to 1 MiB; content is rendered as text, with a selected line. Local files use host file reads; remote files use only their owning ConnectorRuntime, POSIX path resolution and a bounded worker process (`sh`/`head` required). Remote file URLs allow empty/localhost authority, never a different host. Readers check connectivity and runtime generation without calling connect, cap stdout/stderr and enforce a 15-second total probe/read deadline. Random framing rejects shell startup noise. Missing files, permissions, disconnected/stale workers, missing commands, timeout, binary content, invalid encodings and unknown schemes report errors without host-local or external-app fallback.
- Default mailto displays `Shelf cannot preview email links`, the complete original value, Copy and Close. There is no external-open action.
- Explicit external requests delegate to the existing validated FIFO gate. The named external compatibility adapter pins this destination for device login, terminal BROWSER and navigation defenses. AuthPane marks both the device login fallback link and the API key setup link explicitly external, with source attribution to the owning View.
- Skills Preview HTTP(S) links use a separate `destinationProjectId`, captured from active project at click time. Skills source remains the actual skill name and preview file, including auxiliary Markdown files. Main validates the captured destination and renderer opens that project even if active project changes while awaiting the response. Without an active project, show a missing-destination error with the original URL and Copy; do not choose or create a project. `destinationProjectId` is accepted only for the Skills Preview source and does not authorize reading project files from their links.
- Other app-window HTTP/file requests require destination/source ownership and currently report an error.

## Open a document in a Web tab

Direct clicks on `.png`, `.jpg` and `.jpeg` links open an isolated document tab when the file signature matches and Electron can decode it. The bounded image read accepts up to 16 MiB from a regular file. The guest serves only the selected image snapshot and its static viewer, with scripts disabled. The filename labels the tab. The image fits within the viewport initially, and activating the image toggles original size and fit. Closing an active image tab returns to the source conversation when it is still open. Undecodable local images retain the ordinary file preview path. Invalid remote images surface a format or decode error.

Project previews of `.html`, `.htm`, `.md` and `.markdown` include `canOpenDocument`. **Open in Web tab** sends the original `LinkOpenInput` to `link-open:open-document`, which revalidates the source project and bounded UTF-8 read. It returns a document action with the source project ID, initial URL, one-use in-memory session partition, filename label and `documentSource` (`local` or `remote`). The renderer uses that project ID after dispatch and preserves the text preview when opening fails.

The regular Web address bar also submits file URLs, explicit paths and bare paths ending in a supported document extension to `link-open:open-document` with the owning `project-tab` source. The request sets `pathFormat: 'literal'` so raw paths preserve percent signs while file URLs and existing clicked links retain URL decoding. In a remote project, a document path enables a source toggle that defaults to the project connector and sends the selected `documentSource`. Both an omitted source and `remote` use the worker's POSIX paths and resolve relative paths from project cwd. Worker paths reject `~/`. An explicit `local` source in a remote project accepts an absolute host path, a host-home path starting with `~/`, or a `file://` URL. Relative host paths return an error because there is no local project cwd. In local projects, relative paths use project cwd and `~/` expands from the host home directory.

In every project, a blank address or web URL displays a read-only Local badge for the host network and browser sign-in. A document path in a local project displays a read-only Local badge indicating that the document will open from the host. Document tabs display a read-only Local, SSH, Docker or WSL badge based on the returned source and the project's connection type. Success replaces an untouched blank tab or inserts a preview after the loaded Web tab. Failure shows the returned error in the address bar's tab without navigating its guest. The shared `persist:web` session continues to block `file://`.

The guest loads HTML with relative CSS, scripts and images. Markdown renders as HTML with embedded HTML and scripts disabled. Relative document links navigate in the same tab, with Back, Forward and Reload available. The reader serves supported document, stylesheet, script, image and font extensions up to 1 MiB per file within the initial file's directory. Hidden paths, symlink aliases, unsupported formats and missing resources fail closed. For SSH, Docker and WSL, the source connector checks the regular file and verifies the exact normalized POSIX path with worker-side `realpath` before reading. This also rejects aliases in the initial directory path. A session queues reads beyond four concurrent operations. Each active probe and read shares the existing 15-second deadline. Failed remote resource requests return an error response with the cause. External navigation, forms, popups, downloads and device permissions are blocked. The guest has no Shelf preload, Node integration or shared login session. The URL, partition and document source are runtime-only.

Markdown starts at a centered 52rem, capped by the available viewport width. Dragging either outer handle resizes the document symmetrically and reflows the content. Double-clicking either handle restores the initial width. The current width survives tab switches and resets when another document loads or the file is reopened.

The app-wide contract for validated external-app requests and cooperative terminal launcher frames. Authoritative types and limits live in `src/shared/external-url-intent.ts`; the terminal frame source is `src/shared/external-url-osc.ts`.

## Intent input and request

```ts
type ExternalUrlIntentSource =
  | { kind: 'skills-preview'; skillName: string; filePath: string }
  | { kind: 'project-tab'; projectId: string; tabId: string }
  | { kind: 'project-note'; projectId: string; noteId: string }
  | { kind: 'app-window' };

interface ExternalUrlIntentInput {
  url: string;
  reason: string;
  source: ExternalUrlIntentSource;
}

interface ExternalUrlIntentRequest extends ExternalUrlIntentInput {
  requestId: string;
  destination:
    | { kind: 'web-origin'; origin: string }
    | { kind: 'mail-address'; address: string };
}

type ExternalUrlIntentDecision = 'copy' | 'open' | 'cancel';
```

| Constraint | Contract |
|---|---|
| Schemes | `http:`, `https:`, `mailto:` only |
| URL | non-empty, trimmed, at most 8192 UTF-16 code units; HTTP(S) embedded credentials rejected |
| Reason | non-empty, trimmed, at most 512 code units |
| Source IDs | non-empty, trimmed, at most 256 code units each |
| Decision | resolves exactly once; Copy is initial keyboard selection; Escape is Cancel |
| Diagnostics | validation code or parsed destination only; never persist/log the exact URL |

## Renderer/main round-trip

```text
renderer producer --external-url-intent:submit(input)--> main gate
main gate --external-url-intent:request(request)--------> renderer popup
renderer --external-url-intent:resolve({requestId, decision})--> main gate
main gate --external-url-intent:close({requestId})------> renderer popup
```

`submit` is available to renderer producers; main-owned producers call the same gate directly. Main queues one active request at a time, fails closed when the renderer is unavailable or the request times out, and alone performs clipboard/default-app effects.

Showing the prompt or advancing the queue leaves renderer focus in place. The prompt handles Enter at window capture, and keyboard confirmation requires a fresh Enter press. Holding Enter across the FIFO handoff or an action error sends no new decision. While a decision is resolving, additional actions for that request send no resolve IPC. An action error leaves the request and its selection available for retry.

## Cooperative terminal frame

```text
ESC ] 6973 ; external-url ; 1 ; <base64url(UTF-8 exact URL)> BEL
```

The string prefix is `\x1b]6973;external-url;1;`. `ST` (`ESC \\`) is accepted as an alternate terminator. Payload is unpadded canonical base64url and bounded from the 8192-character URL limit. One shared Shelf OSC router receives fragmented or multiple frames and dispatches by route; the external-url handler consumes only a supported valid frame. Unrelated output, unknown routes/versions, and frames no phase-aware handler owns remain visible. See `contracts/terminal-control` for the shared envelope and terminal-init route.

| Parser anomaly | Meaning |
|---|---|
| `invalid-payload` | non-canonical base64url, invalid UTF-8, empty payload, or decoded URL beyond the limit |
| `frame-too-long` | frame exceeded the bounded maximum before or at termination |
| `unterminated-frame` | PTY stream ended with a partial Shelf frame |

The parser returns extracted URL strings to main for normal intent validation. An anomaly value never includes payload bytes.
