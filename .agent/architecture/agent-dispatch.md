---
type: architecture
title: Agent Dispatch
related:
  - architecture/agent-execution
  - architecture/connection-lifecycle
  - contracts/agent-wire-protocol
  - context/connection-health
  - context/agent-config-flow
  - context/agent-core
---

# Agent Dispatch

How one host's many agent sessions are hosted, routed, and kept alive. The concern that varies here is process topology: dispatch (a provider-agnostic front that is always shareable per host) is split from provider execution (the unit that actually runs the CLI). The app process reaches a host over a single channel; on that host a thin long-lived front multiplexes every session for the host, and each session's actual work runs in an execution unit below the front. Sessions are addressed explicitly end to end, so which sessions share an execution unit — versus each getting their own — is a mapping policy, not a second architecture.

> A single-tier fallback (each session getting its own direct front, no shared dispatcher) is retained behind an escape-hatch flag as a temporary safety net for transports not yet exercised on the tiered path. It is scheduled for removal once the tiered path has proven itself on every transport; treat it as transitional, not a parallel design.

## Topology

Antigravity uses the same dispatcher/exec topology for local macOS Apple Silicon and Intel. Main selects a pinned artifact for its process architecture and the executor verifies that architecture’s binary before launch. Its exec owns a pinned official ACP subprocess and a personal-auth connection state. Main validates View identity, delegation authority and input source at the corresponding entry points. The authenticated session receives a View-scoped Shelf tool endpoint, whose requests return through the owning exec to main. Autopilot assignments wait for authenticated session initialization and preference confirmation. Runtime delivery and auth evidence limits are recorded in [agent-providers](../context/agent-providers.md).

Interactive Worktree Create reads Antigravity options through the selected parent View's existing executor from the per-host dispatcher TTL cache. The executor scopes cached publications to its authenticated ACP session and looks up effort options by model. The child confirms the selected preferences in its own session before dispatch.

The Antigravity adapter projects its checklist tool updates into the session driver's plan accumulator. The driver combines that snapshot with ACP drafts and sends the existing plan message to the owning View.

File mention search uses the mounted Agent View's session workspace as its root.
Remote enumeration runs through the session's connector. The provider receives
the resulting text reference through ordinary prompt dispatch and opens the file
under its existing workspace permissions.

A user shell command runs as a connector process owned by the app. Its output
appears in the View timeline. The next ordinary user prompt can use that output
as context via model prompt construction.

```
[App process]  ── holds the user's source of truth; one channel per host ──
      │  addresses every message by session id (sid)
      │
   ═══╪═══  transport boundary (secure channel / subsystem / container / same-machine)
      │
[Per-host dispatcher]  ── ONE thin front per host, spawned on the first session, reused ──
      │  • demuxes by sid: routes each session's traffic to its execution unit
      │  • relays the token stream OPAQUELY (forwards without parsing)
      │  • handles health, caches and account quota
      │  • holds the model/capability cache (outlives any execution unit)
      │  • supervises execution units: liveness, reconnect, backoff
      │  • holds NO provider code (loaded lazily only in the execution role)
      │
      │  demux by sid
      ├─► [Execution unit A]  ── runs the provider harness ──▶ native CLI subprocess
      └─► [Execution unit B]  ── runs the provider harness ──▶ native CLI subprocess
```

The dispatcher and an execution unit are the same deployed artifact selected into a role at spawn; the front role is chosen first and never loads provider modules, so it starts fast and stays a small failure surface. The execution unit is a session-addressed harness: it demuxes by sid too, so it can host one session (the currently deployed shape) or many, without changing the wire between it and the front.

## Two-map hosting

Session hosting reduces to two maps held inside the execution tier:

- **sessions** — one entry per session id, carrying that session's own state.
- **runtimes** — one entry per *runtime key*, each owning a single provider SDK client.

Opening a session resolves a runtime key, gets-or-creates the runtime for that key, and creates the session on it. That key is the entire isolated-versus-shared policy:

- key = the session id → every session gets its own runtime → **isolated** (own client, own CLI each).
- key = provider-plus-account → all of a provider's sessions share one runtime → **shared** (one client, many sessions, one CLI).

Isolated and shared are therefore the same code path with the map holding one entry versus many — a policy knob, not a structural fork. A provider that cannot multiplex a client (one subprocess is one conversation) always keys by session id and falls into isolation automatically, with no special-casing. The currently deployed policy is isolated for every provider; the shared flip is a change of the key function alone.

## Addressing and opaque pass-through

Every session-scoped message on both boundaries carries the session id, and the front routes purely on it. Session-explicit addressing on both boundaries is what lets the front stay a dumb relay: it stamps outbound events with their session id and forwards inbound commands by session id, without understanding their contents. The one hard rule on the streaming hot path is that the front does **opaque pass-through** — it forwards stream data untouched and only intercepts the handful of messages it actually services (a health probe reply, a cache lookup). Parsing the stream would put heavy per-message work on the front and serialize the whole host's throughput through it; keeping it thin is both the performance rule and the stability rule (a thin front has little logic to crash and freezes nothing when it does).

Control operations that require completion use request-correlated command/result pairs over the same opaque route. The execution tier owns the provider-native completion boundary and emits the result; the dispatcher only stamps and relays it. This lets main distinguish an accepted transport write from a confirmed provider action without moving provider semantics into the front.

Unpackaged Antigravity sign-in uses the same session route outside a turn. The provider exec owns the interactive CLI and verifies the resulting credentials through ACP. The renderer initiates the clipboard write and submits the code through the owning View. The dispatcher relays the login events and code without using them as chat content or diagnostics.

## Account quota across Views

The running dispatcher instance and canonical provider define the quota scope, including Views in different Projects. Each dispatcher stores the last reported credits and rate limits independently and forwards quota-only status to its matching Views, including idle Views. New sessions can reuse fields reported in the last 15 minutes without making a quota request. Each direct executor keeps its own quota and refresh cache.

Ready Codex, Copilot and Antigravity Views request a background refresh after initial setup or login. The dispatcher replays a valid snapshot or combines concurrent requests for the same provider and account generation. Antigravity uses a bounded invocation of the pinned CLI at readiness and after execution. The print query uses the CLI's existing sign-in, and ACP context usage stays in the source View.

Codex receives sparse native rate-limit notifications on its session connection. Each notification triggers a full rate-limit read on that connection, with overlapping notifications sharing the in-flight read. The full snapshot preserves other windows when the dispatcher replaces its account-wide rate limits. Executor refreshes retain their original observation time so cached reads cannot replace a newer snapshot.

Claude continues to publish quota from provider events. Adding an active Claude refresh requires verification with a subscription account.

The executor routes quota outside the execution reader so account changes clear the snapshot before older turn results can reach a View. Successful login, credential replacement or removal, and Codex logout clear the account snapshot and advance its generation. The dispatcher rejects in-flight results and cache writes from older generations. When an executor receives the current generation on its next send or capabilities probe, it reopens a provider connection that still holds the previous credentials.

## Health — two tiers

Health is checked at two independent levels, replacing the earlier single per-session heartbeat:

- **Outer (host level)**: the app beats against the dispatcher across the transport. A missed beat means the whole host is unreachable, so every session on that host is severed together — correct, because they share one channel.
- **Inner (per execution unit)**: the dispatcher beats against each execution unit locally on the host. A missed inner beat means that unit is hung (alive but its event loop is blocked — the known post-sleep / network-drop wedge), so only that one session is severed; the front and its siblings are untouched.

The inner tier is required, not optional: without it a wedged execution unit would ride under a dispatcher that keeps answering the outer beat, so the app would see the host healthy while one session is silently stuck. Stream silence cannot substitute for a probe, because an idle session is silent too.

## Connection-centric reconnect

Recovery is framed as reconnecting a session's provider execution, **not** respawning a worker. The dispatcher maintains, per session, a live connection to a provider execution; in isolated mode the execution process is merely that connection's current embodiment. On loss — the process exited ("gone"), or the inner probe went unanswered ("no response") — the dispatcher reconnects the session to a fresh execution. Because the conversation is persisted (via the provider's own resume identifier), the reconnected execution resumes the same logical session rather than starting a new one. This framing generalizes to shared hosting (reconnect to the client) where "respawn a process" would not.

Ordering is fail-loud FIRST, then reconnect. When an execution unit goes down, the dispatcher signals the loss up to the app **before** opening a fresh unit: each in-flight Shelf execution on that session is failed loudly (the user sees the interruption, the spinner unsticks, and any open permission prompt is cleared) before the replacement is brought up and the mapping updated. In-flight provider work is lost; recovery resumes from the last provider-committed boundary, never a silent gap. Repeated reconnect failures back off with increasing delay up to a cap; past the cap the dispatcher stops and the host degrades to the ordinary disconnected state.

## Cache lives on the dispatcher

The model/capability cache belongs on the dispatcher, one level above any execution unit, because the dispatcher **outlives** individual executions — executions come and go per session, the per-host front persists. So the first execution to need the data fetches it, writes it back to the front, and every later execution (even for a different project on the same host) reads it from the front. Cross-project sharing works because cache lifetime is decoupled from execution lifetime, not because executions talk to each other. The cache is cache-aside: the front is a passive store that answers hit or miss but never fetches — the requesting execution fetches on a miss and writes the result back. Every entry carries an age and is expiry-bounded; a coarse time-to-live is intrinsic (any cache entry must define "how old is too old"), which matters because a session freezes its capability list for its lifetime, so without a backstop a stale entry would freeze a session indefinitely.

## Dispatcher lifecycle

The dispatcher is ondemand: spawned lazily by the first session to a host, reused by later sessions, and torn down after the last session closes plus an idle grace window (a reopen within the window reuses the warm front and its hot cache). There is no daemon self-respawn — on a remote nothing supervises the front itself, and by design it dies with its owning app's channel. Its death is therefore not a novel failure mode: it degrades to the existing host-level disconnected state, coarser only in that all of that host's sessions disconnect together. Recovery is the ordinary path — the user retries (or opens a session), which spawns a fresh front. This mirrors the pre-existing per-session crash experience; it is retry-driven, not automatic, on purpose.

## Boundaries

- **Optional Shelf tools fail independently of the Agent.** Execution-owned startup attempts publish session-scoped availability through the normal host relay and app state boundary. The view displays that state without deriving it from conversation content, readiness, or provider identity. A failed startup removes the optional endpoint, never its authentication; unaffected Agent capabilities remain usable. This state is not continuous service health.
- **Project signing authority stays in the app.** Each Project owns one in-memory signing identity for the app run. Execution endpoints receive only a public key and a grant scoped to their trusted session and fresh endpoint identity over the existing control channel. Provider adapters translate that grant into their connection format; neither the renderer nor the dispatcher owns signing authority. Endpoint shutdown ends acceptance, and execution replacement requires a fresh grant.
- **Provider identity is resolved before tab creation.** Explicit opens require a registry member; implicit and connect-time opens use only a registry-valid project default. Missing or unknown defaults create no AgentView and never fall back to another provider.
- **Persistence remains raw while runtime views are narrowed.** Unknown provider ids may remain on disk for round-trip preservation, but the project-state boundary exposes only live registry members to UI and dispatch consumers.
- **Dispatch is always shared per host; execution sharing is a resolved policy.** The front is provider-agnostic and always one per host. Whether a session reuses an execution unit or gets its own is decided from the provider's declared multiplex capability at open time, expressed entirely as the runtime-key function — no global hard-coding, no user-facing toggle.
- **The front stays thin by construction.** It must not load provider or SDK code; provider modules load lazily only in the execution role. A front that eagerly imported providers would carry their weight and crash surface despite never running them.
- **The front relays, it does not process.** Opaque pass-through of the stream is mandatory; the front peeks only what it services locally (health reply, cache lookup) and never parses render primitives.
- **Cache belongs to the front, not the client.** It is the only home that spans executions for every provider, including non-multiplexable ones; a client-level copy is at most redundant, never the source of truth.
- **Reconnect is connection-centric and fail-loud-first.** The session's execution unit is reconnected from persisted state; the loss is surfaced before the replacement comes up, so dropped in-flight work is always visible.
- **Front death is an existing state, not a new blast radius.** It collapses to host-level disconnect and recovers by user retry; there is no daemon supervising the daemon and none is added.

## 初始化模型恢復

Provider 判定已保存模型不可用 → capabilities RPC 回傳原錯誤與恢復能力 → main 保留結構化資訊 → renderer 的初始化失敗頁呈現恢復操作。傳輸層只攜帶 metadata，不理解模型清單或替換策略。

使用者選擇恢復 → 中央 renderer coordinator 核對最新 project/provider/model → 保存僅刪除 model 的設定 → 刷新 canonical project → 以原 session identity 重新初始化。保存與刷新完成前不 init，失敗保留可見錯誤；已移除 tab 的結果不重新開啟 tab。Provider 成功回報的新 capabilities 才同步實際模型回 prefs，舊 snapshot 不因 prefs 變更而重新發布。
