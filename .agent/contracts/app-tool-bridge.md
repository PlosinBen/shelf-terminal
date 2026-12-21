---
type: contract
title: App-Tool Bridge
related:
  - contracts/agent-routing
  - context/skills
  - context/worktree
---

# App-Tool Bridge

Worktree delegation uses this same request/result bridge. Source View identity is supplied
separately as `AppToolContext.agentViewId` (logical sessionId) and `agentTabId` (runtime
binding), never from model args. Direct and dispatcher paths thread this main-owned
context and reject delegation requests from inactive channels. Endpoint authorization
retains its transport nonce/sid. See [delegation contract](agent-delegation.md).

The bridge lets a local or remote agent call operations owned by main, including app skills, board messages, Autopilot, delegation, Shelf MCP authorization, Web access and worktrees. A provider sends an `app_tool` request through `callMain(op,args)`. Main checks the operation’s caller and grant requirements, invokes its handler and returns `app_tool_result` with the same request ID.

## Read-only consultation

Main binds the caller's project, View, tab and provider to its transport and checks the current View for the four owner operations. The consultant transport binds its consultation ID, owner Project and provider. Main verifies the live binding for endpoint authorization, Notes reads, and submission. Notes requests inherit the binding’s Project and resolve its canonical root. Submission targets the same consultation.

| Operation | Contract |
|---|---|
| `consultation.list` | Returns eligible providers and profiles, the caller provider and visible consultations. Provider summaries include model and effort from a sole eligible profile when available. A disabled role yields empty provider and profile lists. |
| `consultation.consult` | Returns immediately with a new consultation ID in `starting` state. Startup accepts a provider or named profile. Follow-up by ID requires the same project and owner View, a drained previous turn if present, and current project authorization. Follow-up returns `busy` while delivery is pending. A sleeping consultation resumes its original provider conversation before sending the prompt. Missing or unrestorable provider context produces a `failed` snapshot. Follow-up rejects a supplied profile. |
| `consultation.get` | Read a snapshot by ID or the latest active consultation or submitted result. A submitted conclusion remains readable after dismissal until the owner closes. |
| `consultation.stop` | Confirm interruption of a running turn and retain the session for follow-up. |
| `consultation.submit` | Accept the bound consultant's conclusion once per turn and schedule delivery when the owner is idle. Queue receipt emits one `Consult (<provider>)` Markdown fold to the owner timeline using the submitted input's message ID. The subtitle shows the model when available, elapsed time and first non-empty line. Legacy `Consult` folds retain their read-only Markdown rendering. |

Claude applies the consultant Shelf allowlist in its SDK options, permission callback, and PreToolUse hook. Copilot and Antigravity apply that allowlist in their ACP permission callback, including calls reported as `other` or with no kind. Classified native read and search calls retain access. MCP calls outside the allowlist and execute calls are denied, including a Notes tool name advertised as execute. Codex applies per-tool approval to the three consultant Shelf tools while keeping the thread’s read-only profile, `never` approval policy, and disabled external MCP servers.

The [shared consultation contract](../../src/shared/agent-consultation.ts) defines tool names and snapshots. See [consultation IPC](ipc-channels.md#consultation-shelfapiconsultation) for user-side inspection and dismissal.

## Wire messages

Two single-line JSON frames, correlated by `requestId` (modelled on the permission/picker round-trip). Authoritative shapes: `WireToHost`'s `app_tool` variant in `src/agent-server/providers/types.ts`; `IncomingMessage`'s `app_tool_result` in `src/agent-server/exec.ts`; the matching emit/reply in `src/main/agent/remote.ts` (remote) and the local path's stdin/stdout.

**Request (agent-server → main):**

```jsonc
{ "type": "app_tool", "requestId": "at-1", "op": "app_skill.get", "args": { "name": "deploy-helper" } }
```

- `requestId` — normally `at-<seq>`, minted per call by `callMain` in `src/agent-server/app-tool-client.ts`. Internal endpoint bootstrap uses `at-auth-<endpointId>` so replies from an old exec cannot collide after reconnect. The pending promise is keyed on it; an optional timeout removes its waiter and returns `ok:false`.
- `op` — a registry key (`resource.verb`); see below.
- `args` — `Record<string, unknown>`; op-specific (may be `{}`).

**Result (main → agent-server):**

```jsonc
{ "type": "app_tool_result", "requestId": "at-1", "ok": true, "data": { "name": "deploy-helper", "content": "---\nname: ...\n---\n..." } }
```

- Shape = `AppToolResult` (`{ ok; data?; error? }`), defined identically in `src/main/agent/app-tool.ts` and `src/agent-server/app-tool-client.ts`.
- `ok: true` → `data` carries the op's JSON-serializable return. `ok: false` → `error` is a human-readable string surfaced to the model (e.g. `skill not found: x`).
- `resolveAppToolResult(requestId, result)` resolves the awaiting bridge tool. A missing channel or main-side failure always comes back as `{ ok: false, error }` — the bridge **never rejects/throws**.

The bridge tool formats the result for the model via `runBridgeTool` (`src/agent-server/app-tool-tools.ts`): on `ok`, the `data` (stringified if not already a string); on failure, a supplied structured `data` receipt is JSON-serialized; otherwise `Error: <error>` is returned. Both failure forms are flagged `isError`.

`SHELF_BRIDGE_TOOLS` in that module is the provider-neutral tool contract: each
`BridgeToolSpec` defines `name`, `description`, `inputSchema` (Zod raw shape), and
`operation`. `bridgeToolArgs` selects only the declared schema keys, preserving
omitted optional values as `undefined`; current tools use the same field names in
tool input and main-op arguments. Adapters validate input using that schema and
own SDK/protocol registration and result envelopes. Claude uses SDK `tool()`;
`src/agent-server/shelf-mcp.ts` registers the same contracts with HTTP MCP for Copilot
and Codex. No-argument HTTP tools omit `inputSchema`; Claude receives an empty
shape. Both return text content and include `isError: true` only on failure.

## Internal HTTP MCP authorization bootstrap

`shelf_mcp.authorize` uses the same RPC but is **not** a model-facing tool. Request:

```json
{ "op": "shelf_mcp.authorize", "args": { "endpointId": "<exec-generated UUID v4>" } }
```

Main requires an existing Project and an Agent session from `AppToolContext`,
supplied by the transport, not `args`. Dispatcher sessions use their `sid`; direct
process connections use a main-generated runtime UUID. Any extra argument,
including a caller-supplied Project or Agent identity, is rejected. Authoritative
grant/endpoint types and signing payload: `src/shared/shelf-mcp.ts`.

```json
{ "ok": true, "data": { "projectId": "<trusted Project>", "agentSessionId": "<trusted session>", "endpointId": "<requested UUID>", "publicKey": "<SPKI PEM>", "token": "<base64url signature>" } }
```

The opaque token is an Ed25519 signature over UTF-8
`JSON.stringify(["shelf.mcp.endpoint.v1", projectId, agentSessionId, endpointId])`.
It is not JWT. Main retains the per-Project private key in memory; exec verifies
the grant before binding and reconstructs this known payload when checking
`Authorization: Bearer <token>`. HTTP supplies no public key, scope, or algorithm.
Bootstrap waits at most 10 seconds and never falls back to an unauthenticated host.
Grant responses remain on the RPC lane, not renderer events or Shelf log payloads.

The shared endpoint carries `{ url, headers }`. Copilot serializes headers via the
ACP mapper. Codex puts the token in its app-server spawn environment and only the
variable name in `bearer_token_env_var`; config must not contain the token itself.
Claude retains its SDK in-process MCP and does not need this HTTP bootstrap.

The host accepts only POST at exact `/mcp`, its actual Host authority, absent or
same-origin Origin, and a valid signature. Origin/Host are defense-in-depth, not
authentication. Existing body/input limits still apply. Token lifetime is the
endpoint incarnation, not a wall-clock TTL; shutdown disables new dispatch before
reaping, and a recreated endpoint has a new nonce. See `context/mcp` mcp#13 for
trust/lifecycle limits.

Exec wraps lazy host startup in a single-attempt lifecycle. Failed authorization
never reaches listen; startup failure returns no endpoint to HTTP provider
adapters and emits public startup status on the session lane (see
`contracts/agent-wire-protocol`). The Agent can continue without Shelf tools.
This does not weaken guards or select a user MCP named `shelf` as a replacement.
Each invalid HTTP request is rejected without changing startup availability.

## Registry (op → args → return → safe?)

Authoritative definition: the `REGISTRY` constant and `handleAppTool` in `src/main/agent/app-tool.ts`. Each entry flags `safe` (read = no confirmation). `handleAppTool` returns `{ ok:false, error: 'unknown app_tool op: <op>' }` for any unregistered `op`. `isSafeAppToolOp(op)` / `isKnownAppToolOp(op)` expose the flags. The model-facing tool names and descriptions live in `src/agent-server/app-tool-tools.ts`. Claude registers tools through its SDK. Antigravity and Copilot receive the in-process HTTP MCP bridge via ACP session config. Codex receives it via app-server thread config. Main applies each tool's app-level checks independently of provider-native approval.

| op | args | return (`data`) | safe? | tool name |
|----|------|-----------------|-------|-----------|
| `app_skill.list` | — | `{ skills: SkillMeta[] }` (each `{ name, description? }`, includes `locked`) | **yes** (read) | `list_app_skills` |
| `app_skill.get` | `{ name: string }` or `{ names: string[] }` | `{ name, content, files }` for a single read, `{ results }` for a batch | **yes** (read) | `get_app_skill` |
| `app_skill.read_file` | `{ name, path }` or `{ name, paths: string[] }` | `{ name, path, content }` for a single read, `{ results }` for a batch | **yes** (read) | `read_app_skill_file` |
| `app_skill.create` | `{ content: string }` (full SKILL.md) | `{ name, warnings?: string[] }` (final folder name) | no (write — confirm) | `create_app_skill` |
| `app_skill.update` | `{ name: string, content: string }` | `{ name, warnings?: string[] }` (final folder name) | no (write — confirm) | `update_app_skill` |
| `app_skill.write_file` | `{ name, path, content }` | `{ name, path }` | no (write — confirm) | `write_app_skill_file` |
| `app_skill.delete_file` | `{ name, path }` | `{ name, path }` | no (write — confirm) | `delete_app_skill_file` |
| `web.download` | `{ url }` | `{ path, filename, size, mimeType }` | no — download grant in Main | `browser_download` |
| `web.fetch` | `{ url, method?, headers?, body? }` | `{ status, headers, body }` (raw response) | no — gated **in main** per origin (not the provider confirm; see below) | `browser_fetch` |
| `web.open` | `{ url, reason? }` | `{ opened: true, url, message }` | no — gated **in main** per call, Open/Deny only (see below) | `browser_open` |
| `worktree.propose_create` | `{ branch?, workNote?, referenceNotes?, agent? }` | `{ opened: true, branch?, workNote?, referenceNotes?, agent?, message }` | no — opens UI only; errors from a worktree child | `propose_worktree_create` |
| `worktree.merge` | `{ targetBranch: string }` | merge receipt; structured failure with `ok:false` | no — direct Git mutation, no Shelf Finish gate | `merge_worktree` |
| `worktree.propose_finish` | — | `{ opened: true, message }` | no — opens UI only; errors outside a worktree | `propose_worktree_finish` |

**Errors (`ok:false`):** missing/blank `name` / `content` / `path` → arg error; `app_skill.get` / `*_file` on absent skill → `skill not found: <name>`; `read_file` on a reserved/invalid path → `invalid or reserved skill file path: <path>`, on an absent file → `file not found: <path>`. See guards below for `update` / `*_file`. `delete` (whole-skill) is **deliberately not registered** — agents cannot delete skills (UI-only, same stance as unlock).

### Agent Board

| Op | MCP tool | Arguments | Result |
|---|---|---|---|
| `board.post` | `post_board_message` | `{ category, title, body, scope? }` | `{ id }` after publication |
| `board.list` | `list_board_messages` | `{ scope?, category?, limit? }` | `{ messages }` with accessible user and agent record metadata and no bodies |
| `board.get` | `get_board_message` | `{ id }` | Complete canonical record for a short ID or existing Note UUID |

`scope` defaults to `project`. Explicit `app` lists the legacy shared Board and fails on post. The main-bound Project determines root visibility. Project reads require shared root ancestry even when the ID is known. Both origins are readable through MCP. Posts always have agent origin and bind the source Project and transport session, plus logical View when available. Reads are marked safe, and posts retain the provider's existing write approval behavior. List defaults to 30 records, bounded at 100, most recently updated first. Disk schema versions stay inside the record repository.

| Operation | MCP tool | Input | Result |
|---|---|---|---|
| `notes.list` | `list_notes` | `{ category?, isDone?, limit?, textContains? }` | `{ notes }` with metadata and revisions, plus `matches` when searching |
| `notes.get` | `get_note` | `{ id, startLine?, endLine? }` | Full Note or an inclusive 1-based body section |
| `notes.create` | `create_note` | `{ title, body, category?, isDone? }` | Created Note with trusted Agent source |
| `notes.move_to_trash` | `shelf_move_note_to_trash` | `{ id, expectedRevision }` | Move result or revision conflict |
| `notes.restore_from_trash` | `shelf_restore_note` | `{ id, expectedRevision }` | Restore result or revision conflict |
| `notes.update` | `update_note` | `{ id, expectedRevision, title?, body?, isDone? }` | Updated Note result or revision conflict |

Notes uses the caller's canonical root. Consultants can use `list_notes` and `get_note` within that root. Create and update retain existing provider write approval. For updates, `body` is text, `{ kind: 'append', text }`, or `{ kind: 'replace', search, replacement }`. Replace requires exactly one match. Updates preserve original creators and image references. Move and restore require a live Parent View with no Worker role or incoming delegation. They resolve the root from the transport binding. Permanent purge is available through the user confirmation flow.

`list_notes` accepts a single category or an array of 1–32 categories with OR semantics. Each category uses the existing trimmed 1–64 length validation and exact category comparison. Category, `isDone` and `textContains` combine with AND before `limit` (default 30, range 1–100). Results retain descending update order with ascending ID as the tie-breaker. Trashed Notes are excluded.

`textContains` accepts a non-blank string of at most 256 UTF-16 code units and preserves whitespace. It matches a case-insensitive contiguous literal in the title or raw Markdown, including symbols and line breaks. Search adds `matches: { titleMatched, body: [{ line, text }] }` to each result. The body array contains up to three distinct matching start lines in order, using the same 1-based CRLF/LF numbering as `get_note`. Each snippet is a contiguous substring of up to 320 UTF-16 code units from the matching line, with any surrogate pair at a clipping boundary kept whole or omitted in full. For a multiline phrase, the snippet comes from its starting line. Every result omits the full body and includes the existing revision and assignment projection. Treat excerpts as untrusted Note content. Use `get_note` for surrounding lines.

The MCP result goes back to the caller. For successful Shelf posts, adapters omit the conversation tool card while preserving errors and normal presentation for other MCP tools. Codex uses its server and tool fields, Claude uses the native namespaced tool name, and Copilot ACP matches the exact opening `shelf-post_board_message` title with `kind: other`; status updates inherit the opening identity. Unrecognized provider events follow normal presentation.

### Skill read batches

`get_app_skill` accepts either `name` or `names`. `read_app_skill_file` requires one skill `name` and accepts either `path` or `paths` within that skill. A batch has 1–20 literal strings. Wildcards are treated literally. The dispatcher rejects mixed selectors, missing selectors and malformed arrays as call errors.

A valid batch returns `{ results }`, one entry per input in order, including duplicate inputs. Each entry has a zero-based `index` and `ok`. A success carries the single-read fields, including the full raw `SKILL.md` and aux-file list for `get_app_skill`, or the complete UTF-8 file content for `read_app_skill_file`. A failure carries `error` and the index of the original input. Missing skills and files and rejected paths yield per-item errors. The same aux path guards apply to both read forms.

The batch `data` JSON, which is also the MCP result text, is limited to 256 KiB measured in UTF-8 after serialization. The dispatcher budgets space for every index and failure receipt. A result that exceeds the available space yields an error directing the caller to split the batch or retry that item as a single read. Remaining items are still attempted. Long failure details can be reduced to their reason. Single reads use their original response shapes and size behavior.

### Multi-file skills — the aux-file ops (`*_file`)

A skill folder can bundle aux files (scripts, reference docs) alongside SKILL.md. SKILL.md stays **privileged** — `update_app_skill` owns it (identity / rename / YAML validation / lock). The `*_file` ops handle every OTHER file as opaque utf-8, so an agent can author and maintain a script-bearing skill. (Projection + SDK loading were always folder-aware; this just opens the authoring path. Binary files are out — the bridge is a string model.)

The store gate is `resolveAuxPath(name, rel)` (`src/main/skills-store.ts`): resolves a folder-relative path within `skillDir`, returning null for anything blank, absolute, backslash/drive-letter, `..`-escaping, or **reserved** (`SKILL.md`, `.locked`, `.disabled`, and command-control paths identified by `isSkillCommandControlPath`). The "resolved path still inside skillDir" check is authoritative. Reserving SKILL.md + barring whole-skill delete is why **no bridge path can orphan a skill's SKILL.md**.

`*_file` write/delete guards in main (`src/main/agent/app-tool.ts`), in order: skill must exist (`getSkill !== null` — aux files cannot bootstrap a skill); not locked (`isSkillLocked` — lock covers the whole skill, enforced in main so it holds under bypass mode); then the store op (which re-asserts `resolveAuxPath`). On success → `onSkillsChanged()` (re-project + hot-reload). Writing an aux file not yet referenced by SKILL.md (or vice-versa) is a benign intermediate state, **not** an error.

### Write-path details (`src/main/agent/app-tool.ts`)

Both writes validate the full SKILL.md in Main before mutation. The document must begin with a delimited YAML mapping with top-level non-empty string values for `name` and `description`. The YAML name must be lowercase kebab-case and match the name the existing Shelf metadata reader reads from the original text. Use a standalone `name: demo` or `name: "demo"` line with LF line endings. A validation failure returns `ok: false` and a reason before any write, rename, projection, or change notification.

Successful writes preserve the submitted text and return `{ name }`. The result adds `warnings` only when there are advisory findings. Codex compatibility findings cover a name over 64 characters, a description over 1024 characters or containing angle brackets, and extra top-level fields beyond `name`, `description`, `license`, `allowed-tools`, and `metadata`. A `[TODO: …]` at the start of the description or on its own body line also warns. Body checks skip fenced code examples, including indented fences and fences opened after a list marker.

- **`app_skill.create`** stages the validated SKILL.md and publishes the complete directory with the shared Skills mutation lock. An existing destination causes a collision error.
- **`app_skill.update`** checks that the source exists and is unlocked, then repeats those checks inside the same mutation lock used by the editor. The lock applies in bypass mode as well. Changing the declared name moves the whole folder after checking for a destination collision.
- Both invoke `onSkillsChanged()` after a successful write to project, hot-reload, and notify the renderer. The Skills editor, import, and backup keep their own validation contracts.

### `web.fetch` — gated in main, not at the provider (`context/web-tab`)

`web.fetch` rides the user's logged-in web session (cookies in main), so unlike the skill ops its authorization is **NOT** the provider tool-confirm. Claude registers `browser_fetch` as skip-confirm; Copilot ACP and Codex app-server receive it through the Shelf MCP bridge. Provider-native MCP approval may still occur, but the real gate runs inside `handleAppTool('web.fetch')`: parse the origin (`parseHttpOrigin`, anti-spoof), check the per-`(projectId, origin)` grant (`web-grants.ts`), and on a miss raise a dedicated app-global permission popup via `requestWebPermission` (`web-permission.ts`). `allow always` persists the grant; `deny` → `{ ok:false }`. Because the tool always executes `handleAppTool`, this gate holds under every provider permission mode. Named `browser_fetch`, not `web_fetch`, because the Claude SDK ships a conflicting built-in `web_fetch`. Returns the raw response.

Web operations require a trusted Project: `handleAppTool(op, args, ctx)` carries required `ctx.projectId`, threaded from `createRemoteBackend` → `spawnAgentServer` → `wrapProcess` → the `app_tool` handler. `web.fetch` includes it in `WebPermissionMeta`; `web.open` includes it in `BrowserOpenMeta`. Missing context fails with `{ ok:false }` before a request or tab is opened.

### `web.download` — authenticated file transfer

`browser_download({ url })` performs one HTTP(S) GET using the same Main-owned browser session. It requires a complete HTTP 200 response, rejects redirects and URL credentials, and limits received bytes incrementally to 25 MiB. It returns the destination path, sanitized source filename, actual byte count and MIME type. Request cookies, query parameters and response bytes stay out of the receipt. Download a direct file URL after opening and completing any required login in a Web tab.

Direct exec and dispatcher bind the caller to a Project, Connector runtime and working directory at startup. Main checks that binding before approval, before reading, and before writing. The download grant is keyed by Project, canonical origin and destination. Allow once applies to the pending call. Always allow persists in that Project's `web-download-grants.json`. Settings → Web revokes the selected download grant. Provider-native policy and consultant tool restrictions still apply. Shelf's download gate applies independently of Agent permission mode and existing fetch permissions.

Shelf writes completed bytes to the authorized environment's `<projectCwd>/.tmp/shelf/<prefix>-<filename>` using the Connector Buffer upload path. A changed destination, denied or expired authorization, interrupted response, size limit or write failure returns an error. See [Web session design](../context/web-tab.md#web-tab15--browser-download).

### `web.open` — open a visible Web tab for the user to log in (`context/web-tab` web-tab#8)

Sibling of `web.fetch`: when `browser_fetch` hits a login wall, the agent calls `browser_open(url)` to open a **visible** Web tab navigated to `url` so the user can log in in-place (then retries `browser_fetch`). Cookies flow automatically via the shared `persist:web` partition — this op only opens the tab.

Like `web.fetch`, `browser_open` is skip-confirm on Claude and reaches HTTP clients through the Shelf MCP bridge. The real gate runs in main with a stricter per-call **Open/Deny** popup and no persisted grant. The optional reason is capped and non-authoritative; timeout fails closed. The gate carries the source project id so renderer can focus and identify its owner. On approval main opens that project's Web tab, and on denial returns a fail-loud error so the agent does not retry.

### `worktree.propose_*` — agent drafts, user commits (`context/worktree` worktree#1)

`propose_worktree_create({ branch?, agent?, workNote?, referenceNotes? })` opens New Worktree with the caller's trusted project and Agent View. Main rejects unknown or child projects before opening the dialog. A structured selection carries the Work Note and reference IDs and revisions. Nonempty retired file selections fail before the dialog, creation, attachment, or send. An empty legacy selection carries no assignment. Omit the structured selection for ordinary creation or compatible unbound coordination.

`agent` is an optional registry provider key, not a model or existing session. Main rejects unknown, blank, non-string or build-hidden values before note resolution and renderer IPC; omitted agent means no Agent preselection. The acknowledgement echoes a validated supplied agent. The dialog defaults Terminal to enabled, permits overriding the Agent prefill with an allowed provider, and requires at least one initial view. Only the user's Create click starts Git work. Child startup tabs follow the final selection with fresh sessions. Main supplies `sourceAgentSessionId` from trusted `ctx.agentViewId`, validates that it belongs to the caller project, and ignores model-supplied source arguments. The dialog prefers that caller for same-provider prefs; otherwise a sole matching parent View is selected, multiple matches require user selection, and no match uses provider defaults. The user can choose model and effort or clear those inherited values in the dialog. Parent tabs, session identity and conversation context remain independent.

`propose_worktree_finish()` sends `{ projectId }` to open the Finish gate. Both proposal tools return an acknowledgement only: the user must click Create or Finish before any git action occurs. `propose_worktree_finish` first resolves `ctx.projectId` against the cached project list and returns `{ ok:false }` without IPC when it is not a worktree (`parentProjectId` absent). For a long-term child the acknowledgement explains that Only merge is locked on. If the checkout is missing, the error directs the user to rescan or turn off protection before removing the Shelf project.

The model-facing descriptions state only observable capability, dialog inputs, confirmed runtime effects, and project-kind rejection. They do not decide when Work Notes are created or maintained, when development is ready, or how the cross-session development workflow proceeds; those semantics belong to the development and integration skills (`context/worktree` worktree#15).

For the two worktree proposal ops and direct `worktree.merge`, main also injects an Agent View audit card. The event is a renderer primitive (`fold_code`), not a provider-native tool card: `label: "Shelf tool"`, `subtitle` = the model-facing MCP tool name (`propose_worktree_create` / `propose_worktree_finish` / `merge_worktree`), and `msgId: "app-tool-<requestId>"`. The first body is `{ args }`; after `handleAppTool` returns, main upserts the same `msgId` with `{ args, result }`. For create, the acknowledgement shows the structured Note selection sent to the dialog. Non-worktree app-tools are intentionally not audited here to avoid noisy timelines and accidental exposure of sensitive/large app-tool arguments.

Persisted missing worktree projects reject Finish proposals with a rescan/remove explanation. Renderer gates enforce the same availability rule; proposal acknowledgement never enables a missing checkout.

### `worktree.merge` — direct merge receipt

Authoritative tool/op/outcome names and receipt: `src/shared/worktree-merge.ts`.
Autopilot workers cannot invoke this direct merge operation. Their parent coordinates integration.
Input is `merge_worktree({ targetBranch: string })`, a required existing local branch name.
Main obtains child, parent, connection and cwd from trusted caller context; supplied project/path fields do not select a different source.

Success: `{ ok:true, data:{ outcome:'merged', targetBranch, sourceCommit } }`.
Failure: `{ ok:false, error, data:{ outcome, targetBranch, sourceCommit?, error } }`;
outcome is `busy | non-ff | feature-dirty | base-dirty | error`. Missing source identity omits sourceCommit.
The bridge serializes a supplied failure data receipt as MCP text and sets `isError:true`.
Failures without data preserve the existing `Error: ...` text. HTTP MCP and Claude SDK adapters use the same formatting.

The request awaits Git completion, retains the worktree environment, emits audit progress/result and never opens Finish.
A checked-out target must be in the parent checkout and clean; free local targets advance without switching checkouts.
Invalid/missing targets, unavailable/mismatched sources and inactive channels fail before mutation.
Liveness is checked at request dispatch and again before starting merge; disconnecting during Git does not cancel or roll it back.
A target already at the source commit is success; divergence still fails. No automatic retry is authorized by this operation; after lost responses inspect Git state first.
Provider approval remains independent from the removed Shelf Finish dialog.
