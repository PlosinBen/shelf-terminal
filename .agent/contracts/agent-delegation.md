---
type: contract
title: Worktree Agent Delegation
related:
  - contracts/app-tool-bridge
  - contracts/agent-routing
  - architecture/agent-execution
  - context/agent-core
---

# Worktree Agent Delegation

Authoritative constants and UI payloads: `src/shared/agent-delegation.ts` (`DELEGATION`).
Main owns relationships in memory and saves Autopilot task authority locally. All new worktree takeovers create Autopilot workers. A delegation id identifies a continuing collaboration,
not one turn or one result. View identity is `{ projectId,agentViewId }`; agentViewId is the
persisted View sessionId, not runtime tabId or transport nonce.

## Autopilot selection adapters and shared MCP operations

Shared definitions: `src/agent-server/app-tool-tools.ts`, registered by SDK and HTTP adapters.
Main rejects unexpected arguments and checks transport-bound `AppToolContext.agentViewId`
and `agentTabId` against live sessions. Ids are not authorization; endpoint signing is unchanged.

| Tool | Main operation | Arguments | Result / authority |
|---|---|---|---|
| `shelf_select_agent` | `agent_delegation.select` | `{}` | Compatibility adapter: waits for one-worker Autopilot consent; `{cancelled:true}` or `{cancelled:false,target:{projectId,agentViewId,displayName,projectName}}`. Five-minute timeout cancels. |
| `shelf_start_delegation` | `agent_delegation.start` | `{projectId,agentViewId,content}` | Compatibility adapter: consumes selection, creates an Autopilot task and dispatches once. Returns worker status including `delegationId` and `delivery`. Never creates a manual Collect relationship. |
| `shelf_send_delegation` | `agent_delegation.send` | `{delegationId,content}` | Initiator-only; returns `DeliveryReceipt`. Intervention rejects rather than queues new work. |
| `shelf_delegation_status` | `agent_delegation.status` | `{delegationId?}` | Participant-only state list. Omitted id lists only caller relationships. No result text or progress transcript. |
| `shelf_report_progress` | `agent_delegation.progress` | `{delegationId,content}` | Recipient-only; replaces latest UI progress; `{updated:true}`. Does not create a main turn. |
| `shelf_submit_result` | `agent_delegation.result` | `{delegationId,content,workId?,workNoteRevision?}` | Recipient only. A Work Note round requires its current work ID and the revision the worker just read. Legacy relationships retain their existing result behavior. |

The desktop picker lists the calling parent's own worktree Projects and saved Agent Views, including disconnected ones. A running or assigned View and a Project without a saved Agent are disabled with a reason. A targeted request fails before opening the picker when the worker is outside the parent project or unavailable. An untargeted request fails with candidate reasons when no worker is selectable. The shared Shell modal accepts a candidate index from its own main frame. Main binds the selection to that modal’s pending request and closes it if the caller withdraws. Selection binds the caller to that exact View. Starting a new selection clears earlier unconsumed consent. Resolve rejects targets outside the displayed scope and rechecks ownership. Start connects a disconnected target and rechecks availability and ownership. Cross-base-project attachment is rejected by every entry, including the compatibility adapters.
Tool envelopes retain `{ok,data?,error?}` and the shared bridge error formatting.

Antigravity can act as parent or worker. Shared caller and candidate checks, project grants, one-worker consent and readiness apply to attachment, the select/start compatibility adapters and restored tasks. Shelf MCP tools require the View-scoped bridge and their existing app-level permissions.

## Work Note assignment

Create, Create proposals, attachment with work content and follow-up sends accept the shared selection in `src/shared/note-assignment.ts`. A selection names a Work Note and optionally distinct reference Notes by ID and revision. Main validates the current snapshots against the trusted root in the Notes operation sequence. It records each structured round under its minted work ID and commits the assignment before starting delivery. A proven first-delivery failure can remove the new assignment. Unknown delivery, additional rounds, Idle, result submission and interruption preserve it. Text-only turns and reconnection preserve existing bindings.

Work Note authority belongs to the saved task, delegation and Agent Views. Reclaim and acceptance require the current revision and the assignment generation (`assignmentId`), obtained from the assigning parent's Autopilot listing or the trusted desktop `autopilot.noteAssignments(projectId)` query. `shelf_change_note_assignment` and `autopilot.changeNoteAssignment(projectId, action)` are the agent and desktop entry points. The desktop entry points validate the owning Project frame. Starting acceptance also requires `expectedWorkId` from the projected current assignment. Main reads the live reservation and ties its work ID to the stored Note and assignment generation under the root queue. A reserved send remains active through delivery and report submission until the request settles. A newer round invalidates an earlier confirmation even after that round settles. Work on another Note and ordinary chat do not affect this check. Reclaim leaves the Note Active. Acceptance saves a recoverable intent, marks Done and then removes the assignment under the root lock. A retry can finish clearing an intent after the Done write succeeded. Worker release, explicit delegation end and successful checkout close remove active authority while preserving the Note and structured round history.

Main injects current assignment and per-round binding queries into the root Notes service. A pending `acceptingRevision` blocks ordinary writes and submits. Root Notes validates the trusted Worker, current round, assignment generation and latest revision in the same queue as edits, then appends the report synchronously. A stale result requires a fresh read of the Note. Agent `list_notes` and `get_note` include the current assignment status and worker label in the response. Markdown contains no assignment metadata. Desktop `autopilot.noteRounds(projectId)` returns the latest structured round for each current generation through the same Project-frame guard as `noteAssignments`. The proposal IPC carries the optional selection through the renderer event to the Create dialog. The desktop development handoff requires a Work Note. Historical nonempty file selections are rejected before dispatch with instructions to select a root Work Note.

## Existing unbound relationship compatibility

Existing manual relationships remain usable for their current process lifetime; no MCP entry creates another one. Their result slot, Collect UI, intervention, stop, close preflight and late-receipt reconciliation remain intact. They are not silently converted, terminated or persisted across restart. The low-level legacy constructor is retained for compatibility tests; production tool routing uses Autopilot. New workers always use the report queue below.

`DeliveryReceipt` is `{state:'received'|'failed'|'unknown',error?}`:

- `received`: an existing exec queue snapshot contained this factory msgId. Not model
  execution success, persistence or final experiment completion.
- `failed`: execution ended before writing the send frame; result slot remains retryable.
- `unknown`: write occurred without a receipt, or the ten-second receipt wait expired.
  Retain the result and prohibit automatic resend; a late receipt reconciles it.

Internal sends use the common message Sender and existing clientMsgId correlation.
Worker assignments and standalone worktree startup prompts mirror into worker user history.
On queue receipt, the parent timeline records a Markdown fold for each Autopilot report
reminder, direct worker report, legacy result collection, or task resume. The fold label
identifies the sender as `Autopilot` or `Worker (<worktree label>)`. The subtitle
shows the ready report count and worker labels, the first non-empty result line, or the
resumed goal. The fold body shows the ready report summaries, the full direct report or
result, or the resumed goal. Main filters the submitted
ids out of renderer optimistic projection. Execution drains
independently after tool receipt. The delegation adapter maps common success to `received`,
uncertain submission errors to `unknown`, and other errors to `failed`, preserving this MCP
contract. Late receipt callbacks still reconcile the result slot. Ordinary UI optimistic queue
behavior remains unchanged; submission Result details are in `contracts/agent-routing`.

UI collection occupies the result slot during transfer and clears only after main's queue
receives it. Duplicate collection rejects. Collection does not unlock/end the collaboration;
subsequent phases reuse the same id. In picker delegation the user collects the plain-text
result from the UI to send it into the main conversation.

## UI and lifecycle

`shelfApi.delegation` exposes `handoff`, `current`, `action`, `resolve`, `prepareClose`, `rename`,
`onUpdate`, `onPicker`, `onPickerClose`. Payload types and channel names are in the shared
module. Preload forwards `intervene`, `resume`, `extract`, `stop`, `resume-reports` and `send-report` actions to main.

Intervention opens the original input for the same task and is visible at both ends. It
does not stop execution. Ending intervention sends no message. Main also enforces recipient
input restrictions; independent stop/config/approval controls retain their semantics.
Progress/result submissions remain allowed. Main renders a list; recipient card sits
immediately above its input.

An Autopilot worker row shows the branch, execution status and controls together. The disclosure arrow expands progress, work Note titles and report actions. The branch opens the existing Agent View. Worker information contains the Agent View, provider, confirmed model and available reference Notes for its current assignments. Capabilities events refresh the model from `currentModel` in the delegation snapshot. The parent information control opens the merge and cleanup summary and the existing permissions editor.

An active worker row shows Error when its snapshot has `autopilot.initError`. The detail shows the current reason. Retrying keeps that reason until a new failure replaces it or the worker becomes ready. The snapshot derives it from the delegation's initialization failure or the live Agent View. `autopilot.noticeError` carries a separate notice, such as a report notification failure. Retained reports keep their count and send actions after recovery.

A delegation snapshot marked `connectionDead` produces Disconnected when there is no initialization error. A worker whose execution is unavailable can show Waiting or Unknown. Ready workers show Idle or Running, with User intervention shown while active. A registered worker retains Stop delegation regardless of the last observed status. Intervene requires an available parent and an active relationship whose worker is available, waiting or already under intervention, with initialization and connection errors blocking the unavailable-worker path. It is disabled while the first assignment is waiting or an action is pending. A released worker retains its report action. When the parent is unavailable, rows retained for reports hide status and work delivery messages. Nonblank progress, pending reports, visible delivery issues, initialization errors, notices and an inactive task summary enable the details control.

In picker delegation, Stop asks for confirmation before deleting the relationship and unlocking both Agents. Both Agents remain open. Uncollected results require explicit discard confirmation. Explicit View closure ends affected relationships; reopening
does not restore them. Temporary disconnect, hibernation and provider replacement do not
themselves close a logical View. Project/worktree cleanup uses the same preflight before
teardown. Picker delegations and results are memory-only.
Existing View and conversation persistence is unchanged.

Renderer teardown notices are separate from operation errors and scoped to the affected
participant tab IDs. Each View offers a keyboard-accessible Dismiss button. Dismissal
compares the displayed notice identity, so an older callback cannot remove a newer notice;
it leaves other Views, errors, active relationships and result slots unchanged. Snapshot
updates and tab switches do not recreate dismissed notices. Locally busy explicit actions
retain their existing suppression of teardown notices.


## Unified Autopilot workers

A user can authorize a development handoff in New Worktree with a parent Agent View, child Agent provider and a selected Work Note. An agent proposal preselects Autopilot; manual Create leaves it unchecked. After project persistence, the desktop registers the exact parent View and the new child's configured Agent View in main before connecting the child. The parent keeps focus. First dispatch claims the pending task before calling the common sender on child readiness, preventing duplicate work on repeated ready events. The proposal acknowledgement alone still only confirms the dialog opened. The worker reports results to its parent. Direct worker merge is refused during Autopilot. The parent uses the task-scoped operations below, or the user integrates through the worktree UI.

Each assignment carries a delegation ID and work ID. Subsequent sends return a work ID with the existing delivery receipt. A worker can submit questions and results through the same result tool. For code changes its instructions request the tested commit and verification outcome. These are worker-reported details. Status exposes the worktree identity and the available child's current execution state. An unavailable child's execution state is unknown.

If the main process reaches the 30-second capabilities RPC deadline during initial startup, Shelf retries once in the same View while its authorized Autopilot delegation is active and its first assignment is pending. Shelf claims the retry before replacing the backend. The new backend reads the saved preferences again, and the expired capabilities response cannot make the View ready. A manual retry or sign-in attempt owns its own initialization. The pending assignment is claimed once when the currently active worker becomes ready.

Shelf reports the failure if the automatic retry fails or the initial failure is ineligible for retry. Sign-in, authorization and provider configuration failures are reported immediately. The report has no work ID and identifies the worktree and failure. The Autopilot worker panel shows the current reason, and the parent receives notifications through its existing report delivery and pause controls. Repeated failures with the same reason are coalesced until a successful initialization. Child sign-in is user initiated.

Attachment, including taskless attachment and the legacy start adapter, reserves the authorized relationship before opening or waiting for the worker. An already-known initialization failure returns an unavailable worker with its first assignment pending. Retrying initialization replaces the backend of the same View and preserves that relationship and report queue.

An owning parent can recover a saved worker displayed as **Unknown**, **Error**, or **Disconnected** through `shelf_attach_worktree` with the saved task and worker View IDs. Shelf restores the saved delegation ID if needed. Once the worker is ready, the response includes current delegation status, `recovered: true`, and `needsDispatch`, which is true when the worker has no dispatch history. On connection failure, Shelf returns the actual error. Concurrent recovery requests share the connection attempt. Successful recovery resumes the task under the original parent’s existing grants and restores its saved bindings. It sends no assignment. The parent can issue the next permitted command directly. This applies after restart and after initialization failure within the same process. A failed connection leaves the binding available for another attempt. User intervention blocks recovery and sending, and worker release requires fresh consent to attach again.

Recovery accepts omitted `content` and ignores supplied `content`. It clears any initial assignment still waiting for initialization and preserves existing deliveries and work already started. The parent decides whether to call `shelf_send_delegation` or `shelf_close_task_worktree` subject to task activity, grants, and operation requirements. The worker row shows the current initialization error in its details and clears it on readiness.

| Parent tool | Result |
|---|---|
| `shelf_send_delegation({delegationId,content})` | Accepts one outstanding assignment per child. A concurrent send, a pending startup assignment or a busy child returns `{ok:false,error:"busy"}`. Shelf discards that request. An idle child can receive new work even if it submitted no report or its reports await review. |
| `shelf_delegation_status({delegationId?})` | Includes `activeWorkId` while a dispatch is outstanding, including the automatically delivered first assignment. Reading status uses no child turn. |
| `shelf_cancel_delegation_work({delegationId,workId})` | The owning parent can interrupt the specified assignment under active Autopilot control. User intervention blocks it. A matching request returns `interrupt_requested`. A known assignment that is no longer running returns `not_running`. An unknown work ID, unavailable execution or unconfirmed provider interrupt returns an error. |
| `shelf_list_reports({readyOnly?})` | Count and summaries across this parent View, in arrival order. Each summary identifies its originating child project and Agent View. Automatic reminders use `readyOnly: true` to exclude ended delegations and respect parent pause. |
| `shelf_get_report({reportId})` | Repeatable read including the content and the originating delegation/work ID when supplied. |
| `shelf_consume_report({reportId})` | Removes only that report and returns the remaining parent queue length. A reply uses the existing send tool. |

The queue is held in main memory. Parent user input defers automatic reminders across this parent's active Autopilot children until the parent has no running executions or queued messages for 10 continuous seconds. A queued message counts as busy even while a session control prevents dispatch and both execution counters are zero. Further input or activity resets the interval. Pause reports holds delivery until Resume reports, including across subsequent input. Child execution continues. Resume sends one reminder to read eligible reports. Sending one selected report directs the parent to its specific ID and preserves pause. An uncertain notification leaves the report in the queue. An admitted reminder may already be in the parent conversation; the ready-only lookup observes the current pause state. Releasing one worker revokes control of that relationship and suppresses its reminders, including when it was the last worker. The parent retains its Autopilot state and grants. Existing and late reports from that relationship remain readable by its parent for the current Shelf process.

Pending Consult deliveries and their active reservation hold automatic reminders before reminder admission. A Consult receipt enters **Reports waiting for idle**. The 10-second interval starts after the final Consult turn drains. If the Consult is dismissed before admission or its submission fails, main rechecks held reminders. Manual pause and single-report delivery retain their existing controls.

An interrupt receipt acknowledges the request. The parent can check status before assigning the next round. The child retains its worktree, edits and delegation. Each child can work concurrently with the others, and reports continue to arrive independently of assignment admission.

## Parent permissions, worktree operations and recovery

Shelf stores one permission set per stable parent Agent View in `autopilot-tasks.json` (v2). Creating the first task initializes it. Automatic Create and existing-worker takeover initialize optional permissions to off. Later tasks reuse the latest settings. The gear in the parent group edits attachment, ff merge, cleanup and their target branch for all current and future tasks. Shelf saves changes atomically before publishing them. Project Edit separately authorizes automatic worktree creation, including before the first task. All optional permissions default to off. During the v1 upgrade, Shelf keeps nonempty tasks' goals, worker bindings and assignment IDs, as well as all release history. A user must grant permissions at their new parent or project scope.

The permissions editor reads local branches from the owning parent project's connection and working directory. Each opening reads once when merge or cleanup is enabled, with explicit retries for an unavailable list. New Worktree reuses its base-branch lookup for a new parent's permissions and initializes the target from the current branch. Existing parents reuse their saved grants. The editor preserves a saved target across checkout changes and requires an available local selection before saving merge or cleanup permissions. Turning both permissions off allows saving even when the branch list is unavailable.

| Parent MCP tool | Scope and effect |
|---|---|
| `shelf_list_autopilots` | Returns `{grants, projectAutoCreate, projectAutoCreateProviders, profiles, tasks}` for the calling View, including when `tasks` is empty. Each task includes its goal, activity, and worker summaries with availability and running, idle or unknown execution state. |
| `shelf_list_worktree_agents` | Lists saved workers in the calling parent's own project and unavailable reasons. `taskId` is optional; when supplied it must identify this parent's active task. |
| `shelf_create_task_worktree` | `{taskId?,branch,content,provider?,profile?,notes?,model?,effort?}`. Creates a new branch and checkout under the calling parent without opening New Worktree. Omit `taskId` to create a task whose goal is the first 120 characters of content. An explicit ID must identify the calling parent's active task. Main rechecks caller, task and project authorization immediately before Git creation and before binding the worker. With neither a provider nor profile, the caller's provider is used. Main checks the resolved provider against the project's effective policy and validates connector support before creating the branch or checkout. Optional note paths must match the configured note listing. Persists the task and worker together for a first assignment, connects in the background, and dispatches once after readiness. Returns `taskId`, worker and delivery status. If setup fails after Git creation, the error identifies the branch, checkout path and whether a delegation was assigned. |
| `shelf_attach_worktree` | `{taskId?,projectId,agentViewId,content?}`. The owning task's saved worker follows the recovery path above. A new attachment requires non-empty `content` before any consent prompt. Without `taskId`, a new attachment asks for one-worker consent and creates a task whose goal is the first 120 characters of content. For an active task, missing attach permission or explicit prior release opens the same consent picker scoped to the requested worker. Cancellation creates and dispatches nothing. Connects and rechecks the saved View and caller before binding and dispatching once. Consent does not enable global attach, merge, close or automatic creation. |
| `shelf_merge_task_worktree` | Resolves the worker from the active task and the target from the current parent permissions, rechecks current consent at Git mutation, and returns the ff result or diagnostics. Child intervention blocks this operation. |
| `shelf_close_task_worktree` | Requires separate close permission. Checks current ownership, ongoing work, long-term status, remaining working notes, cleanliness, checkout identity and ancestry on the named target. Removes the checkout, compare-deletes its source ref and awaits desktop project cleanup. A returned cleanup error can follow Git removal. |

Worker summaries expose `hasDispatchedWork` from saved work IDs. A recorded work ID indicates a dispatch attempt, including uncertain delivery. `deliveryState` shows the latest known delivery state, or `null` when no receipt is available. An unavailable worker can still have dispatch history after restart. `initError` reports the last known initialization or connection failure when present and clears on readiness.

For a system-requested new worker, the parent reads the top-level `projectAutoCreate` and `projectAutoCreateProviders` from `shelf_list_autopilots`. The boolean reports the project toggle, and the array reports visible providers available for automatic creation. When the toggle is on and the array includes the desired provider, call `shelf_create_task_worktree` with the active task ID or omit it to start a task. Otherwise use `propose_worktree_create` to ask the user to confirm Create. Manual Create always opens New Worktree. Canceling the dialog creates no checkout and sends no assignment. After partial creation or uncertain delivery, inspect current checkout, task and delegation state before retrying.

The parent chooses the integration order and sends corrective work back to a worker after non-ff. A successful merge keeps the checkout. A successful close removes that worker from its task; closing the final worker retires the task atomically while preserving parent permissions and queued reports. Task retirement waits for checkout removal, source-ref deletion and desktop cleanup to succeed. View-close callbacks during that operation do not detach the worker early. A failed or partial close keeps the task binding for inspection, even if the checkout or desktop project has already been removed. Child repository instructions and the assigned task govern commits in the worker checkout. A merge grant authorizes only its selected Shelf integration action.

Within one Shelf process, project Disconnect or a dead parent connection suspends task control. Main keeps worker bindings while the parent or worker project is temporarily disconnected. The same parent project and saved Agent View automatically regain control of their remaining workers when the parent is ready. Restoration keeps delegation IDs, outstanding work and queued reports. It sends no assignment. A first assignment still waiting to be dispatched when the parent disconnects is marked failed. Explicit worker release and task End take effect during a disconnect. Explicit View closure uses the ordinary closure path.

After process restart saved tasks with workers await successful MCP recovery by their original parent or **Resume coordination** in the sidebar. Startup atomically retires empty tasks from both v1 and v2 data, retaining parent permissions and release history. An empty array cannot distinguish completed work from an intentionally empty task: retirement means there are no worker bindings to restore, not that historical work succeeded. Empty task IDs and goals therefore do not survive restart; the parent can create new tasks under its retained permissions. A persistence failure is surfaced instead of publishing an unsaved retirement.

The report queue starts empty after restart. Task participants retain their saved Agent Views across unused-history collection. Resume opens the original parent if necessary, restores its known relationships and asks only the parent to inspect the task. New worker prompts require a subsequent explicit assignment. The parent’s × and the worker’s Stop delegation each ask for confirmation and release only the named delegation. Running work may finish and report afterward. An active task remains available in the current process after its final worker is released. Parent permissions remain available even when no tasks remain.

The parent snapshot exposes each owner's display name, live tab ID and availability. Main publishes availability after removing a session from its registry, so the sidebar can update even when the owner tab is gone. The app-wide Autopilot sidebar groups by project ID and stable parent Agent View ID. The parent row shows grants, report delivery state and their controls. **Reports waiting for idle** describes delayed report delivery. Saved workers count toward the sidebar total and appear even when the parent is unavailable. An inactive task's worker shows **Awaiting resume** in its summary, with the task goal and any known execution status in its expanded details. An active task's worker without a live snapshot shows **Unknown**. Recovery updates the same row.

**Resume coordination** in the worker details targets that worker's task ID and remains available while the parent is offline. When a task has multiple workers, the button displays how many workers share that task. Opening the parent or worker disclosure only reads snapshots. The parent must be available for intervention controls.

**Stop delegation** is available on each registered worker. The shared Shell modal uses the fixed **Stop delegation** title and shows the selected worker name first in the body, in the configured monospace font with wrapping. **Cancel** receives initial focus. The header close button, **Cancel** and Escape dismiss the modal. On confirmation the Shell requests release with the owner View, task ID and delegation ID captured when it opened. Main validates all three against the current registration and verifies any runtime relationship belongs to the same parent and worker. Release persists before ending the matching runtime relationship, including if it became live during confirmation. Release leaves current work and the checkout in place, preserves reports and requires fresh consent to attach again. Releasing the final worker of an inactive task retires it. Initialization errors appear in the worker details. Worker action failures, including coordination resume, appear on the initiating row. Permission save failures appear in the permissions editor, and report delivery control failures appear by the parent toolbar. An Autopilot snapshot read failure appears at sidebar level and clears when a snapshot arrives.

The Stop delegation dialog suppresses the shared focus outline locally for all three buttons throughout its lifetime. **Cancel**, **Stop delegation** and the header close button remain in the native Tab order.

Retained reports from released relationships stay available without a **Stop delegation** action and are excluded from the registered worker total. Live owners expose permissions and report controls, including after their last worker is released. **Send this report** can reopen the original parent and send its selected reminder. Normal readiness rules apply to any tasks that parent still owns.

`autopilot:update` carries the current snapshot and an optional first-assignment parent reference. Main supplies the reference after a successful initial worker binding for a parent without a saved owner record. The owner record survives worker release and task retirement. Initial reads, reconnects, manual resume and other snapshot updates carry no first-assignment reference.

## New worker preferences

Settings → Agent stores reusable Agent Profiles with independent Worker and Consultant roles. `shelf_list_autopilots` and `shelf_list_consultants` return eligible profiles with `name`, `provider` and any configured `model`, `effort` and `description`. Eligibility intersects the role, effective allowed providers and environment visibility. A disabled project role returns an empty profile list.

A trimmed named profile supplies the provider and base preferences. Dispatch rejects unknown names, profiles without the requested role and explicit provider mismatches before acting. With no named profile, the target provider uses its sole matching role profile if exactly one exists. Other counts use the provider defaults. An explicit model suppresses implicit effort unless the caller also supplies effort. Consultation requires a provider or profile. Follow-up uses the existing consultation and rechecks current project grants. A follow-up that carries `profile` is rejected.

Manual Autopilot Create uses the same omitted-profile rule and keeps dialog overrides and the selected source View's other native controls, subject to provider worker policies. Independent Create keeps its source selection. The local Antigravity dialog reads cached model and effort choices from the selected parent View. The child validates selections after authentication. Attachment starts from the saved View and rechecks current provider policy.

Both Autopilot Create paths snapshot the saved App setting `codexWorkerPermission` into a new Codex View's `prefs.nativePermission`. Workspace (`:workspace`) is the default for missing or unrecognized values. Full Access (`:danger-full-access`) applies after the user saves it and grants newly created workers app-wide access outside their workspace and to local services. Reconnect uses the saved View prefs. Later App defaults apply only to new workers. Manual Views keep their own permission settings.

Automatic Create saves the `autopilot-worker` role on the child View. The provider applies its worker permission settings and confirms them during authenticated initialization and recovery. Antigravity uses ACP Auto mode. Codex applies the saved worker profile with approval policy `never` and preapproves only the built-in Shelf MCP progress and final report tools on worker threads. Copilot confirms its `allow_all` session setting, and Claude sets `acceptEdits` on its SDK session. Provider controls apply to that session. Shelf worktree create, merge and close require their own grants. Unsupported or unconfirmed settings leave the delegation waiting and report the initialization failure to the parent.

Create persists the selected values and which fields came from app preferences. Providers with pre-session discovery check app choices in the child checkout. A missing preferred model drops its dependent app effort. An explicit effort still requires confirmation on the default model. Unsupported preferred effort clears only effort. Antigravity validates directly in the session and leaves unsupported choices pending for recovery. Authentication preserves the worker and first assignment for sign-in. Discovery errors keep the selection pending for retry. The child records fallback and applied preferences together after provider confirmation, before first dispatch. Parent Create results and task listings expose the outcome.

## Work Note presentation

Autopilot worker details show active assignments separately from execution state. Each assignment is keyed by its assignment ID and opens its Note by title when available. The round reader returns the latest snapshot for each active assignment. Worker information joins reference Notes to the matching current assignment ID, delegation ID and Note ID. The task store retains round snapshots for authorization and submission checks. Reclaim can be requested while a Worker is offline. The confirmation shows the Note and Worker, explains that the checkout and Active Note are preserved, and states that the current round may continue. Acceptance asks the user to confirm integration. Both actions submit the current Note revision, delegation ID and assignment ID for Main to revalidate. Starting acceptance includes the work ID captured before confirmation. Both panels read the same Main projection and refresh on root Notes notifications when work is reserved or settles.

## Worker and Note navigation

The Autopilot worker conversation normally uses two lines. The first shows delegation status and controls. The second shows the delegating project and Agent, followed by a divider and document icon when a Work Note is available. A single assignment shows its title with truncation and multiple assignments open a keyboard-operable picker beside the trigger. The picker fits the viewport, and Escape returns focus to the trigger. Routine progress is available in expanded Autopilot details. Delivery warnings and errors remain visible in the conversation, and manual delegations still show their inline progress. The Projects Worker row exposes Open Work Note in its context menu while retaining the current workspace selection. Autopilot and the Worker entry points use the same Notes destination. The destination validates assignment generation, stable Agent View identity and root before navigation.

The return link selects the existing Worker project and Agent tab. Navigation changes presentation and focus only. The intervention and takeover paths retain their own explicit actions. A disconnected or stale Worker destination surfaces a local warning. The destination frame highlights for 950 ms in either direction. Each Worker jump clears the previous row's highlight before marking the destination row. Newly selected content fades in over 200 ms with a 6 px shift. Repeated navigation only highlights, keeping the current content mounted and its scroll position intact. Reduced motion uses a static highlight for the same interval.
