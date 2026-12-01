---
type: context
title: Worktree Lifecycle
related:
  - architecture/worktree
  - contracts/app-tool-bridge
  - contracts/ipc-channels
  - context/agent-providers
---

# Worktree Lifecycle

## worktree#1 — Lifecycle proposals are side-effect free; user clicks commit  ·  [Decision]

**Decision:** Agents may propose creating or finishing a worktree through `propose_worktree_create` and `propose_worktree_finish`. The tools only open the prefilled dialog or Finish gate; the user performs the actual Create or Finish click. Abandon remains UI-only. Direct merge without cleanup uses the separate mutation tool in worktree#23.

**Reason:** Creating a worktree and merging or removing one changes git state. Splitting proposal from commit lets an agent remove hand-off friction without creating orphaned worktrees or merging unexpectedly.

**Do not change casually because:** Proposal tools promise no Git mutation. Keep them non-mutating; direct merge has its own explicitly mutating contract and does not authorize teardown.

## worktree#2 — Finish proposals are valid only for a child project  ·  [Decision]

**Decision:** `propose_worktree_finish` checks the caller project for `parentProjectId` before sending renderer IPC. A main-project call returns an explanatory error to the agent; the Finish gate retains its child-only guard as a backstop.

**Reason:** The bridge exists for every project, while only a child has a worktree to finish. Failing at the operation boundary gives the caller actionable feedback instead of silently opening nothing.

**Do not change casually because:** Moving this check only into the renderer makes an invalid agent call look successful and hides the error from the actor that can correct it.

## worktree#3 — New child sessions copy same-provider preferences  ·  [Decision]

**Decision:** New Worktree independently selects an Agent provider (default none) and Terminal (default enabled). Child tabs follow that selection, with fresh Agent identity. A same-provider View supplies a creation-time prefs snapshot. MCP proposals prefer the trusted caller View; manual creation prefers the parent's active Agent View. If neither matches, a sole matching saved View is selected. Multiple matches require an explicit source selection. The dialog can inherit, clear, or select model and effort for this Create. Other saved preferences come from the source when present. Parent and child settings evolve independently. The child starts with its own conversation, restore context and temporary grants.

**Reason:** A worktree continues the same work in an isolated checkout, so resetting chosen settings creates unexpected behavior and permission failures. Fresh session identity does not require empty preferences. Source selection resolves multiple same-provider Views without guessing or applying one provider's settings to another.

**Do not change casually because:** Source identity comes from trusted transport or user selection, never model arguments. Keep provider compatibility validation and fresh identities; do not copy whole Agent records, create live preference links, or make ordinary new-Agent creation inherit settings. Environment, init script, Quick Commands and note binding retain their independent inheritance rules.

## worktree#4 — Finish is fast-forward-only and recovery rebases the feature  ·  [Decision]

**Decision:** Finish advances the selected target only by fast-forward. If the target has moved and the feature is no longer fast-forwardable, the error instructs the agent to rebase the feature worktree onto the target, resolve conflicts there, re-verify, and retry Finish.

**Reason:** The target history stays linear without squashing away task-sized feature commits. Rebase is explicit work in the feature checkout, not an automatic side effect of clicking Finish, so conflicts remain visible and recoverable in the place where the agent can fix and test them.

**Do not change casually because:** Merging the target into the feature makes that synchronization merge permanent after the eventual fast-forward. Auto-rebasing inside Finish can leave the worktree half-rebased from a UI close action.

## worktree#5 — Finish requires default-status clean feature state, then teardown is non-force  ·  [Decision]

**Decision:** Before any target ref movement, Finish checks the feature worktree with default `git status --porcelain`. Any tracked/staged/deleted/renamed change or untracked non-ignored file blocks merge-back with a `feature-dirty` result. Ignored files do not block merge-back. Full Finish separately checks configured notes before merge (worktree#16). Teardown uses non-force `git worktree remove`; this is not a guarantee that ignored files survive removal.

**Reason:** The hard merge gate should match the user's ordinary status list: if normal `git status` has something to resolve, Finish must not advance the target. Ignored files are often caches or logs. Blocking every ignored file would prevent ordinary cleanup; configured feature notes need their own preflight because Git status excludes them.

**Do not change casually because:** Moving refs while default status is dirty can make the UI proceed into cleanup even though user work is not represented by the committed feature tip. Adding `--force` to teardown bypasses Git protections for dirty working trees.

## worktree#6 — Abandon note handling  ·  [Decision]

**Superseded by worktree#22.**

## worktree#7 — Finish completion is project UI with an explicit cleanup outcome  ·  [Decision]

**Decision:** For full Finish, after note preflight, merge-back, worktree removal, and branch deletion all succeed, the renderer removes the child project, focuses the parent by project identity, and shows a dismissible parent project banner: `Merged <feature> → <target> and closed the worktree`. Merge-only completion retains current focus and sets a child project banner: `Merged <feature> → <target>`. The completion event explicitly reports whether the worktree was removed; the central handler uses that outcome for cleanup, focus, and notification routing.

**Reason:** Worktree integration is a project-level lifecycle event. Its result belongs to the project that remains after the selected operation, independent of whether that project shows Terminal, Web, or Agent. A completion notification must not pollute an agent transcript or create an agent tab just to acknowledge a UI transaction.

**Do not change casually because:** Announcing success before the entire close sequence finishes creates false completion after partial teardown failures. Routing completion into an agent timeline couples project lifecycle state to a provider session that may not exist or may not be the right audience.

## worktree#8 — Create may carry multiple feature notes, migrated as one batch  ·  [Decision]

**Decision:** When a main project configures `featureNoteDir`, the New Worktree dialog lists its direct `*.md` children except reserved `index.md` and lets the user select zero or more canonical repo-relative paths. Create-time migration accepts those paths as one batch. It copies and verifies every selected note into the child checkout before deleting any base copy; if a copy/verify step fails, base notes stay intact and any child-side copies already made are removed.

**Reason:** A single worktree can intentionally carry several small feature notes. Create migration must verify the entire batch before deleting base copies, so a later copy failure and child rollback cannot lose an earlier note.

**Do not change casually because:** Feature notes are often gitignored transient working memory. Batch create migration must preserve all-or-nothing semantics across the whole selected set, not just within each individual file.

## worktree#9 — Worktree transaction failures are visible now and logged for later  ·  [Decision]

**Decision:** Create, Finish, and Abandon failures surface the full error text in the dialog and write structured context to the persistent app log through the renderer debug-log bridge. Create migration failure also attempts rollback; if rollback fails, the dialog shows both full errors and can send a recovery prompt to the base project's agent tab. Finish/Abandon keep their existing Send-to-agent behavior to the worktree agent tab. Their gates keep the header and footer visible within the viewport while the body scrolls; full error text preserves line breaks and wraps long paths.

New Worktree keeps the submitted draft open and blocks dismissal, duplicate submissions, and replacement requests until Create settles and releases its lifecycle guard. Success closes the dialog. Failure retains the draft and restores dismissal. If a checkout may remain after a failed setup, rollback, or missing IPC receipt, the dialog blocks another Create and asks the user to inspect the checkout and project. Project save recovery can retry the save within the original Create. A successful migration rollback removes the checkout and leaves the Git branch for explicit recovery.

**Reason:** These flows mutate git state and can stop midway. The user needs the exact failure immediately for recovery, while logs preserve operation, project ids, branches/targets, cwd/worktree paths, failed step, and full error text after the dialog is closed.

**Do not change casually because:** Hiding rollback or teardown details makes partial git-state transactions hard to repair and violates the fail-loud rule for possible data loss or orphaned worktrees.

## worktree#10 — Create proposals accept legacy single-note and preferred multi-note inputs  ·  [Decision]

**Decision:** `propose_worktree_create` accepts `note?: string` as a legacy alias, `notes?: string[]` as the preferred multi-note input, and `agent?: string` as a provider-key prefill. The optional Agent prefill never changes the default-enabled Terminal checkbox and remains user-overridable. For explicit identifiers, main lists the project's configured candidates and resolves exact canonical paths first, then unique basenames, before sending deduped canonical `notePaths` to renderer prefill. Disabled, unlistable, unknown, or ambiguous input fails before the dialog opens. The fake provider's compact `worktree_create:<branch> [<note>] [<agent>]` command remains single-note shorthand; multi-note behavior is covered through direct app-tool, MCP schema, and renderer prefill tests.

**Reason:** Older agents and E2E smoke paths may still call the single-note form, including bare filenames, while migration requires canonical repo-relative paths. Resolving against the authoritative listing at the bridge boundary makes the acknowledgement and audit result truthful and keeps renderer code on one payload shape.

**Do not change casually because:** Removing `note` would break existing callers. Moving reconciliation downstream would let main report `opened: true` for an invalid prefill and hide the error from the agent that can correct it.

## worktree#11 — Worktree proposal tool calls are visible in Agent View  ·  [Decision]

**Decision:** For `propose_worktree_create`, `propose_worktree_finish` and `merge_worktree`, main emits a session-level Agent View `fold_code` audit card when the Shelf app-tool bridge receives the request. The card shows the model-facing tool name and raw args, then upserts with the app-tool result. Create result includes normalized `notePaths`.

**Reason:** Proposal dialogs are user-committed UI gates, and failures or incorrect prefills depend on what the agent actually sent versus what main normalized. Showing this in the timeline makes debugging possible without log spelunking, while scoping to worktree proposal tools avoids exposing noisy or sensitive app-tool args.

**Do not change casually because:** Provider-native tool cards do not consistently carry args across Claude, Copilot, and Codex. Broad app-tool auditing would risk leaking `browser_fetch` headers/body or long skill contents.

## worktree#12 — Proposal gates focus and identify their source project  ·  [Decision]

**Decision:** A `propose_worktree_create` or `propose_worktree_finish` renderer request validates its existing `projectId`, focuses that project, and only then opens the corresponding gate. Each gate shows `Requested by: <project label>`; worktree children use their branch label because their configured name intentionally matches the parent. Cancel leaves the source project active.

**Reason:** A proposal may arrive from a background agent while another project is visible. The gate is app-global but the requested git action belongs to one project, so its background context and visible attribution must agree before the user commits or cancels it.

**Do not change casually because:** Opening a gate without focusing its owner makes one project's UI appear to request another project's git mutation. Restoring the previous project after Cancel would add hidden navigation and race with subsequent proposals or manual project changes.

## worktree#13 — Project config explicitly binds Shelf to a feature-note directory  ·  [Decision]

**Decision:** Shelf's feature-note mechanism is enabled only by nullable canonical `Project.featureNoteDir`; there is no auto-detection or fallback to `.agent/features`. Shelf owns safe listing, picker handoff, create-time migration, and close-time note checks. The workflow or skill owns note semantics and its recommended directory, while the project supplies the binding value. A configured dialog always shows the source directory; missing/empty directories show a successful empty state, while operational failures remain visible and non-blocking for ordinary worktree creation.

At child creation, the main project's current value is copied into the child's same field. The shared config interface stays identical, Project Settings makes the child field read-only, and close uses that stored snapshot. Main edits affect future children only. Existing projects and pre-feature children receive no migration or implicit default.

**Reason:** Hardcoding `.agent/features` made Shelf appear to own a convention that actually belongs to the optional `development-flow` workflow. An explicit project binding lets the two cooperate without making either depend on the other. A stored child snapshot matches the worktree transaction: the note inspection directory is decided when the child is created and should not change underneath it.

**Do not change casually because:** A fallback recreates the hidden cross-product contract and makes “unset” indistinguishable from enabled. Live inheritance can redirect close-time note inspection after a main setting changes. Child-specific config types or generic inheritance metadata add structure without changing the one-field snapshot behavior.

### Gotchas

- A child with no snapshot skips note inspection on close. Ignored notes can therefore be discarded on Abandon without a note-specific confirmation; the UI must not promise note discovery when the child field is absent.

## worktree#14 — Create proposals are valid only for parent projects  ·  [Decision]

**Decision:** `propose_worktree_create` resolves the caller project before feature-note lookup or renderer IPC. An unknown project fails with its id; a caller with `parentProjectId` fails with guidance to remain in the current child and use `propose_worktree_finish` when ready. The renderer's hidden child-project entry remains a UI backstop, not the only guard.

**Reason:** The app-tool bridge is available from child agents even though the sidebar hides New Worktree there. Enforcing the invariant at the operation boundary prevents nested Shelf projects and tells the calling agent how to continue without opening a misleading dialog.

**Do not change casually because:** Resolving notes or acknowledging the proposal before validating project kind can perform unnecessary work and report success for an operation the UI must never allow.

## worktree#15 — One integration skill owns the cross-session development handoff  ·  [Decision]

**Decision:** Repository policy may route isolated development through the app-level `shelf-worktree-handoff` skill. That skill composes `development-flow` with Shelf tools across parent preparation, user-confirmed Create, fresh child-session resume, authorized direct merge, and user-confirmed Finish. Direct merge requires an established integration instruction and explicit target; implementation alone does not authorize it. `development-flow` retains the portable development and feature-note lifecycle; Shelf retains runtime effects and human gates; repository instructions retain only the routing rule. A selected feature note carries required working context because the child never inherits the parent agent session.

Every invocation requires `development-flow`, `propose_worktree_create`, and `propose_worktree_finish`; the direct merge path additionally requires `merge_worktree`. An unavailable direct merge tool blocks that operation, not an independently requested proposal path. If a baseline dependency is absent before entry or disappears mid-handoff, the integration stops loudly; it never falls back to raw Git lifecycle commands or absorbs the missing responsibility.

**Reason:** Capability descriptions and portable development rules cannot each contain half of a Shelf-specific cross-session sequence without either coupling themselves to one environment or leaving control-transfer gaps. A dedicated integration owner keeps the three layers independently useful while making their cooperation executable.

**Do not change casually because:** Duplicating the full sequence into tool descriptions, `development-flow`, or repository instructions creates conflicting owners. Silent Git fallback bypasses Shelf's child-project creation, note migration, and user-confirmed integration gates.

## worktree#16 — Finish cleanup is optional for the whole worktree environment  ·  [Decision]

**Decision:** Finish shows `Only merge`, unchecked by default. Checked means merge-back only: retain the branch, checkout, sidebar item, tabs, conversations, notes, and current focus. Unchecked means full Finish: before merge, list the child's configured direct markdown notes once (excluding `index.md`, regardless of status). Remaining notes or listing failures block the operation and can be sent to the child agent. Missing/empty directories pass; absent bindings skip note inspection without directory fallback. After the ordinary clean-state and ff-only gates succeed, remove the checkout, project, and source branch when one exists. Abandon retains its independent `Delete branch` option and requires explicit note discard confirmation (worktree#22).

Child project settings can enable `longTermWorktree` (default off). Finish then locks Only merge on. Shelf rejects direct Abandon, checkout removal and project removal. Removing the parent still removes all descendant Shelf records and keeps the Git checkouts.

**Reason:** Shelf presents the worktree and its sidebar project as one working environment. Only merge expresses the choice to retain that environment. Git status cannot detect ignored notes; blocking before merge requires explicit note resolution rather than treating transfer to the parent as completed work. One preflight keeps the sequence simple; there is no second note scan, watcher, or external-writer lock.

**Do not change casually because:** Merge-only must not inspect or move notes, disconnect tabs, or remove the project. Full Finish's preflight does not protect notes created afterward or ignored files outside the configured scope. Operational failures after merge remain possible and must not be described as having performed no merge. Finish and Abandon must retain distinct checkbox semantics.

## worktree#17 — Git discovery reconciles Shelf children without opening them  ·  [Decision]

**Decision:** After main or child Connect creates at least one tab, scan the associated main repository once through its connector. Explicit Rescan uses the same repo-wide path. Discover all accessible registered checkouts, including detached HEAD, excluding the main checkout itself. Add disconnected children with the current parent's setup and fresh sessions; preserve existing ids, cwd, baseBranch, settings and conversations. There is no polling, focus-triggered scan, or startup scan.

**Reason:** Shelf presents a worktree and its sidebar child as one environment. Git-created worktrees should appear automatically, while discovery must not move focus or start processes. Connect completion means tab creation, not provider readiness; waiting for provider login would make discovery depend on the tab mix.

**Do not change casually because:** Agent initialization saves session ids and preferences during this scan. Only topology changes invalidate its baseline; reconciliation merges metadata into the latest canonical projects and inherits the latest parent setup. Treating every config write as stale prevents Agent-only projects from discovering worktrees. Branch names are metadata, not identity; detached labels use the checkout directory name.

## worktree#18 — Missing worktrees retain data and stay disabled until a successful scan  ·  [Decision]

**Decision:** A complete scan that confirms absence disconnects the child, persists missing availability, and retains the item and saved conversations without changing focus. Restore that status across restarts. A missing child has no context menu and cannot connect, create tabs, edit, switch branches, Finish or Abandon. Its focused view offers repo-wide Rescan and Remove. Remove confirms deletion of Shelf data only and never cleans Git registrations, branches or files. A recovered child keeps its identity/settings/history and remains disconnected.

**Reason:** A missing checkout makes path-dependent operations fail. Uniformly disabling it avoids separate behavior for focused/background and connected/disconnected children, while retaining data until the user explicitly removes it.

**Do not change casually because:** Failure to inspect a target is not proof of absence. Scanning or scan failure never resets last-known availability. A successful recovery must also clear the obsolete runtime folder warning for the validated child; otherwise the retained warning hides the restored Connect UI.

## worktree#19 — Reconciliation is a validated batch, and failures preserve the previous list  ·  [Decision]

**Decision:** Parse NUL-delimited porcelain and resolve checkout/git-dir/common-dir identity on the target. Verify the whole snapshot before publishing one repository batch. Serialize it with project mutations; reject changed topology and lifecycle generations. No scan prunes or repairs Git. A stale response is discarded with diagnostic context.

**Reason:** Partial adds/updates or host filesystem checks can misclassify remote worktrees and lose the relationship to retained data. Access, transport, Git and parse errors must remain distinguishable from confirmed missing paths. Target discovery runs afresh on Rescan so a failed first probe does not poison later recovery.

**Do not change casually because:** A confirmed non-Git main without children is normal and skips reconciliation. An unrecognizable main with existing children is an error. Errors appear beside the main project, with details and Rescan, without replacing normal content or changing focus. IPC/renderer refresh failure may happen after commit; refresh canonical data instead of claiming rollback or replaying a stale batch.

The scan-error popover opens beside its warning on hover, keyboard focus or click, and stays within the viewport. Long details scroll independently of Close and Rescan. Leaving the warning and panel schedules dismissal after 300ms; entering the panel cancels dismissal so reading and retrying have no fixed timeout. Escape, Close and outside clicks dismiss it. Closing details retains the warning and last-known scan result. Position follows the warning on scroll and window resize rather than using a fixed bottom corner.

## worktree#20 — Detached Finish merges the inspected commit and has no branch to delete  ·  [Decision]

**Decision:** Finish resolves the live source identity, branch and HEAD, uses that commit for both free-target and checked-out-target fast-forward paths, and rejects changed HEAD before merge. Recheck source identity/HEAD/branch before cleanup. Detached sources follow the same clean/ff-only gates; cleanup removes their checkout but deletes no branch. Display labels are separate from branch deletion arguments.

**Reason:** A detached worktree is a valid checkout. Its ability to merge depends on ancestry, not whether it has a branch. Saved sidebar metadata can be stale after external checkout commands, so it cannot authorize branch deletion.

**Do not change casually because:** Merge-only still preserves the entire environment. The selected target is explicit; discovering an external child captures the main's current branch as a default, not a historical origin. If the main is detached, leave that default empty and let the existing target selector choose a branch.

## worktree#21 — Startup selection is validated before Git creation  ·  [Decision]

**Decision:** The proposal bridge validates the optional Agent provider key against the registry and build visibility before resolving notes or opening UI. The final user selection travels separately through the Git create IPC. Main rejects malformed options, unavailable providers and empty selections before creating a connector or executing Git. Omitted startup options or Terminal selection retain the enabled-Terminal default. Renderer validates before lifecycle start and passes the same selection snapshot to Git and child config creation.

**Reason:** Child project persistence happens after worktree creation and note migration; its non-empty defaultTabs guard cannot prevent those earlier side effects. A separate preflight would not constrain the subsequent Git call. Keeping the guard at the mutation entry enforces the contract without moving the whole renderer transaction.

**Do not change casually because:** Registry membership alone includes internal providers. Main and renderer use the same development-build visibility policy; a fake backend in tests does not make an internal provider selectable in production. Preserve explicit false for Agent-only startup and do not turn invalid input into the legacy omitted-options default.

## worktree#22 — Abandon confirms note deletion without moving files to the parent  ·  [Decision]

**Decision:** Abandon never restores notes to the parent. On approval, a child with a `featureNoteDir` snapshot lists its direct markdown notes (excluding `index.md`). A non-empty list pauses removal and shows the paths with an unchecked discard checkbox. The user must select it and approve again; the gate re-lists and resets consent if the path set changed. Listing failure stops and logs the operation. Cancel or reopening clears consent. Empty lists and absent bindings need no note-specific confirmation. Branch deletion remains an independent choice. Removal uses ordinary non-force Git removal; notes are not deleted separately.

**Reason:** Abandon authorizes discarding a child environment, not writing files into the parent or reintroducing abandoned work there. Explicit discard consent protects ignored notes without making parent filename collisions a prerequisite for abandoning. A failed removal leaves notes in the child instead of partially moving them elsewhere.

When the note list first appears or changes during approval, the dialog focuses the unchecked discard control and scrolls it into view so it stays reachable even when the list exceeds the viewport.

**Do not change casually because:** Confirmation covers listed paths, not a content snapshot or an external-writer lock. Notes created after the final scan and ignored files outside the configured direct-markdown scope are not separately protected. Do not add force removal or automatic parent writes to bypass Git errors.

## worktree#23 — Direct merge returns the Git result and preserves the child environment  ·  [Decision]

**Decision:** `merge_worktree({ targetBranch })` directly fast-forwards an explicit existing local target from the trusted caller's child project. It does not open the Finish gate, inspect notes, remove a branch/checkout/project, disconnect sessions, or change focus. Full Finish remains user-confirmed. Provider-native tool approval still applies; direct merge is a mutation, not a read-only safe operation.

Main resolves project/parent and live source identity, takes the lifecycle guard, then uses the same repo-lock/merge service as the UI. The service validates target ref syntax/existence under the lock, rejects inactive callers before starting the merge helper, and keeps existing clean-state, pinned source-commit and ff-only checks. The lock serializes Shelf operations, not external Git processes. Detached sources merge their inspected commit. When target and source already point to the same commit, merge returns success without cleanup.

**Reason:** Agents need the actual merge outcome to continue work without a dialog/send-to-agent round trip. The bridge awaits completion and returns a receipt with target and source commit when known. Non-ff, dirty, busy and other failures carry concrete diagnostics with MCP `isError: true`; returning an outcome object as ordinary success would conceal failure. The normal worktree audit card records arguments and result.

**Do not change casually because:** Source scope comes from transport context, never model-supplied paths/project ids. A lost connection or missing response does not establish that Git did not merge; inspect current state before retrying, do not claim rollback or automatically resend. Releasing lifecycle or rendering audit information must not convert a completed merge into a claim that no merge occurred. No auto-rebase, force, stash, cleanup, or external-remote push is part of this operation.


## worktree#24 — Create can delegate selected notes while the parent retains focus

The confirmed Create dialog can authorize development in the selected fresh child Agent View on behalf of a specific live parent Agent. The child receives its migrated note paths when ready. Preference inheritance can use a different source View from the initiating parent. Independent Create can send a startup message without creating a delegation. Autopilot keeps review, subsequent assignments and report collection with the parent; code changes remain in the child checkout. Project Edit can authorize a parent Agent to create a worker without the dialog, including the first worker. That lets the parent start a task without an existing task ID or a separate UI confirmation. Each parent shares its attachment, merge and cleanup grants across its current and future workers. The runtime contract is recorded in [agent delegation](../contracts/agent-delegation.md).

## worktree#25 — Startup settings apply at confirmed Create

Settings → Worktree stores the automatic-send default and optional custom startup instruction. New Worktree captures the current selection, instruction and actual note paths. Local overrides affect one Create. The desktop registers startup after successful migration and project persistence. A selected Agent and at least one selected note are required. Independent startup uses the common message sender. Autopilot combines the instruction, note paths and assignment metadata in one delivery. Turning automatic sending off can still bind the confirmed task for later dispatch.

Initialization can be retried while an unsent startup is pending in memory. Claiming it before submission prevents repeated readiness notifications from sending duplicates. Delivery failure is surfaced in the conversation or delegation panel, and uncertain submissions are never automatically repeated. Closing the logical View or restarting Shelf discards pending standalone startup. A restored Autopilot waits for the parent to decide whether another assignment is needed.

## worktree#26 — Provider previews and child confirmation serve separate purposes

Create preview runs in a fresh, bounded executor on the parent connector. It sends no user messages and starts no sign-in flow. Each provider owns resource cleanup. Queries have no cross-request cache, so a later lookup reads the current connection's runtime, authentication and settings. Model and effort can have different availability. The child confirms every explicit value using its own cwd before work starts. This covers branch-specific policy and model dependencies without editing the selected parent View.

- **Codex** reads account status, the paginated app-server catalog and the configured default model when needed. Preview never starts a thread or uses Shelf's bundled fallback. Child initialization passes model and effort together, then checks thread settings.
- **Claude** uses a non-persisting SDK query with no user input and limits preview hooks and MCP. The actual child uses its normal configuration and reads back the applied model and effort. SDK 0.3.329 implements `getSettings().applied` even though its public `Query` type omits the method. Read the applied fields because merged settings can report a requested effort that policy clamps. Child initialization fails if the method or required readback is absent.
- **Copilot** opens a temporary ACP session without any Shelf-projected MCP servers. A model change updates that session's config snapshot before effort is offered. The child applies model before validating effort against the resulting ACP options. Preparation awaits a bounded `session/close` response when ACP advertises close and supplies a session ID. The transport and process are then closed. Close releases session resources and does not verify removal of native history.
- **Antigravity** uses the shared Create, startup and delegation paths. Interactive Create reads cached options from the selected live parent View and uses provider defaults for missing options. The child’s authenticated ACP session confirms the final selections before startup or assignment. See [agent-providers#61](agent-providers.md#agent-providers61).
