---
type: architecture
title: Agent Execution and Content Flow
related:
  - context/agent-core
  - context/agent-ui
  - context/agent-config-flow
  - contracts/agent-wire-protocol
---

# Agent Execution and Content Flow

How a typed message becomes rendered output while conversation content remains independent from execution settlement. The renderer owns drafting, the flat timeline, and message accumulation; the backend owns send ordering and provider execution; the host routes session content separately from execution control.

Settled reply Markdown can request a project raster image through the owning Agent View. Main resolves the saved Project target and checks containment, canonical paths, read limits, format and decoding. Remote reads use the project's worker connection. The renderer receives validated bytes and creates a temporary Blob URL for the timeline and shared image preview. The history store retains the Markdown reference.

## Flow

```text
input Caller
    │ original content + source + attachments + reply requirement
    ▼
message factory ── structure validation + message identity
    │ common message
    ▼
entry trust boundary ── validate without replacing identity
    │
    ▼
central effect handler ── optimistic user message ───────────────┐
    │                                                           │
    ▼                                                           │
backend send queue ── authoritative queued/running snapshots ───┤
    │ serializes provider work                                  │
    ▼                                                           │
provider execution                                              │
    ├─ content: message / stream / error ── session sink ───────┤
    ├─ session state: capabilities ───────── session sink ──────┤
    └─ control: status / permission ─────── execution reader     │
                                                   │             │
                                                   └─ idle releases the next queued send
                                                                  │
                                                                  ▼
                                                        per-tab message store
                                                                  │
                                                                  ▼
                                                        one linear timeline
```

Session readiness also carries a confirmed-configuration loop:

Explicit status-bar changes use an independent session-control lane rather than conversational input.
The control coordinator reserves one pending request per View; the provider owns validation,
application and confirmation. Live controls may apply while work continues; deferred controls wait
for the active execution and apply before the next queued input starts. Neither creates conversational
input or settles execution. Confirmed model selections produce a system record through the normal
session content and history path, without claiming that running inference changed models. A mutation with an unknown outcome holds the execution-start barrier
until session recovery. Pending intent stays separate from confirmed runtime values and durable
selections; restarting a session does not replay an uncertain request. Slash-origin selections remain
ordinary queued messages, even when they share picker presentation with direct controls.
Stop interrupts the active operation and cancels waiting inputs and unstarted controls. The queue
holds new dispatch through provider recovery when teardown invalidates the session. A provider
that lost confirmation of an already invoked setter verifies the restored effective setting before
releasing the queue. The View records the confirmed stop before recovery completes and remains
available for drafting during recovery. A failed
recovery holds dispatch and exposes a manual retry in the same View.

```text
durable selections for the View's stable session
    │ desired initialization intent (empty for a new View)
    ▼
restore provider session ── missing-context recovery ── create replacement session
    │
    ▼
hydrate advertised controls → apply saved selections → assemble final capabilities
                                                             │ confirmed values
                                                             ▼
                                                    durable project selections
```

Session restore or replacement is completed before saved selections are applied. A provider whose session requires imperative initialization sends each saved, advertised selection after establishing the final session, even when the restored value already matches. Capability publication stays covered during init apply, so the renderer sees one final authoritative snapshot rather than persisting intermediate provider defaults. A rejected or unconfirmed selection fails initialization and publishes no replacement capability snapshot. Reusing an initialized live session for a later capabilities read does not repeat the session's init apply.

An explicit conversation reset uses the same initialization boundary:

```text
clear command
    │
    ▼
provider command boundary ── capture confirmed session selections
    │
    ▼
replacement coordinator
    ├─ invalidate persisted conversation pointer + session context usage
    ├─ reset provider-owned session state
    ├─ establish replacement session
    └─ initialize from captured selections
             │
             ├─ bare clear: confirm + settle
             └─ trailing input: first prompt on replacement session
```

The coordinator owns transaction order but treats captured state and replacement operations as opaque callbacks. The provider owns command recognition, concrete session fields, protocol operations, configuration confirmation, and optional prompt dispatch. A failed step terminates the execution visibly and cannot dispatch input to the invalidated conversation.

The client eager-sends each input and mirrors the backend's ordered queue snapshots. A queued item appears as a chip; when it becomes running, its optimistic user message is promoted into the timeline. The client does not infer provider boundaries or decide when another send may start.

Single-item cancellation is an intent, not an optimistic deletion. The client retains
content while awaiting the execution-plane queue's removal confirmation. Work that has
already started remains executable and is promoted normally into conversation history.
A cancellation failure is visible and does not imply removal or trigger an automatic retry.

Callers own input-context decisions; the factory owns message construction and identity. The Sender
coordinates validation, target lookup and queue submission without source-specific prompt assembly.
Message content and reply requirements remain separate. Providers recognize original commands before
shared reply guidance prepares model input; protocol translation remains provider-owned. Target and
execution configuration stay outside the message. User history retains optional canonical metadata
without replacing the existing timeline or queue projection. Internal callers keep their existing
direct user-message mirror. A common submission coordinator starts independently owned execution
and returns once the execution-plane queue confirms receipt, whether queued or already running.
It does not wait for model completion. Typed submission errors belong to the Caller for handling
and presentation. A confirmation timeout ends the wait, not execution; late receipts reconcile
independently. No automatic retry or durable delivery guarantee is implied.

Session initialization restores provider context before capability discovery may create a replacement context. A restore operation may replay provider history; when the client already owns the persisted timeline, replay render content is hydration input rather than new timeline content, while restored configuration and command metadata still update session state. A newly created provider context becomes durable immediately, before the first execution can reuse it.

Provider output divides into two independent lanes:

- **Content lane:** render primitives are session-scoped. A new message id appends at arrival position; a repeated message id updates that existing entry in place. Content remains deliverable before, during, or after execution settlement.
- **Control lane:** status and permission events are addressed by execution id. Streaming/idle controls busy state, permission cleanup, reader completion, and release of the next queued send. Settlement never closes or drains the content lane.
- **Session-state lane:** authoritative capabilities/config updates belong to the session. They may be emitted by an explicit edit or by a provider notification with no active execution, and remain deliverable through the session sink.

The renderer is the sole owner of streamed-text accumulation and persistence. An active execution may give the newest stream segment a caret. When the execution becomes idle, current partial content is settled and persisted. If a later content chunk arrives, it is appended or upserted normally, remains visually settled, and is persisted immediately; it does not reactivate execution state.

The renderer also tracks the start or latest visible output of the current execution per View. The session's streaming transition starts the clock. The server's running queue item identifies turn boundaries when the session remains streaming across queued executions. Timeline output, applied stream batches, and changed nonempty plans refresh the clock. The running indicator reads the clock for display only.

The timeline renders all user, assistant, system, note, error, and fold entries directly in store order. It does not reconstruct provider or protocol turns. Tool-child placement is the only hierarchy: a message with a matching parent tool id may nest under that earlier tool card, while a missing parent remains visible at top level.

New timeline entries receive strictly increasing timestamps within the View. An entry arriving in the same millisecond as another can settle and be written later than its neighbor. History uses the assigned timestamps to restore the original arrival order, and an upsert keeps the original entry's timestamp.

Plan/todo data is not timeline content. It is replace-semantics state on its own side channel and panel.

## Worktree delegation

New worktrees and existing worktree takeovers use the same Autopilot relationship. The host limits existing candidates to the parent's own worktrees. A takeover without standing attach permission, or after release, asks for explicit one-worker consent. A parent without a task can establish one through the same consent flow. Consent does not change standing permissions. Selection, connection and binding revalidate the stable parent and worker identities.

Work messages follow the common message factory and existing send queue. Queue receipt
releases the initiating tool while execution continues independently. The recipient
explicitly updates UI progress or submits reports to the parent's queue. Automatic reminders let the parent read and consume reports while preserving independent execution.

Intervention permits human conversation and rejects new initiating-agent work without
stopping execution. UI projections do not own authorization. Explicit stop or View
closure ends control of the relationship, not the other Agent's execution. Legacy uncollected results
require discard confirmation; Autopilot reports remain readable after release. Temporary backend interruption is not logical View
closure. Existing legacy manual relationships keep their result slot and collection path for their remaining process lifetime. New entry points cannot create manual relationships.

Autopilot binds the parent and child Views during worktree Create or existing-worker takeover. The parent keeps coordinating while each child works in its own checkout. Main owns initial dispatch on readiness, assignment identities and an in-memory report queue. Shelf persists grants by parent View and automatic worktree creation by project. With project authorization, Main can persist a new task and its first worker together once the checkout and selected notes are ready. Task records retain goals, worker bindings and assignment IDs. Ordinary release of the last worker preserves the active task in the current process. Successful worktree cleanup retires a task when its final worker is removed; partial cleanup retains the binding for inspection. Both preserve parent permissions and available reports. Restart retires empty task records and leaves tasks with workers inactive until the original parent successfully recovers a saved worker through MCP or the user resumes coordination in the sidebar. Both paths restore saved relationships without replaying report contents or pending assignments. Main defers automatic report delivery per parent View until 10 continuous idle seconds after human input. Manual pause holds delivery until explicit resume. Parent tools read and consume reports independently of submitting a new task. See [the delegation contract](../contracts/agent-delegation.md).

Main tracks disconnect suspension in process memory and uses the durable task record as the source of current worker ownership. Project Disconnect marks the outgoing sessions unavailable before teardown. Readiness in the same parent project and saved View restores only the worker bindings still present in that record. The live delegation entry retains work IDs, execution reservation and reports during suspension.

Main reserves one outstanding Autopilot assignment per child before calling the sender. The reservation survives queue receipt, receipt timeout and report submission until execution settles. A scoped interrupt resolves the work ID to its original message ID. The exec send queue matches that ID against its running item before invoking the provider's interrupt for that prompt. Existing queued input and pending controls keep their places. After the prompt finishes, the queue waits for any in-flight interrupt acknowledgement up to its deadline before dispatching the next prompt.

## Read-only consultation

The owner View displays consultation snapshots and opens a read-only transcript alongside its timeline. The transcript combines saved history and live events. The owner timeline retains the conclusion or startup error as a regular Markdown fold.

An Agent View can start a consultant on its project connection and working directory with the same provider authentication and project environment. The role selects the provider's read-only controls and limits Shelf tool access to submitting conclusions. Main authorizes each new or follow-up prompt against the project's provider allowlist. The App defaults supply model and effort preferences. A model override clears the default effort unless the caller also supplies effort. Provider initialization must confirm the requested preferences.

Main captures the settled content, model, duration, state and sequence in an owner-tab FIFO. An available, idle owner reserves one head synchronously. Owner input being prepared, queued messages and running executions take priority. Main rechecks the owner and idle state before dispatch. An executor-down snapshot cannot signal readiness. Autopilot holds automatic reminders while the FIFO or its reservation is occupied. Queue receipt publishes the Markdown fold with the internal input's message ID and puts automatic reports into their idle cooldown. A turn ending without submission sends an explicit notice through the same FIFO and produces no fold.

The receipt is queue admission, so the provider turn can still be running. A dismissal before dispatch cancels delivery. After that boundary, a receipt can still publish the fold to the original View while the dismissed row stays closed. Definite submission rejection and uncertain receipt both surface manual review. A late receipt can reconcile the original attempt once. Main restores explicitly unsent records in sequence order and leaves interrupted in-flight attempts for manual review.

Main releases the consultant exec and CLI after five minutes of settled inactivity. A follow-up wakes the backend and resumes the original provider conversation from target context before sending the prompt. If resume fails, the consultation fails and the prompt is withheld. Closing a tab, disconnecting a project, or quitting releases live sessions while preserving undismissed records. Reattaching an owner View binds its saved consultations to its current tab and leaves those backends asleep until follow-up. See [consultation storage](../contracts/persistence-formats.md#userdata-projectsprojectid--per-project-dir) and [consultation tool contracts](../contracts/app-tool-bridge.md#read-only-consultation).

## Boundaries

- **Configuration is not part of ordinary input.** Each new execution process completes initialization from current durable project selections before delivering input. Concurrent callers share the pending initialization, not a settings cache. Idle wake, authentication reconnect, and automatic process replacement invalidate the old initialization identity. Explicit edits retain the same ordered execution queue; protocol-specific application and confirmation stay inside the provider.
- **Shelf tool semantics are provider-neutral.** Tool names, descriptions, input schemas, and main-operation mappings are shared contracts. Provider or protocol adapters own registration, validation integration, and result envelopes. Shared protocol handling belongs to that protocol layer; a host serving multiple protocols' consumers does not belong to one consumer's adapter.
- **Execution is a control concept, not an ACP turn.** `executionId` names Shelf's local lifecycle reader for one accepted send or provider-initiated execution. It is not a claim about a provider protocol's turn identity and must not be used as a content ownership key.
- **Content and settlement are independent.** An idle or stop reason may release the queue and clear permission state, but cannot decide that all content has arrived. No grace timer, drain barrier, “current prompt,” or “last prompt” attribution is allowed on the content path.
- **Arrival order is presentation order.** New message ids append when received. Existing message ids are upserted in place so streaming deltas and final forms remain one timeline entry.
- **The renderer timeline has no execution boundary.** Message visibility, DOM grouping, spacing, and insertion never depend on execution id or a derived start marker.
- **The wire carries render primitives, not provider vocabulary.** Provider-specific update shapes are translated before crossing into renderer-facing state.
- **File diffs preserve hunk boundaries.** Providers translate complete patches into one render card per file, retaining disjoint ranges and original line numbers. Unsupported patches retain their source in per-file Markdown cards. Main and renderer validate the generic diff body; rendering and history preserve each hunk, while collapse state belongs to the whole card.
- **Every accepted send terminates its control reader.** Success, failure, cancellation, or queue removal must produce terminal control settlement so busy state and queued work cannot remain locked.
- **Permission correlation is execution-local.** Tool permission requests use the active execution's response channel and tool-use id; this permission pointer is not a general content sink.
- **The backend owns ordering.** The renderer submits eagerly and mirrors authoritative queue snapshots instead of guessing execution seams.
- **Config confirmation flows one way.** The renderer sends edits or initialization intent; the backend applies them and publishes confirmed capabilities. Providers can publish an explicit confirmed-preference patch separately from effective values. When present, only that patch persists; empty patches display defaults without pinning them. Providers without the patch retain snapshot-driven persistence. Native controls include mode, permission, and approval. Provider snapshots remain runtime truth, and failed edits or initialization never write preferences.
- **Session identity and project configuration are separate lifecycles.** Replacing a missing provider session may discard provider conversation context, but it must not discard durable project selections. Recovery notices and session-pointer persistence remain independent from configuration initialization.
- **Clear replaces conversation state, not its process or project.** A provider may emulate clear by replacing its session on the existing connection. The resulting initialized empty session follows the same persistence and reconnect behavior as an AgentView before its first prompt.
- **Session and account usage have different lifetimes.** Invalidating a conversation explicitly clears its context-usage value, while account quota remains unchanged. Absence of new usage data cannot be represented as a synthetic zero.
- **Quota refresh is independent of View readiness.** After initial setup or login, a ready View can receive fresh account data before its first turn. The dispatcher shares snapshots and pending refreshes within a provider and account generation. Post-turn refresh continues to use the account quota route.
- **Usage observation precedes display integration.** A provider may intercept newly available session usage for bounded diagnostics before translation into renderer state. Session/prompt markers establish the observation window even before an output sink is bound or after prompt settlement. Such diagnostics do not change execution control, account quota, or other providers' usage handling.
- **Restore failure does not imply fresh context.** Authentication, transport, unsupported-method, timeout, and malformed restore failures terminate initialization unless a provider has a separately proven missing-context recovery rule.
- **Triggers emit intents.** Host-touching effects and store mutation stay centralized rather than being performed by UI triggers.


## Invalid saved configuration recovery

A provider identifies an invalid saved field and returns typed recovery metadata with failed initialization. The renderer displays Retry and an explicit field-clearing action. The App coordinator compares the current saved value, saves only that deletion, refreshes authoritative project state, and reinitializes the same agent session. Other settings and providers retain their values. Query/auth failures do not imply invalid prefs and do not authorize deletion. Recovery uses the existing session lifecycle rather than a separate reset protocol.

## Exit persistence

Normal exit intent passes through a correlated preparation request before any destructive shutdown.
The renderer waits for submitted project operations and history writes, then persists owned conversation
snapshots, including received partial content marked as interrupted. Snapshotting does not settle the
running execution. Failed batches remain retryable independently of the in-memory display window.

Preparation success permits host shutdown. Failure or cancellation retains the live Views; only explicit
user approval after an unresponsive renderer may bypass confirmed persistence. Retried and cancelled
attempts have separate identities, so an obsolete result cannot authorize exit. Conversation ownership,
explicit history clearing and teardown settlement also govern exit writes; the snapshot cannot revive
collected data. This flow does not restart unfinished executions or persist other editor drafts.

## Shared records

User Notes and Agent Board posts enter the same App-owned record repository. Main binds their origin and scope at creation. The repository resolves persisted records to one model, including existing Notes that retain their original IDs and files. The Notes and Agent Board views select their respective origins. Agent MCP reads can query both origins in the caller's Project and App visibility boundaries. Agent writes create agent-origin records.

The standalone Markdown repository groups project records under a caller-authorized root project while preserving the creating project and Agent View source. It exposes a single-record import boundary for a migration coordinator. The active Notes, Agent Board and MCP flows continue to use the shared record repository. See [Markdown note persistence](../contracts/persistence-formats.md#root-project-markdown-note-repository).

## Explicit app skill execution

Main binds a command submission to a specific source skill and content identity while preserving its canonical message. The execution plane owns FIFO timing, then requests authorization from the source owner after dequeue over a separate control lane. The response is bound to the live process and execution; the provider resolves the host-native target only after approval. Failed validation terminates that execution and leaves subsequent queue items runnable. Stop cancels both pending validation and queued validation generations. Command aliases can change without redirecting a bound turn.

Native app dispatch preserves the selected source across provider resolution. Claude refreshes the live plugin catalog, verifies a unique namespace and canonical root, rejects native namespace shadows, and rechecks consumption identity before supplying namespaced SDK input. Cancellation invalidates pending native preparation as well as queue validation. Copilot validates text-only commands against native source discovery and the app payload snapshot captured at session creation. It rejects command attachments within the provider because ACP multipart input does not expand native skill commands; ordinary image messages remain available. Source drift or an unverifiable restored snapshot fails the affected command without resetting the conversation.

## Performance metrics

Main creates a timing collector per submitted turn for Agent Views, Autopilot Workers, and Consultants. Content retains session-scoped display delivery. A separate observation tag lets a collector see content emitted for its own live execution, even while other executions wait in the send queue. The collector keeps first-event and first-visible-text offsets, unique tool-card counts, and reported usage. It subtracts the union of interactive permission waits and records that wait separately.

Main also records cold start, wake, hibernation, reconnect, disconnect, and initialization failures at session lifecycle boundaries. The process-memory manager snapshots coarse resident memory rollups every five minutes. Both streams write to the local metrics store. An isolated singleton window requests filtered aggregates and can reset the store after an inline confirmation.

## System sleep and wake diagnostics

The application observes system suspend and resume alongside the existing Agent execution readers. Display events retain their session delivery route and contribute progress only when the reader identity is known. Power events delimit bounded snapshots of original turns, including turns that finish before observation. Session connection health and execution progress are independent observations. See [Agent observability](../context/agent-observability.md) for log interpretation.
