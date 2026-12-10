---
type: context
title: Projects
related:
  - architecture/projects
  - contracts/projects
  - context/keybindings-shell
---

# Projects

## projects#1 — Keep-alive views have stable project and tab identity  ·  [Decision]

**Decision:** Project visual order and right-side keep-alive view order are separate. Sidebar and persistence follow visual order; mounted terminal/agent/web views render in stable project identity order. The mounted-view tree identifies each outer project group by project id and each tab by tab id.

**Reason:** Stable sorting prevents visual reorder from moving mounted views, but it does not establish identity by itself. Tab keys inside an unkeyed nested project array are scoped to that array position; inserting or removing an earlier project changes the positional path and makes React remount otherwise unchanged tabs. An agent remount can re-run initialization, while terminal/web remounts can repaint, refit, or reload.

**Do not change casually because:** Reusing visual project order or removing the outer project identity lets unrelated project-list mutations disturb live tabs. A project-level key is required even when every tab already has its own key.

### Gotchas

- Active visibility must be computed by project id in the stable view loop. Index-based active checks are only valid in visual-order loops.
- Regressions must cover both reorder and insertion/removal before a live project. The original mounted tab node must remain the same node; checking only the resulting order misses remounts.

## projects#2 — Project identity is an opaque main-owned id  ·  [Decision]

**Decision:** Renderer project targets that cross component boundaries or outlive the current render tick use canonical `Project.id` as an opaque id. New ids are created only by the main project repository; create callers provide id-less input and wait for the returned project.

**Reason:** Project indices are visual positions that shift during reorder/delete, while caller-created ids would distribute identity rules across FolderPicker, worktree, and future entry points. Main ownership keeps uniqueness and lifecycle validation at the create boundary.

**Do not change casually because:** Storing indices in long-lived UI state can target the wrong project; letting callers mint ids creates inconsistent flows and makes worktree continuation run before durable identity exists.

### Gotchas

- Tab indices may remain scoped under a current project lookup. The risky target is the project identity, not short-lived tab position inside an already resolved project.
- Render-map indices are acceptable for display, drag math, and immediate conversion to project id.

## projects#3 — Canonical collection and renderer runtime are separate layers  ·  [Decision]

**Decision:** Main owns a deep-readonly canonical `Project[]`. Renderer stores that canonical collection separately from runtime-by-project-id and composes flat readonly `ProjectView` values. Components read flat fields and write config only by emitting intents handled by the App-owned coordinator.

**Reason:** Persisted schema compatibility, durable mutation, runtime tabs, and React reactivity have different responsibilities. Keeping them separate prevents legacy/default logic from leaking into the store while preserving tabs and active runtime state by stable id across authoritative refreshes.

**Do not change casually because:** Restoring a nested `project.config` view or letting the store/client persist directly recreates the boundary this design removes. Runtime belongs to the store; raw schema and config writes belong to main; the renderer client remains stateless and App-private.

## projects#4 — Connected-only sidebar is a non-destructive projection  ·  [Decision]

**Decision:** The connected-only Sidebar mode is transient renderer view state derived from runtime tab presence (`tabs.length > 0`). A contiguous worktree parent/child visual group uses OR semantics: one connected member keeps the whole group visible. Filtering preserves the real project order and active project id; previous/next project actions search the nearest visible real index in their direction without wrapping.

An empty connected-only list offers Show all projects when there are projects to restore. Worktree connector lines follow the displayed row order.

**Reason:** The filter should reduce Sidebar noise without changing project truth or unexpectedly switching the user's working context. Group-level visibility preserves the parent/child visual structure, while visible-only navigation keeps keyboard movement consistent with what the Sidebar shows.

**Do not change casually because:** Rendering or navigating a separately filtered array makes visual indices diverge from index-based project actions. Automatically selecting another project when the active row becomes hidden changes the right-side context as a side effect of display filtering; navigating through hidden rows defeats the filter's purpose.

### Gotchas

- Connection health is not the connectivity source for this view; a project is connected when it owns at least one runtime tab.
- An orphan worktree child remains its own visibility group. With the filter on, an adjacent orphan sharing its missing parent id can be hidden independently, so the connector must check the next visible row.
- Click, context-menu, drag/drop, and navigation targets must resolve to indices in the original visual project list.

## projects#5 — Sidebar header actions preserve terminal focus  ·  [Decision]

**Decision:** Settings, New Project, Search projects, and connected-filter buttons stay out of sequential Tab focus and prevent native focus transfer at mouse-down. Keyboard operation uses configurable shortcuts; the connected filter defaults to `mod+\`, while Split Right remains `mod+shift+\`.

**Reason:** Shelf is terminal-first: pointer activation of a header action must not move input focus away from the terminal, while shortcut actions provide the keyboard path without making one button in the header group behave differently from its peers.

**Do not change casually because:** Letting a button focus and blurring it after click still interrupts terminal focus and does not restore the prior focus owner. Loose modifier matching can also make `mod+\` trigger Split Right instead of only toggling the filter.

## projects#6 — Project documents load through a versioned canonical boundary  ·  [Decision]

**Decision:** Only the main project config persistence boundary sees raw `projects.json`. It distinguishes opaque file access from format conversion, loads legacy v0 arrays and v1–v4 envelopes into canonical v5 `Project[]`, and formats new writes as v5. Load never performs migration writes. Provider-keyed Agent metadata becomes session-keyed View records without changing existing history keys or dropping records not referenced by startup tabs.

**Reason:** Central conversion prevents parsing, defaults, provider compatibility, and schema guesses from spreading across bootstrap and consumers. Version dispatch makes unsupported future formats deterministic. Delaying write-back until a real project mutation avoids changing user files merely by opening the app.

**Do not change casually because:** Casting parsed JSON to an application type bypasses validation and can publish partial/invalid data. File I/O must not infer JSON semantics, and loader/formatter details must not cross repository or IPC boundaries.

### Gotchas

- Missing file is canonical empty; an existing empty file is malformed input.
- Unknown provider ids are compatibility data and must round-trip even when the live registry cannot execute them.
- A nonempty persisted collection becoming empty is legal, but the source document is backed up before atomic replacement. The codec supplies a sanitized copy when the source carries an SSH password.
- v0/v1 startup fields are decoder-only input. Conversion materializes a non-empty ordered tab list, interprets a non-null legacy provider as an Agent startup row regardless of the old boolean, and removes both legacy fields from the canonical object.

## projects#7 — Durable mutation, refresh, and cleanup have separate recovery semantics  ·  [Decision]

**Decision:** Main publishes a candidate project collection only after atomic persistence succeeds. Renderer mutations then query the authoritative collection and reconcile runtime by id. A pre-commit failure may retry the mutation; a post-commit refresh failure may retry only refresh. Delete session/history/storage cleanup is post-commit and uses `cleanupPending` plus `retryCleanup`.

**Reason:** Durable-first flow keeps renderer/main/disk aligned without optimistic rollback. Separating refresh prevents duplicate add/delete after a command already committed, while separating cleanup avoids claiming a durable config deletion failed merely because residual side data could not be removed.

**Do not change casually because:** Retrying a committed mutation can create duplicate projects or repeat lifecycle effects. Tearing down tabs or IndexedDB before delete commit/reconcile loses runtime state when persistence fails. Re-sending delete for cleanup conflates two different outcomes.

### Gotchas

- Retry/Cancel is user-controlled; repeated refresh failures remain refresh-only until the user cancels.
- Renderer history deletion waits for backend teardown and all tracked history writes. Clearing first lets a late flush resurrect deleted rows. Stage a durable IndexedDB cleanup request before config deletion; complete it atomically with the final history clear. Expose retry/cancel on failure and enumerate every Agent record, not only startup or live tabs; see projects#14.
- Worktree auto-connect begins only after child add returns its main-owned id and renderer reconcile completes; recheck that both parent and child still exist.
- A single renderer can have concurrent in-flight mutations. Use the repository's existing serialization with latest-base intents; do not infer that whole-project revisions or an edit-lifetime lock are necessary. See projects#13.

## projects#8 — Target uniqueness applies only to new project creation  ·  [Decision]

**Decision:** A new project cannot reuse an existing effective target, defined as connection identity plus a lexically normalized `cwd`. Local identity is local-machine scope; SSH identity is user, host, and port; WSL identity is distribution; Docker identity is container. SSH identity files and idle-shutdown policy do not affect project identity. Path normalization removes trailing `/` or `\` separators while preserving roots.

Folder Picker treats a matching selection as reopening the first matching project in current reconciled order. It activates that project and connects it only when the project has no runtime tabs. The main repository independently rejects matching targets at `add` before persistence.

**Reason:** Separate project ids otherwise create independent Shelf state for terminals and agents operating on the same configured files. Renderer preflight fulfills the user's Open Project intent without generic mutation error UX, while the repository guard covers every creation caller and preserves `add` as an unambiguous creation contract.

**Do not change casually because:** Target uniqueness is deliberately add-only and non-retroactive. Persisted load and project save/update must continue accepting existing duplicate records; they are not migrated, merged, deleted, reordered, or repaired. Returning an existing project as a successful `add` would also let creation continuations treat an old project as newly created.

### Gotchas

- Multiple legacy matches resolve to the first project in reconciled order without modifying any record.
- Target comparison is configuration-level and lexical. It does not use filesystem I/O, `realpath`, symlink resolution, case folding, `.` / `..` normalization, or connection aliases.
- The same path on distinct connection identities remains valid. A Git worktree remains distinct because its configured working directory differs.
- Worktree discovery compares children within the scanned parent, so legacy duplicate main projects can cause a discovered checkout to collide with a child under the other parent. The batch remains rejected before persistence. Its error identifies both main project names/ids and the conflicting checkout when their effective targets match; other target conflicts must not be diagnosed as duplicate main projects. The message does not authorize automatic merging, reparenting or deletion.

## projects#9 — Sidebar Project Search locates visible rows without filtering  ·  [Decision]

**Decision:** Project Search opens only from the Sidebar header's magnifying-glass button. It has no app-level shortcut and does not infer search intent from ordinary printable input. The button opens a focused input in a temporary row below the header.

Search runs after the connected-only projection and performs a case-insensitive substring match against exactly the label displayed by each visible row: project name for a main project and branch name for a worktree child. It preserves every projected row, its order, and parent/child grouping; matches are highlighted rather than filtered.

A nonempty query with zero matches offers Clear search. When the filter hides projects, Show all projects broadens the search while preserving the query. Both actions return focus to the search input. If the connected-only list is empty, its list-level message takes precedence.

The focused input owns keyboard handling. Up/Down moves a transient candidate without changing the active project, Enter activates the candidate, and Escape cancels. Pointer activation keeps the Sidebar's existing immediate-switch behavior. Cancellation restores the element focused before search when it still exists; activation never restores focus into a project the user left.

**Reason:** Explicit input focus gives search unambiguous keyboard ownership without adding a second global arbitration path across xterm, Agent inputs, webviews, overlays, and IME composition. Keeping search as location rather than filtering preserves spatial and worktree-group context and leaves the funnel as the single control that reduces the list. Separating candidate from active project prevents arrow navigation from repeatedly swapping the content pane.

**Do not change casually because:** Hidden metadata in matching can produce results whose matching text is not visible. Searching outside the connected-only projection can produce an invisible candidate. Activating on candidate movement makes cancellation ambiguous and causes avoidable Terminal, Agent, or Web view switches. A future activation shortcut requires its own product decision and keybinding compatibility review.

### Gotchas

- Search navigation must use real visual project indices rather than indices from a separately filtered collection.
- The input key handler must defer ArrowUp, ArrowDown, Enter, and Escape while IME composition is active; see `keybindings-shell#6`.
- Icon toggle and Escape restore prior focus, while activation delegates focus to the destination project's existing view lifecycle.

## projects#10 — One ordered typed list owns project startup tabs  ·  [Decision]

**Decision:** `Project.defaultTabs` is the only connect-time startup source and is always non-empty. Terminal, Web and Agent variants share one ordered list. Agent rows carry provider plus a stable session reference; same-provider Views are allowed, duplicate session references are not. `agentViews` owns provider/prefs, and the row's provider assertion must match. Project Settings preserves references while editing layout; adding an Agent or changing its provider materializes a fresh record only on Save. Cancel does not allocate data. Unknown providers remain valid stored data; retention follows references, not provider availability.

Runtime `Save to Default` preserves the actual tab variant and its kind-specific payload. Manual Agent creation always carries an explicit provider. Neither path guesses a provider or falls back to a project-level default.

**Reason:** One list directly represents what connect will open, preserves ordering across all tab kinds, and removes contradictory state between an Agent provider field, an auto-open flag, and the existing tab templates.

**Do not change casually because:** A dormant default provider, implicit connect fallback or separate saved/closed list creates a second startup authority. Embedding background-updated prefs inside the layout would recreate editor conflicts; keep View records separate and target updates by stable session, not provider.

## projects#11 — Quick Commands execute only against Terminal tabs  ·  [Decision]

**Decision:** Project Settings offers named Quick Command targets only from Terminal startup templates. Runtime execution validates both named targets and `Current tab`; it sends PTY input only to a Terminal. Agent, Web, missing, and stale targets are refused with a project-visible reason and diagnostic context. Stored stale targets are preserved rather than silently rewritten, including when a Worktree startup override removes their named tab.

**Reason:** A shell command has no defined meaning as an Agent prompt or Web action. Validating immediately before PTY input protects both current-tab changes and configuration/runtime drift while preserving user data for explicit repair.

**Do not change casually because:** UI-only filtering is insufficient: Worktree inheritance, renamed/removed tabs, and legacy configuration can still produce stale runtime targets. Execution must retain the Terminal type guard.

## projects#12 — Search activation uses the current matches when candidate state lags  ·  [Gotcha]

**Symptom:** Typing a project name and immediately pressing Enter can leave the search input open even though a matching row is highlighted.

**Root cause:** Matching rows update from the query during render, while the selected candidate ID is reset in a later effect. Enter can run between those steps with a null or stale candidate ID.

**Fix / note:** Enter resolves the candidate against the current match list and falls back to its first entry when the stored ID is absent. Arrow navigation still uses the explicit candidate state; an empty match list remains inactive. The Sidebar unit test covers null and stale IDs, and the project-search E2E covers immediate Enter after typing.

**Related:** `projects#9`, `src/renderer/components/Sidebar.tsx`, `e2e/sidebar-project-search.spec.ts`.

## projects#13 — Queue mutation meaning before reading a base; keep editor drafts independent  ·  [Decision]

**Decision:** Renderer sends named mutation intents, never complete stale Project snapshots. Main reads
the latest canonical Project inside its existing serialized write operation, compares/applies the intent,
persists, then publishes. Editor submits only changed fields with their original values; any real conflict
rejects all of that edit, but an already-satisfied value succeeds. Background updates do not reset drafts.

**Reason:** Serialization cannot repair a payload built before queueing. Prebuilt provider maps or startup
arrays still overwrite unrelated updates, and pre-queue comparison can drop the final report in A→B→A.
Read, no-op detection and nested merge must all happen at execution time. An edit-lifetime lock adds Agent
initialization and worktree coordination without being needed to preserve unrelated fields.

**Do not change casually because:** Native confirmed patches must not become effective-default snapshots.
Preference recovery conditionally removes only the expected saved value. Scan-owned metadata remains
outside editable fields. The renderer's per-project update queue includes Retry and refresh, not just
the first IPC attempt; otherwise an older failed report can overwrite a newer one on Retry. It does not
replace main's authority or block other projects.

### Gotchas

- ProjectView identity changes for runtime unread/tab updates. Initialize editor drafts by edit target,
  not that object identity. Save freezes inputs, waits for completion and preserves failed drafts.
- Refresh-only recovery must never resend a committed append or mutation. Conflict refresh supplies
  the latest values for explicit Reset Changes; a failed refresh must not offer stale values as latest.
- Completion from a closed/replaced editor must not close the new editor. Check edit generation and
  the current store target, not only a captured React closure.

## projects#14 — Retain Agent history by Default/live references, not inactivity  ·  [Decision]

**Decision:** A Default reference or live runtime retains a View's Shelf history and canonical metadata.
Closing a temporary View discards it after backend teardown and all renderer history writes settle.
Removing a Default collects a closed View after the edit commits, but preserves a live View until close.
Disconnect applies the same rule; startup collects unused records left by interrupted lifetimes. Collection
holds the per-project update queue across deletion, metadata removal and recovery. View allocation and
mounting share that queue so a newly allocated View cannot be mistaken for unused history.

**Reason:** Save to Default is the existing keep/restore action. There is no separate history catalog to
recover a closed temporary View. Keeping inaccessible records indefinitely accumulates storage; an age
limit risks deleting a still-saved View and does not express user intent.

**Do not change casually because:** Clear history before forgetting the canonical record; a failed clear
must retain ownership for retry. Project deletion is commit-first, so a durable IndexedDB pending-cleanup
entry is staged before config removal and completed atomically with history deletion. Startup cancels a
stale deletion request if any surviving Project owns its session. Unknown history is not guessed at or
swept. These operations affect Shelf UI history/metadata only, not provider-native files or target context GC.

### Gotchas

- Removing a runtime tab is not evidence that its writes have finished. Await already-running saves as
  well as its final flush; stop deferred timers even when closing during active execution. Failed teardown
  blocks collection for that session until restart. Collection failures are logged and shown with retry/cancel.
- Normal in-View Clear History must not remove a pending Project deletion request. Only explicit cleanup
  completion removes that request; otherwise an intervening Clear History can lose post-delete retry ownership.


## projects#15 — Parent removal includes registered children in one durable mutation  ·  [Decision]

**Decision:** Removing a parent removes its registered descendants in the same config write.
Confirmation lists child projects and the Shelf data being removed. Main performs cleanup for
all members after commit and retains failed members for retry through the requested project ID.
Renderer holds the affected mutation queues, stages every member's Agent history cleanup and
waits for teardown before clearing history. The confirmed ID set is rechecked at main's serialized
mutation boundary; changed membership requires the user to cancel and review again.

**Reason:** Deleting only the parent leaves children pointing to an absent owner. Their existing
target registrations then block discovery from another main project. Sequential config deletions
can leave the same partial state if persistence fails midway.

**Do not change casually because:** Shelf registration removal does not authorize deleting Git
worktrees, branches or working directories. Parent removal preserves them. Removing a single
child preserves its parent and siblings. Already-orphaned records require explicit recovery;
this invariant must not become a startup deletion sweep or automatic reparenting rule.

## projects#16 — Project Edit checkbox labels use their field width  ·  [Gotcha]

**Symptom:** The Autopilot permission label wraps while horizontal space remains in Project Edit.

**Root cause:** Combining `settings-label` and `settings-checkbox` inherits the shared form label's
fixed 140px width inside a column field. The checkbox text therefore cannot use the field's remaining width.

**Fix / note:** Direct checkbox labels in `project-edit-field` use automatic width, allowing column
stretch and natural wrapping. This also covers Long-term worktree. Keep the override local so shared
Settings form columns retain their width; do not use `nowrap`. `e2e/project-edit-layout.spec.ts`
checks both labels at normal and narrow viewport widths, text/hint containment and shared Settings.

## projects#17 — Project list reflects the runtime state of each project's Agent Views  ·  [Decision]

Parent and worktree rows are 40px tall. A 4px rail sits at the left edge with 2px of clearance at each end, so the labels align independently of Agent activity. Open projects, including Terminal-only projects, use the normal text color. Disconnected projects use the theme's muted color, with `#8792b6` in Tokyo Night. Worktree labels retain their indent and end with a pin when marked long-term.

Ready Agent Views contribute Running or Idle according to their execution flag. The rail is yellow for Running, green for Idle, and split into equal yellow and green halves from top to bottom for Mixed. Multiple contributing Views show their total, or idle count over total for Mixed. Widths of 185px and below hide the count. Hover over the rail or focus the row to read the contributing View labels and states.

Slow, Unstable and Lost pair a trailing plug with a matching gradient that fades toward the left. Lost hides the rail and count until the project's connection health recovers.

Each row's activity component subscribes only to its own Agent tab IDs. The snapshot contains only readiness and execution state, so streamed output can change in the Agent store without rendering the sidebar or the activity component.

## projects#18 — New Project shares one folder target across mouse and keyboard · [Decision]

New Project opens in Local browsing. The connection selector stays visible while Local, SSH, Docker, and WSL switch between directory browsing and the necessary setup. For a valid configured Local starting path, its first directory result supplies the initial view.

Entering a folder sets the current folder as the selection target. Clicking or filtering to a child changes the target. The footer displays that path and offers one confirmation button. It reads Open when the target is already registered and Select otherwise. Platform-modified Enter confirms the same target. Ordinary Enter opens a highlighted child, navigates an entered path, or confirms the current folder. An empty match set awaits a query edit or clear.

SSH setup passes a password only to the establish call and clears it after success and when leaving or replacing the target. Recent server history stores the target settings used in a successful password or key/alias attempt. Authentication and transport validation occur in the form before browsing. The connection-test result belongs to the current form entries. A connected recent server moves focus to Browse Folders, and a disconnected one moves focus to Password.

## projects#19 — 主視窗維持單一 HTML Renderer，不再使用多 WebContentsView 疊層  ·  [Decision]

**Decision:** Shelf 主視窗的目標架構為單一 HTML／React renderer。禁止再在主視窗內新增或擴充多層 `WebContentsView`（包含專案區與原生 Modal 浮層）；現存的 `project-windows` 與原生 `shelf-modal` `WebContentsView` 管線為過渡實作，後續依序收回至主視窗單一 DOM。若需要獨立專案視窗（Detach），採用獨立頂層 `BrowserWindow` 搭配共用 Main PTY／`agent-server` 後端重新渲染（接受終端機歷史清空與 Web Tab 重載提示），不再在主視窗內疊放可搬移的原生 `WebContentsView`。

**Reason:** 在主視窗疊放原生 `WebContentsView` 會迫使 OS 合成層壓過 Shell DOM，連帶讓所有 Modal、焦點還原、scrim 與快捷鍵都必須跨程序同步；同時每次連線新專案、啟動背景 Autopilot worker 或點擊 Settings／Edit Project 都要冷啟動新的沙盒 Chromium Renderer 程序並重載 `app.asar`，在主機高負載或企業防毒即時掃描下容易撞上啟動超時（`did not become ready`）。單一 HTML 主視窗能保持所有 UI 與 Modal 即時回應，並省去超過兩千行的跨視圖基礎設施稅。

**Do not change casually because:** 為了追求少數情境下的「無縫搬移零重繪 Detach」而重新引入多 `WebContentsView`，會再次把主視窗所有彈窗、焦點與點擊即時性綁上原生合成層限制與冷啟動風險。任何多視窗需求都應維持頂層 `BrowserWindow` 邊界，不得污染主視窗的單一 DOM。
