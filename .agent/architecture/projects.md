---
type: architecture
title: Projects
related:
  - context/projects
  - contracts/projects
---

# Projects

Project configuration has one durable authority in the main process. Persisted documents are decoded into a current canonical project collection before any consumer sees them; renderer runtime state is a second layer composed by project identity.

## Flow

```text
Persisted project document
  -> opaque file read
  -> version-aware loader and canonical validation
  -> ready main project repository
       -> main project queries
       -> project operation boundary
            -> renderer repository client
            -> mutation coordinator
            -> canonical collection reconcile
            -> canonical Project + runtime-by-project-id
            -> flat readonly ProjectView
            -> components

Canonical project mutation
  -> enqueue operation intent, not a prebuilt project snapshot
  -> read latest canonical base inside the serialized operation
  -> compare editor original values or apply a named background operation
  -> construct candidate collection
  -> for add: reject an effective target already in the canonical collection
  -> format newest document
  -> atomic replace
  -> publish main canonical collection
  -> authoritative renderer refresh

Ordered startup templates
  -> connect handler, index order
       -> Terminal template -> terminal runtime tab
       -> Web template -> web runtime tab
       -> Agent template -> live-registry validation -> agent runtime tab

Quick Command execution
  -> resolve current or named runtime tab
  -> Terminal -> terminal input
  -> Agent / Web / missing -> visible refusal + diagnostic

Folder selection
  -> derive lexical effective target
  -> scan reconciled project order
       -> match: activate first project -> connect only when it has no runtime tabs
       -> no match: add intent -> canonical project mutation

Visual project order + runtime tab presence + transient filter mode
  -> visual-group connectivity
  -> visible real project indices
  -> sidebar rows / directional project navigation
       -> displayed row labels + explicit search query
       -> transient matches + candidate navigation
       -> explicit candidate activation -> active project
```

## Attention Queue ownership

Each renderer projects blocked Agent actions from the project presentations it owns. Main validates the reporting frame and destination tab, keeps the app-wide order and broadcasts summaries. Main deduplicates a worker that has both a parent sidebar row and an open Agent view, keeping the open view as the destination.

During project handoff, the registry keeps the outgoing snapshot visible and suspends navigation for the moving project. After presentation READY, the new owner processes the buffered Agent events before replying to the snapshot request. Main replaces the outgoing contribution with that reply. A live source keeps its ordering identity across the transfer. Renderer loss removes its contribution immediately. Destination confirmation rechecks the snapshot and ownership before main focuses a window.

## Boundaries

Versioned loading also migrates provider-specific saved selections into the canonical shape; provider connection consumes only that shape. Loading leaves the on-disk source intact. The next durable mutation saves the current version. SSH passwords are discarded at the codec boundary. Authentication takes a transient password separately from project creation and typed connection configuration.

The persistence boundary alone understands raw bytes, legacy/current persisted shapes, schema versions, formatting, atomic replacement, and the nonempty-to-empty backup guard. Missing files produce an empty canonical collection; malformed or unsupported documents fail before a repository becomes ready.

The main repository owns canonical identity, defaults, grouping/order invariants, durable project-level mutations, and main-process queries. New project creation rejects an effective target already present in the canonical collection, while document loading and project save/update do not apply retroactive target validation. The repository publishes a candidate collection only after persistence succeeds. Removed-project session, history and storage cleanup is post-commit work with an explicit retry result, not part of the config transaction. Parent removal includes all registered descendants in one config transaction, with the confirmed membership checked before commit. Main cleanup and Agent session capture cover every member; group retry visits only unfinished cleanup. Git checkouts and branches are outside this registration-removal operation.

The canonical startup list is non-empty and is the only connect-time tab authority. Agent rows reference stable conversation records, independently of runtime mounting. Multiple Views may share a provider, never a conversation identity. Provider availability remains a runtime registry concern. Manual Agent creation registers a fresh conversation with a project-scoped name and empty saved preferences before mounting. The renderer uses the saved name to construct its runtime tab label, and saving to startup preserves the same identity. A startup or live runtime reference retains its conversation; an unreferenced conversation is collected after runtime teardown and history writers settle. Quick Commands remain Terminal-only.

Conversation preferences are separate from startup layout. Background reports target the stable conversation identity and cannot make an editor's unchanged layout stale. Editing an existing row retains its identity unless its provider changes; new/replaced Agent rows receive new identities atomically with the layout commit. Removing a startup reference retains a still-mounted conversation until close. Startup collection handles records left unused after interrupted runtime lifetimes.

Collection shares the per-project mutation queue with startup edits and View creation. It deletes owned client history before forgetting canonical metadata, preserving retry inventory on failure. Main records each affected session in the history database before committing Project config removal. After commit, main removes the corresponding rows and prevents late writes from restoring them. Startup reconciles interrupted deletions against canonical Project and View ownership. Unknown history without ownership evidence is never swept; provider-native conversation storage is outside this flow.

The renderer repository client is a stateless operation adapter private to the App-side coordinator. A successful mutation is followed by an authoritative collection query; only that result is reconciled into renderer state. A failed mutation leaves the current renderer collection unchanged, while a post-commit refresh failure retries only the query.

Project edits have a separate draft lifetime. Opening the editor captures original editable values;
runtime and canonical refreshes do not replace the draft. Save submits only changed fields with their
original values. Main rejects an entire edit only when a submitted field differs from both its original
and requested value, leaving unrelated background changes intact. Conflict feedback retains the draft
and permits explicit reset from refreshed saved values. The editor waits for save/refresh completion
before closing and ignores completion from an obsolete edit session.

Terminal Shell is a project draft field with the same per-field conflict check. Saving it affects new Terminal tabs. Worktree creation copies the canonical parent's override at registration. A registered child and its parent then own separate saved values.

Agent reports, session bindings, startup-tab appends and conditional preference removal carry their
operation meaning rather than caller-built maps or arrays. Comparison and merging belong to main's
existing write serialization. Renderer update ordering includes recovery and refresh so a failed older
report cannot retry after a newer report; it is per project and does not lock config while editing.

The renderer project store owns runtime/reactive state: tabs, active tab, split tab, folder validity, active/editing project identity, notices, and connection health. Runtime state is preserved by project id when a fresh canonical collection is reconciled. Folder selection compares effective targets against current project views and emits either an open-existing or add intent; App owns activation, conditional connection, and repository side effects. Components do not know persisted schema or call project-config operations.

Sidebar visibility is a projection over authoritative visual order, not a second project collection. Project Search operates only on that projection and its displayed row labels; it does not remove or reorder rows, and its transient candidate does not become the active project until explicit activation. Stable mounted-view order is deterministic by project identity so reorder, insertion, or deletion cannot remount unaffected terminal, agent, or web subtrees.

The Shell mounts all main-window project sessions in one DOM. Stable project and tab keys preserve live terminals, Web guests and Agent sessions across selection and sidebar reordering. The active project and pane determine which mounted views are visible. Sidebar rows subscribe to the Agent activity for their own tabs so background execution updates the rail and tooltip.

Main sends Autopilot worker open and remove requests to the Shell. It waits for the worker session to become available before delivering the assignment. A worker can receive and process the assignment in a hidden Agent view while the active project keeps input focus. The native Stop delegation confirmation returns the user's selection to the initiating Shell.


## Notes storage during Project removal

When a worktree's root remains live, the Notes service completes cutover while the canonical snapshot still includes the worktree. The Project repository stages local cleanup intentions before saving the removal. A whole-root removal stages the authorized group directly. Post-commit cleanup uses the root Notes queue to serialize local removal with Note operations. Restart recovery checks the persisted configuration before allowing any pending storage removal. Notes access resolves ownership from the live canonical collection.
