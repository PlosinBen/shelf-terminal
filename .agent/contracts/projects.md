---
type: contract
title: Projects
related:
  - architecture/projects
  - context/projects
  - context/worktree
  - contracts/persistence-formats
---

# Projects

Project contracts cover the canonical domain model, main repository operations, renderer composition, and project-level intents. Authoritative domain types are defined in `src/shared/projects.ts`.

## Canonical model

```ts
interface Project {
  readonly id: ProjectId;
  readonly name: string;
  readonly cwd: string;
  readonly connection: ReadonlyDeep<Connection>;
  readonly maxTabs: number;
  readonly initScript: string | null;
  readonly envPlain: Readonly<Record<string, string>>;
  readonly defaultTabs: readonly ReadonlyDeep<TabTemplate>[];
  readonly quickCommands: readonly ReadonlyDeep<QuickCommand>[];
  readonly featureNoteDir: string | null;
  readonly longTermWorktree?: boolean;
  readonly autopilotCreateWorktrees?: boolean;
  readonly parentProjectId: ProjectId | null;
  readonly worktreeBranch: string | null;
  readonly baseBranch: string | null;
  readonly worktreeState?: WorktreeState | null;
  readonly agentViews: Readonly<Record<string, ReadonlyDeep<AgentViewConfig>>>;
}
```

`AgentViewConfig` contains `provider`, `prefs`, and optional `name`, `role`, `appPreferenceKeys`, `workerFallback` and `pendingWorktreePrefs: WorktreePrefs`, keyed by stable Shelf session id. `ProjectCreateInput` excludes `id` and `agentViews`. Main allocates records for Agent startup drafts. Project and new session ids are main-owned.

`worktreeState` is scan-owned metadata defined in `src/shared/worktree.ts`: `{ availability: 'valid' | 'missing', identity: { checkoutPath, gitDir, commonDir } | null }`. Omitted legacy data or null means unscanned, not missing. Preserve the last identity on absence. Existing scanned branch/state metadata survives stale ordinary project saves; reconciliation is its writer. Renderer runtime `folderInvalid`, tabs and scan warning/busy state are not persisted here.

Unknown provider ids remain valid stored data. Runtime resolves them through the live provider registry; the codec preserves records even when no startup tab references them.

The renderer limits new tabs in projects and worktrees using the current General Settings value (`defaultMaxTabs`). Saving a lower limit preserves open tabs and blocks further additions while the count is at or above the limit. The persistence codec still requires the legacy project `maxTabs` field for compatibility.

`defaultTabs` is the sole connect-time startup source. Its non-empty ordered list contains Terminal, Web, and Agent templates. Canonical Agent rows include `provider` and `sessionId`; the provider must match `agentViews[sessionId]`. Multiple rows may use the same provider, but not the same session. Create/editor drafts may omit sessionId; main materializes a fresh record atomically. Changing a row's provider creates a fresh session, never reuses incompatible context. Connect creates valid templates in order without an implicit fallback. New-project creation materializes one plain Terminal only when the field is omitted.

Main uses the supplied name when creating an Agent View. For an unnamed View, it tries the provider label first, then appends the lowest available suffix starting at 2. Allocation uses the project's saved View and startup names plus current open tab labels supplied with the mutation. A blank new Agent startup draft requests automatic naming. Main stores the name on the View and copies it to any new startup row. Mounting uses the startup row's name when present, then the View name, then the provider label for legacy records. Existing names may repeat. Allocation leaves existing records intact.

Worktree creation independently selects an optional Agent provider and Terminal (enabled by default). Child `defaultTabs` contains exactly that selection, Agent first when both are selected. Main allocates fresh Agent identity. Dialog Create supplies a single-use `worktreeAgentSnapshotId` bound to the parent and originating web contents. Main captures the canonical source prefs before Git creation and retains the snapshot for a save retry until the project commits or Create ends. An omitted model or effort inherits the source field, `null` clears it to the provider default, and a string becomes a pending selection. Pending selections survive reload and are promoted atomically into `prefs` only when the child provider confirms them. Recovery clears only the exact rejected value. Reports received while pending cannot overwrite the selection. Confirmation is internal to main.

Automatic worktree creation uses create-only `worktreeAgentSourceSessionId` and reads the same-provider source at repository add. Both paths copy preferences with a fresh View, leaving the source identity, runtime tabs and conversation context in the parent. An empty initial view selection is rejected before Git creation. Worktree discovery still starts with one Terminal.

## Main repository

Authoritative source: `src/main/projects/projects-repository.ts`.

```ts
interface MainProjectsRepository {
  getAll(): readonly Project[];
  get(projectId: ProjectId): Project | null;
  add(input: ProjectCreateInput, snapshot?: AgentViewConfig): Promise<Project>;
  save(project: Project): Promise<void>;
  mutate(projectId: ProjectId, mutation: ProjectMutation): Promise<ProjectMutationResult>;
  delete(projectId: ProjectId, expectedProjectIds?: readonly ProjectId[]): Promise<ProjectDeleteResult>;
  retryCleanup(projectId: ProjectId): Promise<ProjectDeleteResult>;
  reorder(sourceId: ProjectId, targetId: ProjectId): Promise<void>;
}

interface ProjectDeleteResult {
  readonly cleanupPending: boolean;
  readonly leftover?: {
    readonly targetPath: string;
    readonly reason: string;
  };
}
```

`reconcileWorktrees(baseline, updates, additions, isCurrent?, stagedOrphans?)` is an internal main-repository batch operation returning the committed collection or null for a stale baseline. It serializes with add/save/delete/reorder, merges only scan metadata into current projects, inherits current parent setup for additions, and persists once before publication. Its baseline compares topology rather than mutable preferences/session ids. It is not a renderer-supplied replace-all operation.

The repository is exposed only after synchronous bootstrap loading succeeds. It has no public `load`, `replaceAll`, raw file, or persisted-document operation.

`mutate` is the renderer update boundary. It serializes base lookup, comparison, merge and persistence
with other repository writes. `save(Project)` is a main-only low-level operation, not an IPC entry.
Missing mutation targets and unavailable worktrees reject; no successful missing-target fallback is allowed.
Editor conflicts return `{ ok: false, conflicts }` without committing any submitted field.

Reordering a parent moves its whole group to the target group's position. Reordering a child moves only that child to a sibling's position under the same parent. A child dropped on a parent or another group, a self-drop, and a parent dropped on its own child are successful no-ops. Identical saves and missing deletes also succeed as no-ops. Missing save and stale reorder do not guess replacement targets and leave diagnostic context. A rejected mutation means config was not committed. `delete()` resolves with `cleanupPending: true` when config committed but project-session teardown or target-history cleanup remains; `leftover` identifies the target path and reason. Retry uses the current-process cleanup snapshot through `retryCleanup`, never a second delete or a durable tombstone.

`add()` rejects before persistence when another canonical project has the same effective target. Persisted load and `save()` do not enforce this uniqueness rule, so existing duplicate records remain valid.

Parent deletion removes the parent and its registered descendants in one atomic config write.
Removing a child preserves its parent and siblings. `expectedProjectIds`, when provided, must
match the current removal set inside the serialized mutation; a mismatch rejects before commit.
Renderer supplies the confirmed set and holds each affected project's mutation queue while
staging history and deleting. Confirmation lists affected children and Shelf data cleanup;
parent removal does not delete Git worktrees, branches or working directories. Cleanup attempts
every removed member; `retryCleanup(parentId)` retries only unfinished members, and `leftover`
reports one current target failure while all failures are logged. Existing orphan records are
preserved on load. Connect and Rescan run the same scan. After verifying a Git snapshot, main returns the orphan IDs before any write. Renderer lists all projects whose registered
parent is absent, obtains confirmation, stages their Agent history, and submits the sorted IDs
and session ownership. Main rechecks this scope, validates the remaining scan, and persists
removals, updates and fresh discoveries together. Post-commit cleanup uses each old project ID;
retrying cleanup does not save the config again.

Before Project deletion, renderer stages an IndexedDB pending-cleanup entry for every Agent record
in every removed project. After durable config deletion, it waits for backend teardown and renderer history writes, then clears history and its pending entry atomically. Retry/Cancel is available; cancelled/failed clears retain durable retry inventory for startup. Main target/storage cleanup retains its separate retry result.

Closing/disconnecting collects a View only when neither Default nor runtime references it. Removing a Default collects an already-closed View after successful save; a still-live View remains until close. Startup applies the same rule to unused canonical records. Collection clears history before forgetting metadata, runs within the per-project update queue, and does not scan unknown history or delete provider-native files. Referenced unknown-provider records remain retained.

Effective target comparison is defined by `src/shared/project-target.ts`:

```ts
interface ProjectTarget {
  readonly connection: Connection;
  readonly cwd: string;
}

projectTargetKey(target: ProjectTarget): string
sameProjectTarget(first: ProjectTarget, second: ProjectTarget): boolean
```

The key contains normalized `cwd` plus local scope, SSH user/host/port, WSL distribution, or Docker container. SSH `identityFile` and `idleShutdownMinutes` are excluded. Omitted SSH user and port remain distinct from explicit values. Path normalization removes trailing `/` and `\` while preserving roots; it performs no filesystem canonicalization.

## Project operation bridge

Authoritative channels: `src/shared/ipc-channels.ts`; bridge: `src/main/preload.ts`; renderer adapter: `src/renderer/projects-repository-client.ts`.

```ts
project.getAll(): Promise<readonly Project[]>
project.add(input: ProjectCreateInput): Promise<Project>
project.update(projectId: ProjectId, mutation: ProjectMutation): Promise<ProjectMutationResult>
project.delete(projectId: ProjectId, expectedProjectIds?: readonly ProjectId[]): Promise<ProjectDeleteResult>
project.retryCleanup(projectId: ProjectId): Promise<ProjectDeleteResult>
project.reorder(sourceId: ProjectId, targetId: ProjectId): Promise<void>
project.validateDirs(): Promise<ProjectId[]>
```

`validateDirs` takes no renderer collection. Main resolves the current projects from its repository. Worktree operations remain project-scoped services and never accept a persisted document or whole canonical collection.

## Project update mutations

Authoritative types/constants: `src/shared/project-mutations.ts`. Tags are defined by `PROJECT_MUTATION`.

| Kind | Payload | Main behavior |
|---|---|---|
| `EDIT` | `{ edits: [{ field, before, value }], openTabNames? }` | Only fields in `PROJECT_EDIT_FIELDS`; reject the entire edit if any latest field differs from both `before` and `value`. Already-satisfied values succeed. Duplicate/unknown fields reject. New Agent startup entries use the open names when allocating a name. |
| `CONFIRM_WORKTREE_PREFS` | `{ sessionId, prefs, applied?, fallback? }` | Main records confirmed worktree preferences for that View during initialization. |
| `AGENT_REPORT` | `{ sessionId, report }` | Merge confirmed/reported prefs into that existing View only; empty confirmed patches do not pin defaults. |
| `CREATE_AGENT_VIEW` | `{ provider, openTabNames? }` | Allocate a fresh session with its assigned name and empty prefs; return `{ ok: true, sessionId }` after persistence. Does not append a Default. |
| `FORGET_AGENT_VIEW` | `{ sessionId }` | Forget collected metadata after history clear; reject a latest Default reference, and succeed idempotently when already absent. This local cleanup remains permitted for unavailable worktrees. App must first establish no live runtime reference and settled teardown. |
| `APPEND_DEFAULT_TAB` | `{ tab }` | Append to latest list; Agent references must match an existing View. Same session already present is a no-op; same provider is allowed. |
| `CLEAR_AGENT_PREF` | `{ sessionId, key, savedValue }` | Delete only that View's matching saved value; preserve other Views and newer values. |

```ts
type ProjectMutationResult = { ok: true; sessionId?: string } | { ok: false; conflicts: readonly ProjectEditField[] };
```

Project Edit captures a baseline on opening and submits only changed fields. Background view refreshes
do not reset its draft. Save freezes the form until completion, closes only after mutation and refresh
succeed, and preserves the draft on error/conflict. A conflict refreshes saved values before offering
explicit Reset Changes; no automatic overwrite or draft replacement occurs. Child feature-note bindings
remain read-only at both editor and main boundaries. There is no edit-lifetime config lock.

Save validates Environment Variables and Quick Commands before submitting any edits. An invalid
field keeps the whole draft open, shows a field-specific reason, and moves focus to the first
invalid field. Env names are trimmed before syntax, reserved-name and duplicate checks. Empty
env values are valid with a name, and named rows preserve their values verbatim. Quick Commands
require both a label and command with non-whitespace text and preserve their original text and
target. Save skips env rows with both inputs empty and command rows with both inputs empty and
`Current tab` selected.

## Renderer project view

Authoritative source: `src/renderer/store-projects.ts`.

```ts
interface ProjectRuntimeState {
  tabs: Tab[];
  activeTabIndex: number;
  splitTabId: string | null;
  folderInvalid: boolean;
}

type ProjectView = Project & ProjectRuntimeState;
```

Store snapshots expose deep-readonly flat project views. There is no `config` property. `activeProjectIndex` and `editingProjectIndex` are derived compatibility values; long-lived targets use ids. `listStableProjectViews()` returns mounted-view order and never changes visual project order.

## Project-level intents

Authoritative source: `src/renderer/events/bus.ts`.

```ts
emitAddProject           // (input: ProjectCreateInput, onSettled?, keepParentFocus?: boolean)
Events.OPEN_EXISTING_PROJECT // (projectId: ProjectId)
emitUpdateProject        // (projectId: ProjectId, mutation: ProjectMutation, onSettled?)
Events.REORDER_PROJECTS  // (sourceId: ProjectId, targetId: ProjectId)
Events.REMOVE_PROJECT    // (projectId: ProjectId)
emitCloseTab             // (projectId: string, tabIndex: number)
Events.NEW_TAB           // (projectId: ProjectId)
Events.CONNECT_PROJECT   // (projectId: ProjectId)
Events.DISCONNECT_PROJECT // (projectId: ProjectId)
Events.TOGGLE_SPLIT      // (projectId: ProjectId)
Events.CREATE_WORKTREE   // (projectId: ProjectId, prefill?)
Events.WORKTREE_CLOSE    // (projectId: ProjectId, kind)
Events.NEW_AGENT_TAB     // (projectId: ProjectId, provider: AgentProvider)
Events.NEW_WEB_TAB       // (projectId: ProjectId, url?)
```

Components emit these intents. The App-side coordinator is the only renderer owner of the project repository client. Tab indices are allowed only when scoped under an explicit current project id.

When changing the arguments of a renderer bus event, adding a producer, or correcting a producer/subscriber mismatch, use a shared argument type for both ends. The [renderer bus helpers](../../src/renderer/events/bus.ts) for closing tabs and adding or updating projects show how to preserve the event name, callback behavior and subscription cleanup.

TabBar sends both close actions through `emitCloseTab`. App subscribes through `onCloseTab` and uses the returned unsubscribe function during effect cleanup. Both helpers share the same argument tuple and use the existing `close-tab` event on the renderer bus.

`emitUpdateProject` and `onUpdateProject` share the argument tuple on the `update-project` bus event.
App uses the returned unsubscribe function during effect cleanup. The optional callback receives
`ProjectMutationResult` or `{ ok: false, error: string }` after recovery cancellation. App queues
updates per project through their retry/refresh lifecycle so an older
failed report cannot retry after a newer report. Saved-pref recovery shares this order; other projects
are not held by that renderer queue. Main remains the authority for latest-base mutation correctness.

Folder Picker emits `OPEN_EXISTING_PROJECT` for the first effective-target match in current reconciled order and otherwise calls `emitAddProject(input)`. The open-existing handler validates the id, activates the project, and emits `CONNECT_PROJECT` only when `tabs.length === 0`.

WorktreeDialog calls `emitAddProject(input, onSettled, keepParentFocus)` and waits for persistence before starting handoff or auto-connect. App subscribes through `onAddProject`. The helpers share the renderer argument tuple on the existing `add-project` bus event. App sends `{ ok: false, error }` when creation recovery is cancelled. On success, App activates the new project unless `keepParentFocus` is true, then sends `{ ok: true, project }`.

New Project opens directly into Local browsing. Switching to SSH, Docker, or WSL opens a compact setup form. WSL and Docker select the first discovered target by default and require a valid target before browsing. The picker keeps non-secret setup drafts across connection switches and Change. Leaving setup discards pending discovery and test replies.

SSH requires Host and accepts optional User, Port, Identity file, and transient Password. Port accepts digits and must be in 1–65535 when supplied. Test Connection stays on the form and anchors its result and copy action above the button. Form edits and recent-server selection invalidate that result. Connect & Browse validates the link before opening the folder list. Windows requires noninteractive authentication for both actions. When that authentication is denied for an existing project, the app can still open its configured Web startup tabs independently and reports skipped remote startup tabs.

Folder browsing uses editable search input, clickable ancestors, and an initially unhighlighted list. Absolute paths and current-home paths entered in the search field navigate on Enter. Win32 Local also recognizes drive and UNC paths. Select/Open and platform-modified Enter confirm the highlighted child or current directory. An unmatched query has no confirmable target. Registered targets show Added in the list. The first Escape clears an active query, and the next dismisses the picker.

Manual Agent creation uses the required-provider `emitNewAgentTab` / `onNewAgentTab` wrappers. The App boundary validates the value against the live registry and refuses missing or invalid input with diagnostic context; it never resolves a provider from project configuration.

## Runtime tab defaults and Quick Commands

`Save to Default` retains label/color and the actual variant: Terminal command, Web URL, or Agent provider plus stable sessionId. It does not copy prefs or allocate a replacement session. Same-session duplicates cannot append or mutate the existing entry. Closing a runtime View does not remove its Default reference; a Default or live runtime reference retains its record/history. Removing a Default in Project Settings does not close a live tab. With neither reference remaining, collection waits for teardown and history writers, clears owned history, then forgets metadata as described above.

Manual Agent creation persists a fresh empty-prefs record, refreshes, and then mounts its runtime tab. It never infers settings from another same-provider View. Main initialization validates Project target, provider/session ownership and exclusive live mounting. Per-exec initialization reads that View's latest prefs.

Quick Command named targets are offered only from Terminal templates. Execution resolves `Current tab` or the first matching named runtime tab and sends PTY input only when that tab is Terminal. Agent, Web, missing, and stale targets are refused before IPC with a project-visible explanation and diagnostic context; stored stale targets remain intact for explicit user repair.

When the active project is editable and has no Quick Commands, the picker offers Edit Project and opens the editor for that project's ID. Tab and Shift+Tab move between the filter and Edit Project. An unavailable worktree shows the empty message without the edit action. If configured commands do not match the filter, the picker shows No matching commands. Project Edit initially focuses Name.

The latest project notice replaces the previous one. Worktree merge completion uses success styling. Quick Command refusal and incomplete Agent history cleanup use warning styling. The notice expires after six seconds. Hover and keyboard focus within the visible banner pause the countdown, which resumes with the remaining time after both leave. The dismiss button clears it immediately.

## Feature-note directory binding

Canonical field: `Project.featureNoteDir`.

`null` disables worktree feature-note listing, migration, Finish note preflight, and Abandon note-discard confirmation. A configured value is a normalized repo-relative POSIX directory. Main projects may edit or clear it; child projects expose their copied snapshot as read-only and do not follow later parent edits.

## Automatic worktree creation

The main project's `autopilotCreateWorktrees` setting is editable in Project Edit before or during Autopilot. Absence means off. All eligible parent Agent Views in that project use the current value when creating a first or later worker checkout through Autopilot. Worktree children do not inherit this setting.

## Long-term worktrees

The optional child-only boolean `longTermWorktree` defaults to off when absent. A protected child can be merged through Finish. Direct removal requires clearing the flag, including when the checkout is missing. Parent removal still includes every registered descendant in its Shelf cleanup.

## Project windows

A connected project owns one live renderer hosted by a main-process `WebContentsView`. Opening the first tab from the disconnected project's Add Tab menu also starts this runtime with just the requested tab. The main window owns sidebar selection, canonical project mutations, and app-level overlays. Its runtime projection carries tab IDs, labels, kinds, unread flags, selected index, split identity, Agent activity, and connection health. The projection supports the sidebar. The project renderer owns the live tab components and their data subscriptions.

A detached `BaseWindow` and the main window can each host the same project view at different times. Moving the view changes its parent and bounds without loading the project renderer again. Closing a detached window returns the view before the empty container closes. Disconnect uses the existing Agent close gate and project teardown. App exit waits for the shell and project renderers that are ready to receive commands to acknowledge the same history-save request. A project still loading has received no tab-opening command. Commands awaiting its readiness stop if exit starts first.

Main binds project IPC to a registered renderer and main frame. PTY and Agent commands also check the sender against the tab owner. Output routing follows that owner across container changes. The tab identifier has the form `tab-<UUID>` so concurrent project renderers can allocate IDs independently.

Project renderer startup waits up to 30 seconds for navigation to resolve and for `PROJECT_WINDOW_READY` from the registered runtime's main frame. Main disables background throttling during that wait so a hidden worker can start, then restores throttling if the renderer still exists. Test runs can shorten the wait with `SHELF_E2E_PROJECT_STARTUP_TIMEOUT_MS`. A failed attempt emits one `[project-window] Project renderer startup failed` error summary, removes the failed view from the shell, closes its contents, and disposes its runtime so a retry can start with a fresh view. `mainFrameLoad` records observed load state (`pending`, `finished`, or `failed`), and `ready: missing` means main accepted no matching READY for that runtime by the time the attempt failed. Optional `didFailLoad`, `preloadError`, and `renderProcessGone` fields record observed signals using error codes, a restricted preload error name, or the process exit reason and code. Full URLs, preload paths, and raw error text stay out of the summary.

A successful attempt emits one `[WARN][project-window] Project renderer startup slow` summary when `elapsedMs` reaches 5,000. Both summaries include `projectId`, `webContentsId`, `elapsedMs`, the runtime's `visible` flag, the `liveRuntimes` count, and the one-minute host load average `loadAvg1m` rounded to two decimal places. Context is sampled when the attempt finishes. The failure summary also reports `failure` as `timeout` or `load-rejected`.

Milestones record the first observation in integer milliseconds since the startup wait began. `didStartLoadingMs`, `domReadyMs`, and `didFinishLoadMs` track Chromium navigation. `settingsLoadedMs` marks the main process receiving the first `SETTINGS_LOAD` request from the Project main frame, which shows renderer settings initialization reached IPC. `readyMs` marks the first accepted `PROJECT_WINDOW_READY` from the Project main frame after the renderer mounts. Unobserved milestones are omitted.

Optional `consoleSignals` contains the first five startup console warnings or errors, each with `level`, `line`, and a `message` summary of at most 160 characters. The summary uses the first line and replaces it with `[redacted]` if it contains a possible path or URL. It omits the console source URL, remaining lines, and raw error details.

When the shell selects a disconnected project, the hidden project window slot still sends a null layout so main hides the previous inline view. The shell tab bar starts at the top of the project area, and the Connect prompt fills the space below it. A connect request replaces that prompt with a Connecting status during SSH preflight and renderer startup. The shell suppresses duplicate connect requests for the same project and clears the status when connected tabs arrive or the attempt settles.

When the shell opens a linked Web page, stages a Notes draft, or forwards a worktree error, main routes the request to the owning project. A worktree error also requires an Agent tab bound to that project renderer. Skills catalog invalidation and memory summaries reach the shell and live project renderers. Delegation updates reach the participating project renderers and the shell.

The Command Picker renders inside the project renderer at its current native bounds. The shell's Project actions menu fits inside the sidebar because the adjacent project view composites above the shell DOM. Both keep the inline project view visible in its slot. Shell dialogs can cover that slot while the project renderer retains its selected pane and DOM focus. Closing the dialog restores focus to the inline view.

On macOS, the main window remembers which visible inline Project WebContents had focus before deactivation. When Electron gives the Shell focus during reactivation, main restores the remembered Project if its view is still selected, visible, and available to receive input. Shell controls and modal surfaces retain their own focus. A Shelf modal reserves this focus while its renderer is loading as well as while it is visible. The Project renderer keeps the focused DOM control, including the pane and caret.

Stop delegation uses the shared modal's transparent native view over the Shell's entire content area. Project views stay visible at their current bounds beneath it. Main passes the current theme and interface font to the popup renderer at open time. Main accepts the confirmation request from the Shell's main frame and the answer from the modal's main frame. The Shell applies the answer to the delegation ID captured from the selected worker row.

`maxProjectWindows` is a positive integer with a default of 3. Main counts the detached containers at creation. A save applies the new limit immediately. Decreasing the limit leaves existing containers open and blocks further pop-outs while the count meets or exceeds the new value.

The production regression entry is [project-window.spec.ts](../../e2e/project-window.spec.ts). It uses isolated Electron profiles, loopback Web content, a local shell and the fake Agent backend. Native window behavior on Windows and Linux requires verification on those desktops.
