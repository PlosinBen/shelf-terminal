---
type: contract
title: Agent Wire Protocol
related:
  - contracts/agent-routing
  - contracts/process-memory
  - context/agent-ui
  - context/agent-config-flow
---

# Agent Wire Protocol

The line-delimited JSON message stream from `agent-server` → main process: each message is one `OutgoingMessage` discriminated by `type`. `executionId` addresses execution control only; conversation content is session-scoped and can carry a separate metrics observation marker. The authoritative definition is `OutgoingMessage` in `src/agent-server/providers/types.ts`; main parses each variant in `parseRemoteMessage` (`src/main/agent/remote.ts`) and dispatches to renderer IPC in `src/main/agent/index.ts`.

## Envelope — `WireEnvelope`

Source: `WireEnvelope` in `src/agent-server/providers/types.ts`. `wrapSendForExecution` stamps execution-scoped control and status events, but strips `executionId` from renderable `message`, `stream`, `error`, and `task_event` output. Providers receive a send closure and do not need to know Shelf's execution id.

| Field | Type | Notes |
|-------|------|-------|
| `executionId` | `string?` | Shelf control routing key. Main's `createExecutionDispatcher` (`src/main/agent/execution-dispatcher.ts`) routes status and permission control to the registered execution reader. Content and session-level lanes omit it intentionally. |
| `parentToolUseId` | `string?` | Only on `type: 'message'` (msgType `reply` \| `fold_*`). Set when the message was emitted BY A SUBAGENT (Task/Agent tool); value is the outer Agent tool_use's `msgId`. The renderer's linear timeline nests the message under an earlier matching card (absent/missing = fail-visible at top level). Claude threads the SDK `parent_tool_use_id` (incl. the tool_result re-emit); a subagent is also dropped from the background-tasks panel. See background-tasks#7. |

Main mints `executionId` (`e-${randomUUID().slice(0,8)}`) at `query()` entry and registers the execution **before** the `send` reaches agent-server, so early control events have a destination. The reader ends on terminal `status.state:'idle'`; this settlement releases control state and the next queued send, but does not close the session content sink.

```jsonc
{ "type": "status", "executionId": "e-1a2b3c4d", "state": "streaming" }
```

## Performance metrics observation

Execution-produced `message`, `stream`, and `error` events can carry `metricsExecutionId`. Main uses the marker to observe the event for a live turn while preserving session-scoped display routing. Background-task events carry neither observation nor execution ownership. A terminal queue-cancellation status can carry `metricsExecutionAborted: true`; main uses it to classify the cancelled turn.

## Shelf startup status — `type: 'shelf_mcp_status'`

Source: `ShelfMcpStatus`, `SHELF_MCP`, `SHELF_MCP_STATE`, and `SHELF_MCP_FAILURE`
in `src/shared/shelf-mcp.ts`. Session-scoped, no execution id; dispatcher mode
adds the normal `sid` envelope. Main validates and projects only public fields.

```json
{ "type": "shelf_mcp_status", "status": { "state": "unavailable", "reason": "authorization" } }
```

`status` is `{ state: 'available' }` or `{ state: 'unavailable', reason:
'authorization' | 'listener' | 'startup' }`. This reports HTTP host startup only,
not provider connectivity or runtime health. No credential/error text is carried.
Main forwards through `IPC.AGENT_SHELF_MCP_STATUS`; the renderer mirrors per-tab
state independently of conversation messages and initialization readiness.

## Render-primitive messages — `type: 'message'`

Provider adapters translate SDK events and tool or slash results into Shelf render primitives before sending timeline content. The renderer uses `msgType` and the body shape to display the entry. Native event kinds such as thinking, tool use, and slash responses stay within the provider adapter.

The renderer-facing timeline entries. One wire `type: 'message'`, discriminated by `msgType`. These messages are session-scoped and MUST NOT carry `executionId`. Main's `buildAgentMessagePayload` translates each into the canonical `AgentMessage` union (`src/shared/types.ts`). Unknown `msgType` → main returns null and drops the message.

`msgId` is the universal identity key (provider-minted). A first-seen `msgId` appends at its arrival position; later events with the same `msgId` update that entry in place. Therefore a newly minted logical message id MUST be unique against the session's persisted history, including after provider-process restart and session resume; a process-local counter is insufficient. Stream chunks (see [stream](#stream--type-stream)) share a `msgId` with their eventual finalize so the renderer accumulates them into one entry. For `fold_*` tool messages providers typically reuse the SDK `toolUseId` as `msgId` (pending → completed upsert).

The shared ACP session driver scopes each stream card to a unique prompt, its content role (thought or reply), and its original ACP `messageId`. One provider step can therefore create both cards. ID-less chunks use the inferred segment within that prompt and role. The tool namespace uses the invocation's originating prompt and `toolCallId` for both initial and partial updates, including late results after prompt settlement while the same router remains active. Permission responses continue to use the original ACP `toolCallId`. Local history keeps its stored IDs. ACP load replay consumes metadata without re-emitting history cards.

The renderer-side `AgentMessage` adds a renderer-only `user` variant (never emitted by providers) and an optional `streaming?` flag (set only while `reply` / `fold_text` receive deltas). `plan` is **not** in this union — it is a state side-channel (see [plan](#plan-side-channel--type-plan)).

### Inline variants — `reply` / `note` / `system` / `error`

Pure inline content, single `content` field.

| Field | Type |
|-------|------|
| `type` | `'message'` |
| `msgId` | `string` |
| `msgType` | `'reply'` \| `'note'` \| `'system'` \| `'error'` |
| `content` | `string` |

Rendering (per agent-ui#5): `reply` = assistant markdown reply (streams); `note` = one-line dim italic, renderer draws the leading `▸` marker (provider sends pure content); `system` = framework/SDK inline notice (config-edit dividers land here); `error` = inline red provider-business-layer error.

Completed `reply` Markdown, including restored replies, presents a persistent **Copy inline code** button at the end of each unlinked inline snippet. The button copies the rendered snippet's full plain text. The text remains selectable, links retain their own behavior, and workspace Tab handling still applies. Streaming replies and other Markdown surfaces omit this inline control. A standalone `pre > code` block retains its **Copy code block** button and preview behavior, including copy for single-line blocks. In replies, these controls become available when streaming ends.

```jsonc
{ "type": "message", "msgId": "msg_07", "msgType": "note", "content": "Reading config files" }
```

### Foldable card variants — `fold_text` / `fold_code` / `fold_markdown` / `fold_diff`

An explicit `fold_code` body `{content: ""}` with no nonempty `details` or nested children renders as a header-only summary: no chevron, toggle or empty controls. Nonempty `details` keeps the card expandable even without output. Error and execution indicators remain visible. An absent body is distinct (pending or pure failure), and later nonempty content restores normal folding. Providers must not omit the body to represent a settled empty result. File labels describe the operation while body format follows available evidence (agent-ui#15).

Collapsible cards share the `FoldBase` header (`src/shared/types.ts`). Each variant defines its body format. A failed card with details opens automatically on the first failure per mount. Later failure snapshots preserve the user's expansion choice. The red `errorMessage` banner stays visible outside the collapsible body. A failure may include a body with partial output or omit the body.

Common fields (all four):

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'message'` | |
| `msgId` | `string` | |
| `msgType` | `'fold_text'` \| `'fold_code'` \| `'fold_markdown'` \| `'fold_diff'` | |
| `label` | `string` | Required — main drops the card if missing. |
| `subtitle` | `string?` | Full string; renderer CSS-truncates + `title=` tooltip. |
| `details` | `string?` | fold_code only: separate copyable detail text. When present, subtitle stays in the header; an empty string suppresses the detail block. When absent, legacy subtitle-as-details behavior is preserved. Main, renderer and history retain this optional field. |
| `errorMessage` | `string?` | Marks a failed card and supplies its visible error summary. |
| `execution` | `{state, exitCode?}?` | Optional fold_code operation outcome. State is pending / running / succeeded / failed / declined / interrupted / unknown, defined by `EXECUTION_STATE` in `shared/agent-execution.ts`. Exit code is an optional signed 32-bit integer; absence is not zero. |

Execution metadata is independent of body/error text. Main and renderer validate it; malformed or contradictory metadata logs IDs and becomes unknown without dropping the body. Legacy messages without metadata retain legacy rendering and history behavior; no text parsing or history migration supplies synthetic success. Badges remain visible when the body is collapsed. `interrupted` requires explicit operation-level evidence; turn end or exit 130 alone is insufficient.

For the same fold_code msgId, subsequent output may update the body while an established terminal outcome remains stable. Conflicting terminal outcomes warn and retain the first result. Missing body/subtitle/details on metadata-bearing partial updates preserves previously received fields; explicit empty values can clear content. Unknown can be corrected by a later final result but cannot return to pending/running. On execution idle, unfinished metadata-bearing operations become unknown; exit snapshots and history reload also mark pending/running as unknown even with partial output. Exit snapshots do not mutate the live operation state.

Body shape per variant:

| `msgType` | `body` shape | Render |
|-----------|--------------|--------|
| `fold_text` | `{ content: string; tone?: 'muted' }?` | wrapped plain text (reasoning/prose); streams; `tone:'muted'` renders dim |
| `fold_code` | `{ content: string }?` | monospace `<pre>`, markdown intentionally NOT parsed (shell stdout, file contents) |
| `fold_markdown` | `{ content: string }?` | rendered markdown (slash output, MCP rich text, fenced code) |
| `fold_diff` | `{ diff: AgentDiff }?` | side-by-side diff; legacy strings or independently aligned hunks |

```jsonc
{ "type": "message", "msgId": "tool_abc",
  "msgType": "fold_diff", "label": "Edit src/app.ts", "subtitle": "src/app.ts",
  "body": { "diff": { "oldString": "const a = 1", "newString": "const a = 2" } } }
```

`AgentDiff` in `src/shared/agent-diff.ts` also accepts `{ hunks: Array<{ oldStart,
newStart, oldLines: string[], newLines: string[] }> }`. Each hunk renders separately
with its original line numbers and a range heading; the entire file shares one
card and the existing File Diff display setting. Omitted lines between hunks are
never joined into synthetic contiguous text. `[]` means zero lines; `[""]` means
one blank line. Legacy `{ oldString, newString }` bodies retain their existing
rendering, including persisted history.

Hunks must be nonempty, ordered, nonoverlapping, with equal omitted gaps on both
sides. Starts and computed bounds are safe integers; nonempty sides start at 1
or later, while zero-line sides use unified-diff insertion positions (0 allowed).
Lines contain no CR/LF, and both sides cannot be empty. The two body formats cannot
be mixed. Main and renderer validate the complete body with `readAgentDiff`;
invalid data logs the message id/reason and displays `Invalid file diff data`,
without silently dropping individual hunks or leaving a pending card. An absent
body remains a valid pending card. A failed File Diff retains the existing error
banner and hides its diff body.

History saves either body shape unchanged; no database migration is needed.
New clients read legacy bodies; old clients are not promised compatibility with
hunks. Deployment uses the existing app-version-matched agent-server bundle.

```jsonc
{ "type": "message", "msgId": "tool_def",
  "msgType": "fold_code", "label": "Bash", "subtitle": "npm run typecheck",
  "errorMessage": "exit 1", "body": { "content": "Type error on line 4" } }
```

## stream — `type: 'stream'`

Incremental delta chunks for a streaming `reply` / `fold_text`. Session-scoped; MUST NOT carry `executionId`. The renderer appends the first chunk as a placeholder and accumulates later chunks by `msgId`; an eventual finalize `message` with the same id updates that entry.

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'stream'` | |
| `msgId` | `string` | Ties the chunk to its finalize `message`. |
| `streamType` | `'text'` \| `'thinking'` | Wire vocabulary kept for back-compat: `'text'` finalizes as `reply`, `'thinking'` as `fold_text`. |
| `streamDiagnostic` | `{ sessionId: string; runId: string; executionId: string }` **?** | Antigravity ACP identifiers forwarded to renderer for logger correlation. The nested `executionId` is metadata. Routing and card identity continue to use the session sink and `msgId`. |
| `content` | `string` | Delta chunk (append). |

```jsonc
{ "type": "stream", "msgId": "msg_07", "streamType": "text", "content": "partial " }
```

## status — `type: 'status'`

Execution busy-state and usage updates reach `IPC.AGENT_STATUS`. `state:'idle'` closes the execution reader, clears execution-scoped UI/permission state, and permits queue progress. The executor sends account quota through the session route without `executionId` or `state`. Context usage, turn costs and tokens continue to use the source session's status route.

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'status'` | |
| `state` | `'streaming'` \| `'idle'` **?** | Optional — an executionId-less credit-only status omits it. |
| `model` | `string?` | Per-execution resolved model — display is intent-driven via capabilities, not this (agent-config-flow#4). |
| `sessionId` | `string?` | |
| `runningDetail` | optional string or null | Provider-reported activity for the current turn. Explicit null clears it. |
| `costUsd` / `inputTokens` / `outputTokens` / `numTurns` | `number?` | |
| `contextUsage` | `StatusSegment \| null?` | `{ text, severity? }` updates session context usage; explicit `null` clears the previous session's value; omission leaves it unchanged. |
| `rateLimits` | `StatusSegment[]?` | Account rate limits. An empty array clears the value. |
| `credits` | `StatusSegment \| null?` | Account credits, including Copilot premium requests. `null` clears the value. |

Account segments may carry `quotaDescription?: string` and `resetAt?: number` in Unix epoch milliseconds. Main uses the same parser for `credits` and `rateLimits` on dispatcher and direct transports. It retains legacy segments without a timestamp and drops an invalid timestamp while retaining the segment. A valid timestamp is a positive integer within the ECMAScript Date range. Provider adapters send a timestamp for a known future reset of a limited quota and continue to format the compact text and severity. Remaining quota of 20% or less is critical. Above 20% through 50% is warning. Explicit provider warnings and restrictions can raise the severity. Shared snapshot replay preserves the timestamp. Provider caches for formatted quota use namespace version 3.

Omitted account fields retain their previous values. The dispatcher stamps `send` and `get_capabilities` with `accountGeneration` for the provider registered by `open_session`. The exec attaches that generation to quota status and account cache requests. `accountQuotaAt` preserves the original timestamp of cached results. An exec emits `accountChanged:true` with explicit clears after a successful account change. The dispatcher consumes these internal fields and sends quota-only `status` frames to matching sessions.

After accepting ready capabilities for a signed-in Codex, Copilot or Antigravity View, main sends `refresh_account_quota` with `provider` and `appId`. Capability previews do not send this command. The dispatcher replays a nonempty quota snapshot within its 15-minute validity window, or stamps the refresh with the current `accountGeneration` and a `requestId`. Concurrent requests for the same provider and generation share that refresh. The exec sends quota through the usual `status` route and emits the internal `account_quota_refresh_complete` with the same `requestId` even when no quota is available. A direct executor uses its own account cache.

`contextUsage` and `credits` have different lifetimes. A conversation-session replacement emits
`contextUsage:null` without clearing account-level `credits`; it does not emit a synthetic `0%`.

## capabilities — `type: 'capabilities'`

Dual-purpose: a one-shot RPC response carrying `requestId` (matched in main's `onResponse` map), **or** an unsolicited session update (model/config change, model promotion). Full field shape is `Partial<ProviderCapabilities>` plus `currentModel` / `currentEffort` / `currentPermissionMode` — see `ProviderCapabilities` in `src/agent-server/providers/types.ts`. Forwarded to `IPC.AGENT_CAPABILITIES`; execution-less updates intentionally use the session sink.

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'capabilities'` | |
| `requestId` | `string?` | Present ⇒ RPC response; absent ⇒ unsolicited broadcast. |
| `error` | `string?` | |
| ...`ProviderCapabilities` | — | `models`, `permissionModes`, `permissionControl`, `effortLevels`, `slashCommands`, `authMethod?`, `authRequired?`, `confirmedPrefs?` |
| `currentModel` / `currentEffort` / `currentPermissionMode` | `string?` | |

`authMethod` is the renderer-facing authentication capability defined authoritatively by `AuthMethod` in `src/shared/types.ts`. For `kind:'sdk-managed'`, `loginCommand` is the explicit command that the renderer may launch only after the user clicks Log in; commands embedded in `instructions` are display text and are never executable authority. The launch intent stays renderer-local: App opens a terminal tab in the originating agent tab's project, and the normal PTY spawn path runs the command on that project's connection.

`permissionControl` is a strategy discriminator:

- `{ strategy: 'shelf' }` uses canonical `permissionModes` / `currentPermissionMode`; a legacy wire payload that omits the field defaults to this strategy.
- `{ strategy: 'native', mode?, permission?, approval? }` carries at most one descriptor of each kind. A descriptor is `{ label, description?, currentValue?, currentDisplayName?, options }`; each option is `{ value, displayName, description? }`. Values are opaque provider ids and must round-trip unchanged.

For native state, a provider update or successful config response publishes the full relevant descriptor snapshot. Consumers replace from that truth instead of retaining stale options/current values. Missing unadvertised controls are omitted; malformed advertised controls fail loud.

### 初始化失敗與恢復資訊

Authoritative types: `AgentInitRecovery` / `AgentInitRecoveryKind` in `src/shared/agent-init-recovery.ts`, capabilities response in `src/agent-server/providers/types.ts`, and `AgentInitStatus` in `src/shared/types.ts`.

Capabilities RPC 失敗保留 `error` 字串，可附 `recovery: { kind: 'clear_saved_pref', key: ConfigEditKey, savedValue: string, label: string }`。`key` 必須在共享 `CONFIG_EDIT_KEYS` 中，`savedValue` 是失敗時的已存值。舊 `{ kind: 'clear_saved_model', model: string }` 仍可解碼，於復原 transaction 邊界轉為 model selection。未知／不合法 metadata 必須 log，不能用來刪除設定；缺少 recovery 時仍提供一般 Retry。

Renderer 的 `agent:recoverPref { tabId }` 與 `agent:retryInit { tabId }` 是交給 App 的本地意圖。普通 Retry 先 refresh，不刪設定。清除操作比對最新 project/provider/key/value，只有值仍相符才刪除指定欄位，保存／refresh 成功後沿用原 sessionId 的 destroy/init；不變更其他 Prefs，不新增 reset wire 指令。starting、ready 或新普通失敗均清除舊 recovery。

`confirmedPrefs?: Partial<AgentPrefs>` 由 capabilities 傳遞使用者明確選擇的確認結果。欄位存在時 renderer 只保存該 patch，空物件不保存任何有效預設值；欄位省略時維持既有 snapshot 同步。`currentDisplayName` 是不可提交的展示文字，供 custom policy 或未具名的有效設定使用，不必加入 options。

## plan side-channel — `type: 'plan'`

State update ("current plan = X"), NOT a timeline entry. Replace-semantics; empty `content` hides the panel. Forwarded to `IPC.AGENT_PLAN` → `agentTabStore.currentPlan` (never the message timeline). See agent-ui#1.

| Field | Type |
|-------|------|
| `type` | `'plan'` |
| `content` | `string` |

## picker_request — `type: 'picker_request'`

Agent-initiated multi-question structured form (Claude `AskUserQuestion`; the Copilot elicitation path was native-SDK-only, not yet rebuilt on ACP — deferred). Forwarded to `IPC.AGENT_PICKER_REQUEST`. Renderer resolves via `AGENT_RESOLVE_PICKER` IPC with a `PickerResolvePayload` (`{ answers: Array<string | string[]> }` index-aligned with `prompts[]`, or `{ cancelled: true }`). Full shape in `src/agent-server/providers/types.ts`; main validates each prompt in `parseRemoteMessage` (drops the whole message on a malformed prompt).

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'picker_request'` | |
| `id` | `string` | Provider-minted; echoed back via resolve. |
| `prompts` | `Array<{ question; header?; multiSelect; options[]; inputType?; currentValue? }>` | one entry per question |
| `prompts[].options[]` | `{ label; description?; preview? }` | |
| `prompts[].inputType` | `'text'` \| `'number'` \| `'integer'` \| `undefined` | set ⇒ free-text input |

See agent-ui#3 for the channel-ownership rationale (kept separate from permission).

## permission_request — `type: 'permission_request'`

Execution-scoped tool-permission prompt. Does NOT enter the content queue — the dispatcher invokes that execution's `permissionHandler` directly. Forwarded to `IPC.AGENT_PERMISSION_REQUEST`; renderer answers via `AGENT_RESOLVE_PERMISSION`.

| Field | Type |
|-------|------|
| `type` | `'permission_request'` |
| `toolUseId` | `string` |
| `toolName` | `string` |
| `input` | `Record<string, unknown>` |
| `constraints` | Optional `PermissionPromptConstraints` from `src/shared/permission-controls.ts`: `{ defaultToDeny?: boolean; allowSession?: boolean }` |

`defaultToDeny: true` selects Deny when the prompt opens; Enter alone therefore denies. `allowSession: false` removes Allow for session. Missing constraints preserve the normal Allow once / Allow for session / Deny choices and initial Allow once selection. Each toolUseId mounts a fresh selection state.

Claude maps `canUseTool.defaultToNo` and `suppressAlwaysAllowRule` into these rendering constraints. Its callback also rejects a session-scoped answer when session approval is forbidden, logs the tool identifiers, and returns deny without adding an allow rule. Hiding an option alone is not enforcement. Explicit once approval remains available; existing bypass and separately gated Shelf tools retain their existing paths.

## error — `type: 'error'`

Session-scoped transport/business error. It MUST NOT carry `executionId`; main logs it and forwards it as an inline `error` timeline message (`IPC.AGENT_MESSAGE` with `{ type:'error', content }`). Execution failure still settles separately through status/control.

| Field | Type |
|-------|------|
| `type` | `'error'` |
| `error` | `string` |

Claude 的 `session_writes_lost` 也使用此 session-scoped error：只通知保存問題，不附 executionId、不更改已完成回覆或 idle。訊息依 transcript/config 遺失分開描述；詳細 session IDs 與錯誤碼走 logger。

## auth_required — `type: 'auth_required'`

Execution-scoped signal that the remote lost credentials. Forwarded to `IPC.AGENT_AUTH_REQUIRED`.

| Field | Type |
|-------|------|
| `type` | `'auth_required'` |
| `provider` | `string` |

---

## Session-level lanes (executionId-exempt)

`message`, `stream`, `error`, and the following side channels are routed by `createExecutionDispatcher` **before** execution lookup into session sinks. They MUST NOT carry `executionId`: session content can arrive after an execution reader settles and must remain visible. There is no drain/barrier or fallback attribution to a current/last execution.

### task_event — `type: 'task_event'`

Background-task update. Provider-agnostic. Routed via the `onTaskEvent` sink → `IPC.AGENT_BACKGROUND_TASKS`. Body is a `TaskEvent` (`src/shared/types.ts`).

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'task_event'` | |
| `kind` | `'started'` \| `'updated'` \| `'progress'` \| `'done'` \| `'snapshot'` | |
| `task` | `NormalizedTask?` | present for started/updated/progress/done |
| `tasks` | `NormalizedTask[]?` | present for `snapshot` (authoritative full list, reconciles drift) |

`NormalizedTask` = `{ id; type; label; status; command?; summary?; done; error? }` (see `src/shared/types.ts`).

```jsonc
{ "type": "task_event", "kind": "progress",
  "task": { "id": "bash_1", "type": "shell", "label": "build", "status": "running",
            "command": "npm run build", "summary": "compiling…", "done": false } }
```

### queue — `type: 'queue'`

Server-owned send-queue snapshot (agent-server serializes turns and owns the queue). Full ordered snapshot of in-flight client sends, re-emitted on every change. Routed via the `onQueue` sink → `IPC.AGENT_QUEUE`; the renderer mirrors it (optimistic chips reconciled against this authoritative list). Non-array `items` is logged and ignored (an empty snapshot would wrongly drop chips).

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'queue'` | |
| `items` | `AgentQueueItem[]` | each `{ clientMsgId: string; state: 'queued' \| 'running' }` (`src/shared/types.ts`) |

### auth_login_prompt / auth_login_done — interactive OAuth login

Emitted while an interactive `copilot login` (OAuth device flow) runs. Session-level because login is triggered by an IPC command (`agent:start-login`), NOT a `send` — it runs outside any turn. Routed by the dispatcher to `onSessionEvent` → main → `IPC.AGENT_LOGIN_PROMPT` / `IPC.AGENT_LOGIN_DONE`. On `auth_login_prompt`, main submits the prefilled URL to the app-level external-URL intent gate with the owning project/tab; it never opens the browser directly. Provider-side: `src/agent-server/providers/copilot/login.ts`. See `context/agent-providers` agent-providers#10 and `contracts/external-url-intent`.

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'auth_login_prompt'` | |
| `provider` | `string` | |
| `verificationUri` | `string` | e.g. `https://github.com/login/device` |
| `userCode` | `string` | e.g. `1E5E-903B` |
| `prefilledUri` | `string` | `verificationUri` + `?user_code=` (what main opens) |
| `manualAttemptId` | `string?` | Antigravity dev CLI waits for a browser-issued code. Both URL fields carry the same copy-only URL and `userCode` is empty. Main skips external URL mediation for this prompt. |

| Field | Type | Notes |
|-------|------|-------|
| `type` | `'auth_login_done'` | Terminal outcome. Antigravity dev also requires a successful ACP session on the same profile. |
| `provider` | `string` | |
| `ok` | `boolean` | |
| `cancelled` | `boolean?` | true when killed via `agent:cancel-login` |
| `error` | `string?` | present on `ok:false` (non-cancel) |

Inbound commands: `start_login` (`{ provider, cwd, sid }`) and `cancel_login` (`{ provider, sid }`) — see `src/agent-server/exec.ts`.

For a manual attempt, `ANTIGRAVITY.submitLoginCode` in [the shared provider contract](../../src/shared/antigravity.ts) carries `{ sid, attemptId, value }`. The exec accepts one valid code for the pending attempt. The URL and code exist only during login and are excluded from transcript and diagnostics.

### execution_started — `type: 'execution_started'`

Server-initiated execution announcement carrying a provider-minted `executionId` (via the envelope). The dispatcher registers it **synchronously** and hands its reader to `onServerExecution`; this supports provider auto-resume work that has no live foreground send. Subsequent content still uses the session sink and does not inherit the execution id or create renderer grouping metadata. See agent-config-flow#1.

| Field | Type |
|-------|------|
| `type` | `'execution_started'` |
| `executionId` | `string` (in envelope) |

---

## Lifecycle messages (executionId-exempt, out-of-band)

Emitted outside any execution. Some are one-shot RPC responses keyed `<type>:<requestId>` in the dispatcher's `onResponse` map; others are signals. Defined in `OutgoingMessage` (`src/agent-server/providers/types.ts`):

| `type` | Key fields | Routing |
|--------|-----------|---------|
| `ready` | — | resolves `awaitReady()` once at boot |
| `pong` | `seq?` | heartbeat ack (RTT → `ConnectionHealth`, `IPC.AGENT_CONNECTION_HEALTH`) |
| `configure_session_result` | `requestId` and config result | Settles the setting change. |
| `cancel_queued_result` / `interrupt_work_result` | `requestId, clientMsgId` and result | Acknowledges queue cancellation or targeted interruption. |
| `stop_result` | `requestId; ok; error?` | Final outcome of interrupt confirmation. |
| `credential_stored` | `requestId; ok; error?` | RPC response |
| `credential_cleared` | `requestId; ok; error?` | RPC response |
| `task_output` | `requestId; content?; error?` | RPC response — full background-task output |
| `app_tool` | `requestId; op; args` | server→main bridge-tool request; main replies `app_tool_result` |
| `log` | `level: error\|warn\|info\|debug; tag; msg` | diagnostic → main's `@shared/logger` at `level` (main applies the filter). See below. |
| `context_patch` | `patch: Partial<PersistedContext>` | intercepted by the execution process's context wrapper, NOT forwarded to main; may arrive through an execution send or the bound session sink during capability discovery |
| `worktree_prefs_result` | `requestId; options: WorktreePrefsOptions` | returns the model and effort results of `query_worktree_prefs` from a disposable executor |

`query_worktree_prefs` carries the provider, app id, parent cwd and draft choices. Each field returns its own options or reason for unavailability. Closing that executor aborts provider preparation. For the real child, `get_capabilities` carries effective intent plus the pending explicit model and effort. Main matches the returned current selections and persists them before sending `accept_worktree_prefs` with the initialization request id. The executor defers its provider context patches until that acceptance. An automatically created worker also passes `role: 'autopilot-worker'` on every `get_capabilities`, including reconnect. The provider confirms its worker settings in the authenticated session before returning successful capabilities. Main acknowledges worker initialization even when there are no pending preferences.

Preview runs on the saved project's connector and environment. The dispatcher opens a fresh session ID at the preview cwd. The direct connector starts the executor at that cwd as well as carrying it in the wire message.

### Process memory acquisition — `get_memory_usage` / `memory_usage`

Memory messages are executionId-exempt infrastructure messages. Main sends `{ "type": "get_memory_usage" }`; a source returns `memory_usage` success rows or an error report as defined in `contracts/process-memory`.

- At the main↔dispatcher boundary, the request has no `sid`: the dispatcher samples itself and forwards the request to every current exec. Dispatcher self-report is host-level without `sid`; every relayed exec report carries its session `sid`.
- At the dispatcher↔exec boundary, the exec responds with its own root plus provider descendants. The dispatcher relays that report opaquely.
- On the direct fallback, main sends the same request to one exec and binds the returned report to that tab without a dispatcher envelope.

### `log` — agent-server has no independent observability

agent-server can't use `@shared/logger` (it writes a file via electron `app.getPath`, and there is no electron in agent-server) and its **stdout is this wire**, so it routes every diagnostic to main as a `log` message instead of writing anywhere itself. `serverLog(level, tag, msg, ...args)` (`src/agent-server/server-logger.ts`) flattens args to text at the source (where `Error` objects are still intact — they'd serialize to `{}` over the wire) and emits `{type:'log', ...}`; main's reader (`remote.ts`) calls `log[level](tag, msg)`, so the **level filter lives in main** (single source of truth) — agent-server emits every level and main drops what's below `currentLevel`. Benign per-event diagnostics use `debug` (silent at the default `error` level).

The ONLY things still on the child's **stderr**: a log emitted before the sink is wired (early boot fallback) and a fatal/death path (Node's default uncaught dump; the idle-shutdown self-exit). main logs raw stderr at `error` — now rare and meaningful, since routine diagnostics no longer go there. See `context/agent-core` agent-core#9.

(`capabilities` is also requestId-keyed when used as an RPC response — documented above under its render section since it doubles as a mid-turn broadcast.)

### Stop completion — `stop` / `stop_result`

Main sends a request-correlated stop command:

```json
{ "type": "stop", "requestId": "stop-..." }
```

The execution unit sends the result as soon as interruption and any required process exit are confirmed:

```json
{ "type": "stop_result", "requestId": "stop-...", "ok": true }
```

Failure is explicit and carries a diagnostic:

```json
{ "type": "stop_result", "requestId": "stop-...", "ok": false, "error": "..." }
```

The provider confirms native interruption through its own control response. A stop path that terminates a CLI also waits for process exit. Copilot and Antigravity ACP require an active `session/prompt` to return `stopReason:'cancelled'` after `session/cancel`. A non-cancelled reason or prompt failure produces `ok:false`. Main enforces a request-correlated confirmation deadline. Provider restoration runs independently. A failed restore sends one terminal `status: idle` with `preDispatchFailure` per dependent execution and a final queue snapshot.


A provider reports `configuration_reconciled` as a session-scoped event after publishing effective settings. Its `request` carries the original write identity and key. Main checks the executor generation and request before forwarding reconciliation to the owning View. `defaultedPrefs` in a capability update identifies preferences whose defaults were explicitly observed. A missing readback field leaves the write uncertain.

Before retiring an idle executor, main sends `check_idle_teardown` with a request ID. The matching `idle_teardown_result` permits retirement only when the executor has no dependent work, unresolved restore target, or settings uncertainty. Main also checks that the View stayed idle across the request.

---

## Dispatch addressing — `sid` vs `executionId` vs payload `sessionId`

When a single per-host dispatcher multiplexes many sessions (see `architecture/agent-dispatch`), the wire gains one new routing dimension. THREE distinct identifiers now coexist and MUST keep distinct names — they are not interchangeable:

| Name | Scope | Meaning |
|------|-------|---------|
| `executionId` | per Shelf execution | Routes status/permission control to one execution reader. Main normally mints it per `send`; a provider may mint one for auto-resume. It is not an ACP/native turn id and never owns content. |
| `sid` | per session | **NEW envelope field.** The app/tab session key = the routing dimension the dispatcher demuxes on. Its value is the same app session key that already rides as `send.sessionId`. A distinct NAME so it can never collide with a payload `sessionId`. |
| `sessionId` | payload-internal, provider-owned | The provider's SDK session id (e.g. Claude `msg.session_id`) inside `status`, and the context-store key inside `send` / `clear_context`. NEVER an envelope routing key — the dispatcher never routes on it. |

`sid` is added ONLY as an envelope/routing field; it never replaces or renames the payload `sessionId`. A message can legitimately carry both (its routing `sid` and, inside, a provider `sessionId`).

## Boundary 1 — main ↔ dispatcher

Over the transport (secure channel / subsystem / container / same-machine stdio). Same line-delimited JSON framing as the single-tier protocol above, plus a `sid` dimension, session lifecycle, and a **host-level** heartbeat (one per host, not per session).

**main → dispatcher**

| `type` | Key fields | Meaning |
|--------|-----------|---------|
| `open_session` | `sid, cwd?, env?, provider?` | Ensure an execution unit for `sid`. Answered by a relayed `ready{sid}` (= `session_ready`) or `session_down`. The dispatcher records the canonical provider for quota routing and reapplies the resolved `Project.envPlain` when replacing the exec. For Antigravity it keeps the map separate from the executor environment for the later `agy` spawn. See `context/project-env#2`. |
| `close_session` | `sid` | Session closed → dispatcher disposes that execution unit (a NORMAL closure → it self-reaps escaped detached tasks). |
| `ping` | `seq` | Host-level heartbeat, ONE per host (no `sid`); replaces the per-session ping. |
| `get_memory_usage` | — | Host-level acquisition request: sample dispatcher self and fan out to every current exec. |
| per-session commands | + `sid` | `send`, `stop`, `cancel_queued`, `resolve_permission`, `resolve_picker`, `stop_task`, `get_capabilities`, `store_credential`, `clear_credential`, `clear_context`, `read_task_output`, `reload_skills`, `app_tool_result`, `configure_session`, `interrupt_work`, `check_idle_teardown`, `refresh_account_quota`, `query_worktree_prefs`, `accept_worktree_prefs`, `skill_invocation_validate_result`, `start_login`, `cancel_login`, `reconnect` — each gains `sid`, routed to that session's execution unit. Request-correlated commands retain their payload `requestId`; other payloads are unchanged. |

**dispatcher → main**

| `type` | Key fields | Meaning |
|--------|-----------|---------|
| `ready` | — | Dispatcher process up (no `sid`); gates nothing per-session. |
| `session_down` | `sid; reason; cause; willReconnect` | Execution unit for `sid` went down. The dispatcher sets `cause` to `unresponsive` for an inner-heartbeat force-kill, `exited` for another child exit, or `reconnect_gave_up` when the retry budget is exhausted. Main fails that session's in-flight executions loudly. A relayed `ready{sid}` signals successful reconnect. With `willReconnect: false`, main marks the session disconnected. |
| `pong` | `seq` | Host heartbeat ack (no `sid`). Host-level health = RTT / miss on THIS. |
| `memory_usage` | `status; sampledAt; rows?; error?; sid?` | Dispatcher self has no `sid`; session exec reports carry `sid`. See `contracts/process-memory`. |
| existing execution / session events | + `sid` | The exec stamps each event with `sid`. The dispatcher forwards ordinary events unchanged and fans out account quota status by provider. |

`session_ready` is not a separate message: the execution unit stamps its own `ready` with its `sid`, and the dispatcher relays it. `get_capabilities` is per-`sid` and comes AFTER the session is ready (`open_session` → ready → `get_capabilities(sid)`); it is answered by the execution unit's runtime, keeping the dispatcher thin.

Main logs `exec_down` at error level with the session ID, formatted tab ID when available, provider, connection type, exec role, cause, retry decision, in-flight status, and time since the last session message. A missing or unrecognized cause is recorded as `unknown`. A replacement's first `ready{sid}` logs `exec_reconnected` at warn level with the same identity fields and elapsed time since the first down in that reconnect sequence. The dispatcher warns with `heartbeat_miss recovered` when a pong clears previously unanswered inner pings.

## Boundary 2 — dispatcher ↔ execution unit

Local stdio on the host. The execution unit is a session-addressed harness (see `architecture/agent-dispatch`), so this boundary ALSO carries `sid`: every ordinary per-session command/event carries it, the unit routes inbound to its session map and stamps outbound events with their `sid`, and the dispatcher relays to/from main. The infrastructure `get_memory_usage` request is the exception: dispatcher sends it without `sid` because each current exec process is already session-bound; the exec still stamps its response with its own `sid`. In the currently deployed isolated shape the map holds one entry, so `sid` is otherwise redundant-but-harmless there; the point is the harness is uniformly session-addressed.

This boundary additionally carries the **cache side-channel** — serviced locally by the dispatcher, NOT relayed to main (peeked like the health pong):

| `type` | Direction | Key fields |
|--------|-----------|-----------|
| `cache_get` | exec → dispatcher | `requestId; key; provider` |
| `cache_reply` | dispatcher → exec | `requestId; hit; ...value?` |
| `cache_put` | exec → dispatcher | `key; provider; ...value` |

Cache-aside semantics: the execution unit asks the dispatcher on a miss, fetches via its own provider capability, and writes the result back. The dispatcher stores each value as an opaque, TTL-stamped blob it never parses (see `agent-config-flow#8`).

Codex preference discovery and capabilities share the official paginated model
catalog, including per-model effort choices and the advertised default. The
provider keys visible and include-hidden results separately under an opaque
credential scope. A visible entry can satisfy an explicit model it contains.
An unknown model still triggers discovery with `includeHidden: true`. Discovery
without an explicit model checks auth and reads the default for the requested
cwd. Session initialization still checks auth and starts or resumes its own thread.

## App skill execution validation

`skill_invocation_validate` is a server-to-main execution control, carrying request/execution/message ids and a main-owned binding. It retains the normal `sid` routing envelope. Main consumes it through the live execution's registered validation callback before renderer event parsing; it is not a rendering primitive or model tool request. The result returns over stdin with matching request/execution/message/binding ids. Source types and timeout/stop semantics are defined in [skill commands](skill-commands.md) and [agent routing](agent-routing.md).
