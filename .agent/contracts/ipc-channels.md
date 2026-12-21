---
type: contract
title: IPC Channels
related:
  - contracts/agent-wire-protocol
  - contracts/external-url-intent
  - contracts/persistence-formats
  - contracts/process-memory
---

# IPC Channels

The renderer↔main bridge surface — `window.shelfApi.*` methods (RPC over `ipcRenderer.invoke`/`.send`) plus the main→renderer push channels they subscribe to. Channel name constants live in `src/shared/ipc-channels.ts` (`IPC`); the exposed surface is `src/main/preload.ts`; payload types referenced below live in `src/shared/types.ts`. `on*` methods register a listener and return an unsubscribe function.

Project, PTY, settings, Git review, dialog, link and worker authorization handlers validate the current Shelf main frame. Terminal and Agent operations address registered tab IDs. Main sends events to the main window.

## Reload confirmation

`window:confirm-reload` is a payload-free send from the Shelf main-frame preload when a trusted ordinary reload key targets Shelf chrome, Terminal, or Agent. Main validates the sender and displays the existing Reload Shelf confirmation.

## System resume

`shelfApi.onSystemResume(callback)` subscribes to the payload-free `window:system-resumed` notification. Main sends it to the main and detached windows on Electron's power resume event. The Attention Queue recomputes from its current local sources and continues to observe health updates as they arrive.

## Attention Queue

`shelfApi.attention` uses the channels and summary types in [attention.ts](../../src/shared/attention.ts). The renderer reports bounded display summaries and destination identifiers. Main accepts only owned project and registered tab targets from Shelf top frames. Sidebar targets belong to the main renderer. Detached renderers receive worker initialization summaries scoped to their own project. Every Shelf renderer receives the merged queue.

An attention refresh token acknowledges a specific project transfer after presentation READY and the buffered events. A token from an earlier transfer cannot replace the current snapshot. The jump request uses the app-wide occurrence number. The owning renderer confirms the original destination against its current sources before main rechecks ownership and brings the target window forward.

## linkOpen (`shelfApi.linkOpen`)

`linkOpen(input: LinkOpenInput): Promise<LinkOpenResult>` invokes `LINK_OPEN.submit` (`link-open:submit`). Types and channel/source-attribute constants live in `src/shared/link-open-intent.ts`. See [Link Open / external URL intent](external-url-intent.md) for destinations, validation and preview limits.

`openLocalDocument(input: LinkOpenInput): Promise<LinkOpenResult>` invokes `LINK_OPEN.openDocument` from the Shelf main frame. It validates the document reference from a text preview or the Web address bar and returns an isolated document tab action or an error for the invoking surface. In remote projects, the optional `documentSource` selects host files with `local` and worker files with `remote`. Omission uses the project connection. The returned document tab carries the resolved source.

## pty (`shelfApi.pty`)

| Method | Shape |
|--------|-------|
| `spawn(payload: PtySpawnPayload)` | invoke `pty:spawn` → spawn result. `size` supplies the current xterm columns and rows. |
| `input(tabId, data)` | send `pty:input` (fire-and-forget) |
| `resize(tabId, cols, rows)` | send `pty:resize`. During startup, main retains the latest size even before the shell exists. |
| `kill(tabId)` | invoke `pty:kill` |
| `mute(tabId, muted: boolean)` | send `pty:mute` |
| `onData(cb(tabId, data, source, boundaries))` | recv `pty:data` with `source: 'live' \| 'replay'` and optional validated OSC 133 boundary offsets → unsubscribe fn |
| `previewFile({ projectId, tabId, url, commandId? })` | invoke `pty:preview-file` → relative file preview from the launch connector, scoped to the current PTY presentation owner |
| `recallCommand({ tabId, promptId, command })` | invoke `pty:recall-command` → boolean. Main checks the registered tab, current PTY owner and matching live empty prompt. The PTY receives a single line of text without a terminator. |
| `onShellState(cb(payload))` | recv `pty:shell-state` with tab ID, state and `source: 'live' \| 'snapshot'` → unsubscribe fn |
| `onExit(cb(tabId, exitCode: number))` | recv `pty:exit` → unsubscribe fn |
| `onInitSent(cb(tabId))` | recv `pty:init-sent` → unsubscribe fn |
| `onInitPhase(cb(tabId, phase))` | recv `pty:init-phase`; phase is `'initializing' \| 'init-script' \| 'ready' \| 'failed'` → unsubscribe fn. See `contracts/terminal-control`. |

## project (`shelfApi.project`)

`onChanged(callback)` subscribes to `project:changed` and returns an unsubscribe function. Main emits this event after creating an Autopilot worker project so the renderer refreshes its canonical project collection.

| Method | Shape |
|--------|-------|
| `getAll()` | invoke `project:get-all` → readonly canonical `Project[]` (see `src/shared/projects.ts`) |
| `add(input)` | invoke `project:add` with id-less `ProjectCreateInput` → main-owned canonical `Project` |
| `update(projectId, mutation)` | invoke `project:update` → `ProjectMutationResult`; typed intent only, never a complete Project. Main queues latest-base merge; editor conflicts commit nothing. See `contracts/projects`. |
| `delete(projectId, expectedProjectIds?)` | atomically removes the project and registered descendants; optional confirmed ID set must match. Invoke `project:delete` → `ProjectDeleteResult`; rejection means config did not commit. A committed delete may return `{ cleanupPending: true, leftover: { targetPath, reason } }` when target history cleanup needs current-session retry. |
| `retryCleanup(projectId)` | invoke `project:retry-cleanup` → `ProjectDeleteResult`; reuses the in-memory cleanup snapshot and never resends delete |
| `reorder(sourceId, targetId)` | invoke `project:reorder` with opaque project ids |
| `validateDirs()` | invoke `project:validate-dirs` → invalid project ids; main reads repository state |

## connector (`shelfApi.connector`)

`connection` everywhere is a `Connection` (see `src/shared/types.ts`).

| Method | Shape |
|--------|-------|
| `listDir(connection, path)` | invoke `connector:list-dir` → directory entries |
| `homePath(connection)` | invoke `connector:home-path` → `string` |
| `isConnected(connection)` | invoke `connector:check` → `boolean` |
| `connect(connection, password?)` | invoke `connector:establish` |
| `availableTypes()` | invoke `connector:available-types` → connector type list |
| `uploadFile(connection, cwd, filename, buffer: ArrayBuffer)` | invoke `file:upload` |
| `clearUploads(connection, cwd)` | invoke `file:clear-uploads` |
| `getUploadsSize(connection, cwd)` | invoke `file:uploads-size` → `{ totalBytes, fileCount }` |

Type-specific connector helpers are surfaced as their own namespaces:

| Method | Shape |
|--------|-------|
| `shelfApi.ssh.removeHostKey(host, port)` | invoke `ssh:remove-host-key` |
| `shelfApi.ssh.servers()` | invoke `ssh:servers` → known SSH server list |
| `shelfApi.wsl.listDistros()` | invoke `wsl:list-distros` |
| `shelfApi.docker.listContainers()` | invoke `docker:list-containers` |

## Git review (`shelfApi.gitReview`)

`gitReview(projectId, request)` invokes `git:review`. The Shell main frame can query persisted Projects. Main validates the request and resolves the connection and cwd from the saved project. The discriminated request kinds are `changes`, `commits`, `commit` (full commit ID), and `diff` (literal file path, optional previous path and commit ID). Each success response has the matching kind. `commits` returns up to 30 subjects with IDs and refs. `commit` returns the full UTF-8 message and files changed against the first parent or empty tree. A `notice` response carries a displayable empty, skipped, or failed-query message.

## git (`shelfApi.git`)

| Method | Shape |
|--------|-------|
| `branchList(connection, cwd)` | invoke `git:branch-list` → branch list |
| `checkDirty(connection, cwd)` | invoke `git:check-dirty` → `boolean` |
| `checkout(connection, cwd, branch)` | invoke `git:checkout` → `void` |
| `worktreeAdd(connection, cwd, branch, newBranch: boolean, startup?)` | invoke `git:worktree-add` with `{ connection, cwd, branch, newBranch, startup? }`; validates startup before Git; returns `WorktreeAddResult` |
| `worktreeRemove(projectId, expectedSource, discardedPaths?, cleanup?)` | invoke `git:worktree-remove`; resolves the registered child and parent and verifies the confirmed commit, branch, checkout identity, and legacy inventory before non-force removal. Abandon may supply the confirmed path list. Optional Finish or Abandon branch cleanup uses a conditional ref deletion against the same commit and returns a separate `branchError` after checkout removal if the branch could not be deleted. |
| `branchMerged(connection, cwd, target, branch)` | invoke `git:branch-merged` → `{ merged, aheadCount }` |

`startup` uses `WorktreeStartupOptions` from `src/shared/worktree-child-config.ts`: `{ startupAgentProvider?: AgentProvider; startupTerminal?: boolean }`. Omitted options or Terminal field default to enabled Terminal; explicit false supports Agent-only creation. Main validates runtime shape, provider registry/build visibility, and at least one initial view before creating a connector or executing Git. Invalid selection returns `{ ok: false, error }`; no notes or project creation follows. Proposal prefill types (`WorktreeCreatePrefill` / `WorktreeCreateProposal`) share that module; the final create options reflect user overrides, not the original proposal.

## worktree (`shelfApi.worktree`)

| Method | Shape |
|--------|-------|
| `finishMergeBack(payload)` | invoke `worktree:finish-merge-back` → `FinishMergeBackResult`; `payload = { connection, featureCwd, baseCwd, baseBranch, featureBranch, sourceCommit? }`; outcome is `'merged' \| 'busy' \| 'non-ff' \| 'feature-dirty' \| 'base-dirty' \| 'error'` |
| `reconcile(projectId, stagedOrphans?)` | Connect and retry use the same scan. An `orphans` outcome supplies orphan IDs for review; continuation supplies confirmed IDs and staged Agent session IDs. Applied results include per-orphan cleanup receipts when removals committed. Invoke `worktree:reconcile` → `WorktreeScanResult` from `src/shared/worktree.ts`: `applied` with canonical projects, `skipped` for confirmed non-Git/no children, or `stale`; scan/persistence failures reject and preserve the last committed collection |
| `lifecycle(projectId, active)` | invoke `worktree:lifecycle`; brackets a main/child lifecycle transaction, invalidates concurrent scans, rejects overlapping lifecycle starts |
| `queryPrefs({ requestId, projectId, provider, draft })` | invoke `worktree:prefs-query` → independent model and effort option results. Main resolves the parent cwd and connector. The draft carries the preview model. |
| `cancelPrefs(requestId)` | invoke `worktree:prefs-cancel`; cancels the matching query owned by this window |
| `snapshotPrefs(projectId, provider, sourceId, draft, worker = false)` | invoke `worktree:prefs-snapshot` before Git creation. Returns the opaque, single-use id consumed at project add. For ordinary children, omitted draft fields inherit, null uses the provider default, and strings require child confirmation. |
| `legacyCheckoutFiles(projectId)` | invoke `worktree:legacy-checkout-files`; returns protected paths for the registered child or rejects if the inventory cannot be verified |
| `source(projectId)` | invoke `worktree:source` → `{ commit, branch: string \| null, identity }`; rejects unavailable/non-child projects and checkout identity mismatches |
| `onProposeCreate(cb(payload))` | recv `worktree:propose-create` → `{ projectId, branch?, workNote?, referenceNotes?, agent?: AgentProvider, sourceAgentSessionId?: string }`; renderer focuses `projectId`, then opens the New Worktree dialog only |
| `onProposeFinish(cb(payload))` | recv `worktree:propose-finish` → `{ projectId }`; renderer focuses `projectId`, then opens the Finish gate only |

Renderer-local `worktree-rescan` carries a project id to the central coordinator; it shares the Connect scan path.

Renderer-local worktree completion uses the event bus, not IPC: `worktree-finish-completed` carries `{ subProjectId, parentProjectId, sourceLabel, targetBranch, worktreeRemoved: boolean }`. `worktreeRemoved: false` reports a successful merge-only operation: retain the child environment and current focus, and set a child project merge-success banner. `worktreeRemoved: true` is emitted only after merge and every cleanup step succeeds: remove the child project, focus the parent, and show the parent completion banner.

After successful Abandon cleanup, the gate emits renderer-local `remove-project(projectId, { focusProjectId: parentProjectId })`. The optional focus target is applied only after project deletion and canonical refresh succeed; a missing target is logged. Callers that omit the option retain the ordinary removal focus behavior. Cancelled or blocked Abandon does not emit this removal request.

## file-transfer

Surfaced through `shelfApi.connector` (`uploadFile` / `clearUploads` / `getUploadsSize`) over channels `file:upload`, `file:clear-uploads`, `file:uploads-size` — see the connector table above.

## dialog (`shelfApi.dialog`)

| Method | Shape |
|--------|-------|
| `warn(title, message)` | invoke `dialog:warn` |
| `confirm(title, message, confirmLabel?)` | invoke `dialog:confirm` → `boolean` |

## App authorization (`shelfApi.authorization`)

Main owns the pending Web and Worker requests and their original five-minute deadlines. `current()` pulls the full snapshot assigned to the calling presentation frame. `onChanged` invalidates that snapshot without sending request contents. A renderer reports the focused runtime pane through `pane`. Main checks the sender's ownership and Electron's focused BrowserWindow before classifying an arriving request as foreground.

The Attention Queue shares only the request identity, navigation target, display summary and deadline. A queue jump requires a live request and a matching presentation owner. Web confirmation details go only to the project owner after foreground classification or explicit reveal. The main renderer alone presents and answers Worker authorization.

`workerAuthorization.choose(requestId, index)` sends `worker-authorization:result` from the Shell main frame. Main resolves the matching presented request by ID and maps a safe integer index to an enabled candidate. Null cancels the request. The worker runtime revalidates the selected candidate against current task eligibility.

## settings (`shelfApi.settings`)

| Method | Shape |
|--------|-------|
| `load()` | invoke `settings:load` → `AppSettings` (see `src/shared/types.ts`) |
| `save(draft, baseline?)` | invoke `settings:save` → 已保存的 `AppSettings`。提供 baseline 時，主程序只套用 baseline 與 draft 的差異。省略 baseline 時以 draft 整份取代。 |

## logs / app (`shelfApi.logs`, `shelfApi.app`)

| Method | Shape |
|--------|-------|
| `logs.clear()` | invoke `logs:clear` |
| `logs.size()` | invoke `logs:size` → `{ totalBytes, fileCount }` |
| `app.logsPath()` | invoke `app:logs-path` → `string` |
| `app.debugLog(tag, msg)` | send `app:debug-log` (fire-and-forget diagnostic log → main log file) |
| `app.onExitPrepare(cb)` | listen `app:exit-prepare` → `{ requestId: string }` |
| `app.onExitCancel(cb)` | listen `app:exit-cancel` → `{ requestId: string }` |
| `app.exitPrepared(result)` | send `app:exit-result` → `{ requestId, ok: true }` or `{ requestId, ok: false, error: string }` |

Exit shapes/constants are authoritative in `src/shared/app-exit.ts`. Main synchronously prevents native
close/Quit, coalesces requests and accepts a result only from the current main-window webContents with
the exact pending request id. Renderer serializes preparation, blocks UI mutation while saving and does
not acknowledge cancelled/replaced attempts. Cancel preserves runtime and generation. History writes
must succeed before main shutdown; a failure offers Retry/Cancel exit (default Cancel). No response in
10 seconds offers those choices plus explicit Exit anyway with a data-loss warning; timeout is not success.
Update installation uses the same gate before `quitAndInstall`. This is Agent history persistence, not a
general editor save dialog, queue/task resume protocol or OS-force-kill guarantee.

## find (`shelfApi.find`)

In-page text search for DOM-based tabs (agent / web), which have no xterm `SearchAddon`. Drives Chromium's native `webContents.findInPage` in main; terminal tabs keep searching through the xterm addon in the renderer. `SearchBar` picks the path by active tab type.

| Method | Shape |
|--------|-------|
| `query(text, { forward: boolean, findNext: boolean })` | send `window:find` (`findNext:false` = fresh search, `true` = step to next/prev) |
| `stop()` | send `window:stop-find` (clears highlight + selection) |
| `onResult(cb({ activeMatchOrdinal, matches, finalUpdate }))` | recv `window:find-result` → unsubscribe fn (forwarded `found-in-page` for the match counter) |

## notes (`shelfApi.notes`)

Agent Board provides a read-only projection of agent-origin records for the same root, plus legacy App records. Main resolves `projectId` through its canonical Project collection and requires the target Project’s current owner top frame. Detached windows can name their bound Project, which resolves to its root. The same check covers Quick Note, Board, images, writes and Trash. Notes and Board see the same root storage as MCP.

| Method | Shape |
|--------|-------|
| `list(projectId)` | User Note metadata with `revision` |
| `get(projectId, noteId)` | User Note with body and images |
| `listRoot(projectId)` | Both origins as `RootMarkdownNoteSummary[]` with a whitespace-normalized excerpt of at most 160 code units and no body |
| `getRoot(projectId, noteId)` | Full `MarkdownNote` or null |
| `onChanged(callback)` | Subscribe to committed root changes for roots represented by Projects currently owned by this window. Callback receives `rootId` and subscription returns a disposer |
| `create(projectId)` | Blank user Note metadata |
| `quickCreate(projectId, body, images = [])` | Derive title and publish with `QuickNoteImage[]` attachments |
| `update(projectId, noteId, patch)` | Changes `title`, `isDone`, `body` or `images` at `expectedRevision`. Resolves to `MarkdownNoteUpdateResult` or null |
| `delete(projectId, noteId, expectedRevision)` | Move the complete Note folder to Trash at the supplied revision |
| `deleteAllDone(projectId, targets)` | Process only the confirmed IDs and revisions, including Done records of both origins. Return per-ID `DoneNoteTrashResult[]` with move, conflict, missing, no longer Done, or failure status |
| `saveImage(projectId, noteId, buffer, ext)` | Write attachment bytes and return the generated filename |
| `readImage(projectId, noteId, filename)` | Read attachment bytes as `ArrayBuffer \| null` |

### `shelfApi.notesTrash`

The current Project owner frame may list Trash, read a referenced image at a confirmed revision, and restore an item using `{ id, expectedRevision }`. `purge(projectId, target)` accepts that target or `'all'`. Main captures a revision snapshot, shows a native confirmation in the originating window, then rechecks ownership and revisions before deleting. Restore increments the revision. Successful Trash changes use the existing root change event.

## skills (`shelfApi.skills`)

App-level Agent Skills (one folder per skill under userData).

| Method | Shape |
|--------|-------|
| `list()` | invoke `skills:list` → skill list |
| `get(name)` | invoke `skills:get` → skill content |
| `readEditor(name)` | invoke `skills:editor-read` → content plus metadata result; see [skill commands](skill-commands.md) |
| `saveEditor(request)` | invoke `skills:editor-save` → coordinated Save / partial persistence result; see [skill commands](skill-commands.md) |
| `create()` | invoke `skills:create` → new skill |
| `update(name, content)` | invoke `skills:update` |
| `delete(name)` | invoke `skills:delete` |
| `listFiles(name)` / `readFile(name,path)` | invoke `skills:list-files` / `skills:read-file` for skill auxiliary files |
| `writeFile(name,path,content)` / `deleteFile(name,path)` | invoke `skills:write-file` / `skills:delete-file` |
| `setLocked(name, locked: boolean)` | invoke `skills:set-locked` (badge-only: `notifyRendererSkillsChanged`, no re-project) |
| `setDisabled(name, disabled: boolean)` | invoke `skills:set-disabled` (full `onSkillsChanged` pipeline — drops/re-adds the skill from the projected tree) |
| `onChanged(cb())` | recv `skills:changed` → unsubscribe fn (manager UI or agent bridge mutated skills) |

## mcp (`shelfApi.mcp`)

App-level MCP servers (`<userData>/mcp-servers.json`, keyed object). See `context/mcp`. `McpServerBlock` types in `src/shared/mcp.ts`.

| Method | Shape |
|--------|-------|
| `list()` | invoke `mcp:list` → `Record<name, McpServerBlock>` |
| `get(name)` | invoke `mcp:get` → `McpServerBlock \| null` |
| `add(name, block)` | invoke `mcp:add` → `{ ok, name?, error? }` |
| `update(name, block, nextName?)` | invoke `mcp:update` → `{ ok, name?, error? }` (`nextName` renames) |
| `remove(name)` | invoke `mcp:remove` |
| `onChanged(cb())` | recv `mcp:changed` → unsubscribe fn (config mutated) |

## configBackup (`shelfApi.configBackup`)

App-Level Config Backup & Copy（Skills + MCP）。Backup = selected live items → 本機的 `backup/<app-instance-id>` 分支；Import = pinned source revision 的 selected items → live。See `context/config-backup`、`architecture/config-backup`。authoritative 型別在 `src/shared/config-backup.ts`。

| Method | Shape |
|--------|-------|
| `getBinding()` | invoke `config-backup:get-binding` → `ConfigBackupBinding \| null` |
| `saveSettings({ remoteUrl, machineLabel })` | invoke `config-backup:save-settings` → `void`。純寫檔、**零驗證**（兩欄全空 = 刪檔清除）；錯誤延到 Back up 才報 |
| `list()` | invoke `config-backup:list` → `BackupListResult`（binding + live items + `intent` 預勾 + `suggestedLabel` = sanitize 過的 hostname）。只讀本機 intent，不碰 git/網路 → 秒開、離線可用 |
| `compare()` | invoke `config-backup:compare` → `BackupComparisonResult`。抓取已設定的本機分支，回傳 live 清單與 `new / modified / unchanged / unknown`。已完成的比對附 process-local revision。 |
| `preview({ direction, itemId, revision, … })` | invoke `config-backup:preview` → `BackupDiff`。Import 另帶 `remoteUrl` 與 `sourceRevision`。回傳以目的端為 before、來源端為 after 的有界檔案資料。MCP 內容在 Main 遮蔽。 |
| `run(selectedIds, expected)` | invoke `config-backup:run` → `BackupRunResult`。帶每個勾選項目的 comparison revision。成功含 `pushed/branch/itemCount`，失敗可帶 `itemId`。以整個項目更新遠端同名項目。 |
| `listSources(remoteUrl)` | invoke `config-backup:list-sources` → `BackupSource[]`（transient URL 的所有備份分支，own 優先）；每筆含 process-local opaque `sourceRevision`，pin 到本次 fetch 的 commit |
| `listImportItems(remoteUrl, sourceRevision)` | invoke `config-backup:list-import-items` with object payload → `ImportListResult`。`items` 含 validity 與 portable comparison，類別問題在 `issues`。 |
| `applyImport(remoteUrl, sourceRevision, selectedIds, expected)` | invoke `config-backup:apply-import` with object payload → `ImportApplyResult`。帶每個勾選項目的 comparison revision。成功回 canonical changed counts/ids，失敗帶 phase、itemId（如有）和 rollback status。 |

## web (`shelfApi.web`)

`onSwitchTab(callback)` subscribes to `web:switch-tab` and receives the tab number requested by a focused webview. It returns an unsubscribe function.

Manage shared Web sessions, fetch grants and destination-specific download grants. Regular Web guests use `persist:web`. Local document guests use the partition issued by Link Open. See `context/web-tab`.

| Method | Shape |
|--------|-------|
| `listSessions()` | invoke `web:list-sessions` → `WebSessionEntry[]` (`{ domain, cookieCount }`, grouped by registrable domain; see `src/shared/web-session.ts`) |
| `deleteSession(domain)` | invoke `web:delete-session` (log out of a registrable domain) |
| `listGrants()` | invoke `web:list-grants` → `WebGrantsByProject` (`{ [projectId]: origin[] }`) |
| `listDownloadGrants()` | invoke `web:list-download-grants` → `WebDownloadGrantsByProject`, Shelf main-window frame only |
| `revokeDownloadGrant(projectId, origin, destinationKey)` | invoke `web:revoke-download-grant`, Shelf main-window frame only |
| `listOriginLabels()` | invoke `web:list-origin-labels` → `WebOriginLabels` (`{ [origin]: label }`), Shelf main-window frame only |
| `setOriginLabel(origin, label)` | invoke `web:set-origin-label` with two strings → updated `WebOriginLabels`, Shelf main-window frame only. Canonicalizes HTTP(S) origin, trims the name, rejects names longer than 80 UTF-16 code units after trimming, and clears an empty name. |
| `revokeGrant(projectId, origin)` | invoke `web:revoke-grant` |
| `resolvePermission(requestId, decision: 'once'|'always'|'deny')` | invoke `web:permission-resolve` for the broker-owned `web-fetch` or `web-download` request, from its owning top frame |
| `resolveBrowserOpen(requestId, decision: 'open'|'deny')` | invoke `web:browser-open-resolve` |
| `onOpenTab(cb(projectId, url))` | recv `web:open-tab` → unsubscribe fn. Post-approval: route through the project presentation owner, with delivery buffered during detach or return |

> The permission round-trip is **decoupled from the agent path** (`shelfApi.agent.resolvePermission` / `agent:permission-request`): `web.fetch` is gated at the resource layer in main, not the provider tool-confirm. See `contracts/app-tool-bridge` (`web.fetch`) and `context/web-tab` web-tab#2.
>
> `browser_open` (`web:browser-open-*`) is the agent-opens-a-login-tab tool: a per-call **Open/Deny** popup (never remembered — a separate, stricter round-trip than the `web:permission-*` grant path), then `web:open-tab` opens the tab. See `contracts/app-tool-bridge` (`web.open`) and `context/web-tab` web-tab#8.

## externalUrlIntent (`shelfApi.externalUrlIntent`)

App-wide external default-app decision gate. Source, request, destination, decision, limits, and terminal framing are authoritative in `contracts/external-url-intent`.

| Method | Shape |
|--------|-------|
| `request(input)` | invoke `external-url-intent:submit` with `ExternalUrlIntentInput` → `'copy' \| 'open' \| 'cancel'` |
| `resolve(requestId, decision)` | invoke `external-url-intent:resolve` with `{ requestId, decision }` |
| `onRequest(cb(request))` | recv `external-url-intent:request` with `ExternalUrlIntentRequest` → unsubscribe fn |
| `onClose(cb(requestId))` | recv `external-url-intent:close` with `{ requestId }` → unsubscribe fn |

Only renderer-owned producers use `request`; main-owned renderer navigation, provider login, and PTY producers call the same main gate directly. Renderer queues presentation state but does not validate URLs or execute clipboard/default-app effects.

## updater (`shelfApi.updater`)

| Method | Shape |
|--------|-------|
| `check()` | invoke `update:check` |
| `download()` | invoke `update:download` |
| `install()` | invoke `update:install` |
| `onStatus(cb(status: UpdateStatus))` | recv `update:status` → unsubscribe fn. `UpdateStatus` see `src/shared/types.ts` |

主程序接受檢查時送出 `checking`。`electron-updater` 的 `update-not-available`、`update-available` 和 `error` 事件分別結束為 `latest`、`available` 和 `check-failed`。檢查呼叫若沒有事件結果就結束，也會送出 `check-failed`。BottomBar 顯示手動與背景檢查結果。檢查中、下載中或已下載時，重複檢查維持目前的流程。

使用者選擇 Download 後送出 `downloading`，再由 `download-progress` 更新百分比。下載失敗回到 `available` 供重試，`update-downloaded` 送出 `downloaded`。Install 仍須經原生確認和退出準備後才安裝。

## Autopilot (`shelfApi.autopilot`)

Channels are defined by `AUTOPILOT_IPC` in `src/shared/agent-delegation.ts`.

| Method | Purpose |
|---|---|
| `current()` / `control(action)` | Read task state or submit a task control action. |
| `noteAssignments(projectId)` | Read effective Work Note assignments, their latest work IDs and process-local round activity for the authorized root. |
| `noteRounds(projectId)` | Read the latest round for each effective assignment in that root. |
| `changeNoteAssignment(projectId, action)` | Submit accept or reclaim with the shared `NoteAssignmentAction`. Main checks the authorized Project, delegation, assignment and Note revision. New acceptance also checks `expectedWorkId` and round settlement. |
| `startup(id,text,notes)` / `settle(id,error?)` | Submit startup content or settle the desktop request. |
| `onUpdate(cb)` | Receive the task snapshot and optional first-assignment View. |
| `onWorker(kind,cb)` | Subscribe to desktop worker open or remove requests. Both subscription methods return an unsubscribe function. |

## delegation (`shelfApi.delegation`)

Channels and payloads are `DELEGATION` in `src/shared/agent-delegation.ts`; preload is RPC
only. See [delegation contract](agent-delegation.md).

| Method | Shape |
|---|---|
| `current()` | invoke → `DelegationSnapshot[]`, without result text |
| `action({id,action,discard?})` | invoke → `{ok,data?,error?}`; intervene/resume/extract/stop |
| `resolve(requestId,target|null)` | invoke → picker completion/cancellation; target is `AgentViewRef` |
| `handoff(request)` | invoke with a WorktreeHandoff to create a delegation |
| `prepareClose(tabIds,discard?,disconnect?)` | invoke → false if confirmation required; true ends affected relations before teardown |
| `rename(tabId,displayName)` | invoke → live display metadata only |
| `onUpdate(cb)` | receive `DelegationSnapshot[]` → unsubscribe |
| `onPicker(cb)` / `onPickerClose(cb)` | receive selection request / close by requestId → unsubscribe |

## Agent history (`window.shelfApi.agentHistory`)

| Method | Main operation |
|---|---|
| `loadLatest(sessionId, limit)` | Returns the latest SQLite snapshots in chronological order. Renderer revives interrupted folds on hydration. |
| `saveDelta(sessionId, messages, deletedIds)` | Transactionally applies dirty snapshots and explicit message deletions. |
| `clearSession(sessionId)` | Clears the View's UI history rows. |
| `getMigrationStatus()` | Reads the durable migration marker. |
| `importLegacyBatch(rows)` | Imports a bounded batch transactionally during migration, preserving existing rows. |
| `completeMigration()` | Commits the migration marker before renderer requests deletion of the legacy database. |

Main validates the Shelf top-level frame. A detached window can access history for its currently presented Project. Import and completion require the main window frame.

## Agent Reply images (`shelfApi.agent.readReplyImage`)

`readReplyImage(tabId, reference)` invokes `IPC.AGENT_READ_REPLY_IMAGE`. Main verifies ownership of the live Agent View before and after the read and resolves the path against the saved Project cwd. The method accepts project-contained relative and absolute paths for PNG and JPEG, including explicit hidden directories. Traversal, URL schemes, resource paths with symlink aliases, unsupported formats, and unavailable reads return `null`. The project root itself is resolved once for local reads.

Reads use the Project's connector. SSH requires a live Unix control socket. Windows OpenSSH falls back to alt text because that connector opens independent connections. WSL requires an already running distro. Each read limits the input to 16 MiB and the declared raster to 16 Mi pixels. Main returns the validated MIME type, bytes and pixel count. Renderer coalesces in-flight requests, admits up to 16 image references per reply and limits the mounted images to 64 MiB encoded and 32 Mi pixels per window.

## consultation (`shelfApi.consultation`)

The [consultation API types](../../src/shared/agent-consultation.ts) define the snapshot and history event envelopes. Main validates snapshot, history, and dismissal requests against the registered owner tab and its current renderer. Owner discovery is project-scoped. Main sends updates and raw events to the window presenting the tab, including detached project windows.

Each raw event carries its zero-based `offset` within the consultation history. The same offset identifies the event in the live feed and replay, including stream chunks whose message IDs repeat.

`hibernated: true` is an independent snapshot flag for a sleeping `completed` or `idle` consultation. Its history remains available from the current owner tab. Reattachment converts saved `running` rows to sleeping `idle` and saved `starting` rows to `failed`.

`waitingForDelivery: true` marks a settled turn awaiting queue receipt, including while hibernated. Its elapsed time uses the frozen `settledAt`. `readyForReview: true` marks a result requiring manual attention after rejected or uncertain delivery. Queue receipt clears the waiting and review flags.

| Method | Effect |
|---|---|
| `list(tabId)` | Read snapshots for consultations still visible under the owner tab. |
| `owners(projectId)` | List saved Agent View IDs with undismissed consultations for a Project owned by the calling renderer. Used by View retention and the New tab menu. |
| `getHistory(tabId, consultationId)` | Read the consultant's event history while its row is visible, including saved events. |
| `dismiss(tabId, consultationId)` | Delete the saved record, release the consultant, and attempt target context cleanup. Dismissal cancels delivery before dispatch. After dispatch the original owner can still receive the fold without reopening the row. The owner can retrieve an already submitted conclusion through MCP until the owner tab closes. |
| `onUpdate(cb(tabId, snapshot))` | Subscribe to snapshot changes, including dismissal. |
| `onRawEvent(cb(tabId, event))` | Subscribe to raw consultant events. |

## agent (`shelfApi.agent`)

Renderer↔backend session bridge. Wire payloads crossing these channels are render primitives, not provider vocabulary — see `contracts/agent-wire-protocol`. Most push channels carry `(tabId, payload)`.

Renderer → main (invoke / send):

| Method | Shape |
|--------|-------|
| `init(tabId, cwd, connection, provider, sessionId?, opts?)` | invoke `agent:init` |
| `send(tabId, input)` | invoke `agent:send` with `{tabId, ...input}`. `AgentInputRequest` in `src/shared/agent-input.ts`: `{inputMessage}` or `{configEdit:{key,value}}`, never both. Message returns `SubmissionResult` (`src/shared/agent-submission.ts`) on exec queue receipt, not execution completion. Config edit retains its completion boolean. See `contracts/agent-routing`. |
| `configure(tabId, request)` | invoke `agent:configure-session` with `{tabId,request}`. `ConfigControlRequest` / terminal `ConfigControlUpdate` in `src/shared/agent-config-control.ts`; independent of message execution. |
| `onConfigControl(callback)` | listen `agent:config-control`, callback `(tabId, ConfigControlUpdate)` for deferred/applying progress. Terminal result comes from `configure`; late progress cannot overwrite it. |
| `stop(tabId)` | invoke `agent:stop` |
| `cancelQueued(tabId, clientMsgId)` | invoke `agent:cancel-queued` → `QueueCancelResult` (`src/shared/agent-queue-cancel.ts`), status `cancelled` / `running` / `not_found`; RPC failure rejects. Renderer retains cancelling content until authority confirms removal. |
| `destroy(tabId)` | invoke `agent:destroy` |
| `resolvePermission(tabId, toolUseId, allow: boolean, scope?: 'once'|'session')` | invoke `agent:resolve-permission` |
| `resolvePicker(tabId, pickerId, payload)` | invoke `agent:resolve-picker`. `payload`: `{ answers: Array<string|string[]> } | { cancelled: true }` |
| `storeCredential(tabId, key)` | invoke `agent:store-credential` |
| `clearCredential(tabId)` | invoke `agent:clear-credential` |
| `checkAuth(tabId)` | invoke `agent:check-auth` |
| `startLogin(tabId)` | invoke `agent:start-login` — start interactive OAuth login. Prompt/result arrive via `onLoginPrompt`/`onLoginDone`. See `context/agent-providers` #10 and #61 |
| `cancelLogin(tabId)` | invoke `agent:cancel-login` — kill a running interactive login |
| `submitLoginCode(tabId, attemptId, code)` | invoke `agent:submit-login-code` — forward the code from the owning Antigravity View to its pending CLI login. A `true` receipt confirms dispatch. `onLoginDone` reports the authentication result. |
| `fetchTaskOutput(tabId, taskId)` | invoke `agent:read-task-output` → background task's full remote output |
| `stopTask(tabId, taskId)` | invoke `agent:stop-task` |
| `getMemoryUsage()` | invoke `agent:memory-usage-current` → cached `ProcessMemorySummary \| null`; returns null while Show memory usage is disabled. Hydration never samples or recomputes. See `contracts/process-memory`. |

Main → renderer (push; all return an unsubscribe fn):

| Method | Channel / payload |
|--------|-------------------|
| `onMessage(cb(tabId, msg))` | `agent:message` — render-primitive `AgentMessage` (see `src/shared/types.ts`) |
| `onStream(cb(tabId, chunk))` | `agent:stream` — incremental reply text |
| `onStatus(cb(tabId, status))` | `agent:status` — busy/idle |
| `onPlan(cb(tabId, { content }))` | `agent:plan` |
| `onBackgroundTasks(cb(tabId, event))` | `agent:background-tasks` — `TaskEvent` (executionId-less) |
| `onQueue(cb(tabId, items))` | `agent:queue` — server-owned `AgentQueueItem[]` snapshot |
| `onShelfMcpStatus(cb(tabId, status))` | `agent:shelf-mcp-status` — `ShelfMcpStatus` in `src/shared/shelf-mcp.ts`; startup-only status, no credentials; see `contracts/agent-wire-protocol` |
| `onConnectionHealth(cb(tabId, health))` | `agent:connection-health` — `ConnectionHealth` from heartbeat RTT |
| `onPermissionRequest(cb(tabId, req))` | `agent:permission-request` |
| `onPickerRequest(cb(tabId, req))` | `agent:picker-request` |
| `onCapabilities(cb(tabId, caps))` | `agent:capabilities` — provider capabilities |
| `onAuthRequired(cb(tabId, provider: string))` | `agent:auth-required` |
| `onLoginPrompt(cb(tabId, prompt))` | `agent:login-prompt` — device-flow `{ provider, verificationUri, userCode, prefilledUri }` (session-level). Main also opens the URL locally |
| `onLoginDone(cb(tabId, result))` | `agent:login-done` — `{ provider, ok, cancelled?, error? }` |
| `onInitStatus(cb(tabId, status))` | `agent:init-status` |
| `onMemoryUsage(cb(summary))` | `agent:memory-usage` — complete app-wide `ProcessMemorySummary`, published on enable and every 30 seconds while Show memory usage is enabled. See `contracts/process-memory`. |

### App skill commands

`window.shelfApi.agent.skillCommands(tabId)` invokes `agent:skill-commands` for the session's provider-neutral menu snapshot. Skills changes and capabilities/init updates refresh the snapshot through the central renderer IPC binder. `agent.send` accepts an optional `commandSelection` sibling of `inputMessage`; it never accepts a renderer-owned invocation. Shapes, stale selection and execution control are specified in [skill commands](skill-commands.md).

The Finish merge-back IPC and direct worktree MCP mutation share the main merge service and repo lock. Both validate that the target ref is legal and already exists before advancing it. Direct MCP merge does not invoke renderer Finish or cleanup.

## Detached project presentation

| Channel | Direction | Contract |
|---|---|---|
| `project-window:open`, `project-window:focus` | Main renderer → Main | Project ID. Reserve a hidden top-level window or explicitly focus an attached window. |
| `project-window:boot` | Detached renderer → Main | Acknowledge the bound renderer has installed its listeners. |
| `project-window:capture`, `project-window:captured` | Main ↔ source renderer | Project ID and presentation snapshot. Main buffers Agent events during capture and restore. |
| `project-window:restore`, `project-window:ready` | Main ↔ destination renderer | Restore the snapshot and acknowledge the renderer can receive queued Agent events. |
| `project-window:return` | Owning renderer or main renderer → Main | Request a snapshot and return the project to the main window. |
| `project-window:changed` | Main → main renderer | Current detached project IDs. |
| `pty:attach` | Owning renderer → Main | Project ID, registered tab ID and dimensions. Rebind delivery, then send phase, replay bytes, the latest live shell state as a snapshot, and any recorded exit. |

Project tab operations require the current owner's top frame. Settings loads use the saved global appearance and settings updates go to both renderers. The detached preload exposes IPC only for the project-window workflow, scoped project operations, Search Everywhere and app exit acknowledgement.

## Performance Metrics

The macOS Window menu and the main workspace's BottomBar memory button open or focus the singleton Performance Metrics window. The button invokes `performance-metrics:open` from the trusted workspace main frame.

The metrics preload exposes `window.performanceMetrics`. Its main frame can invoke `performance-metrics:snapshot` with Range, Connection, Role, and App Version filters, `performance-metrics:appearance` for theme and font settings, and `performance-metrics:reset` after inline confirmation. The snapshot returns grouped latency and lifecycle data, app versions, and coarse memory samples. Main validates the sender and supported filter values. The shared types are in `src/shared/performance-metrics.ts`.


## Search Everywhere

The shared [search DTOs](../../src/shared/search-everywhere.ts) define the compact project and tab summaries. `shelfApi.searchEverywhere.report` sends a window's current runtime tabs and optional last-visited destination. Main accepts the report only from an authorized top-level frame and filters entries by current presentation ownership. `snapshot()` reads canonical project summaries, the owning windows' runtime tabs and session recents. `onChanged` signals that a new snapshot is available.

Live Agent tab summaries may include `provider`, a registered provider key, and `sessionName`, the trimmed nonblank name of the bound Agent View. Main validates both optional fields and preserves them in the snapshot from the current owner.

`jump(destination)` returns a boolean. Main routes through `onNavigate` with a request ID and the stable project and optional tab IDs. The destination's top-level frame rechecks its local project and tab before sending `confirm`. Main waits up to two seconds and rechecks window ownership before focusing a different window.

`shelfApi.searchEverywhere.onOpen(callback)` subscribes to the payload-free `search-everywhere:open` event in both Shelf renderers. macOS Edit → Search Everywhere… sends the event to the focused main or detached project window, defaulting to the main window when no Shelf work window is focused. A shortcut recognized in a focused Web guest sends the same event to the owning renderer.
