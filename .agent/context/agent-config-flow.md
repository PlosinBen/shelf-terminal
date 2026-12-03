---
type: context
title: Agent Config Flow
related:
  - architecture/agent-execution
  - contracts/agent-wire-protocol
  - contracts/agent-routing
  - context/agent-core
  - context/agent-providers
  - context/agent-ui
---

# Agent Config Flow

> Shelf execution 的 control envelope、session-scoped content delivery、slash 命令的 provider-internal dispatch，以及 model / effort / permission 三個 config knob 從 renderer 發起 → provider 套用 → capabilities 廣播落地的單向流動。

## agent-config-flow#1 — `executionId` 只路由 control；content 走 session sink  ·  [Decision]

**Problem**：單一 stdout handler 會讓前一個 request 的晚到 control 被下一個 request 誤收；若進一步把 conversation content 也綁到 request boundary，execution settlement 後到達的 final message 或 tool result 就會被當成 orphan 丟棄。

**Decision**：Shelf 把「一次 accepted send 的本地控制生命週期」命名為 execution；它不是 ACP 或 provider protocol 定義的 turn。

- Main 在 `query()` 入口生成 `executionId`（`e-${randomUUID().slice(0, 8)}`），在 send 抵達 agent-server 前註冊 `ExecutionDispatcher` reader。
- `status`、permission 與必要 control 帶 `executionId`；terminal idle 結束 reader、清 permission、更新 busy state並釋放下一個 queued send。
- `message`、`stream`、renderable `error` 與 `task_event` 經 `wrapSendForExecution` 時明確移除 `executionId`，由常駐的 per-session `onSessionEvent` sink 送到 tab。execution settlement 不關閉這條路。
- Lifecycle/RPC events（`ready` / `pong` / `capabilities` / `credential_*`）依各自的 session sink 或 `requestId` 處理。
- Provider 不需要感知 `executionId`；provider-native turn/cycle 可以保留自己的名稱與語意。

**Content identity**：`msgId` 與 `executionId` 無關。renderer 第一次看到新 `msgId` 就依到達順序 append；重複 `msgId` 就地 upsert，並由 renderer 單獨累積 stream delta。idle 只把當下內容 settle/persist；之後晚到的 chunk 仍照常顯示、保持 settled 並立即持久化。

**Do not change casually because**：
- 不要加「沒 executionId 就歸給 current/last execution」的 fallback，也不要用 grace timer、drain barrier 或 prompt attribution 推測內容歸屬。
- 不要用 terminal idle/stop reason 關閉 content sink；它只控制 execution settlement 與 queue unlock。
- 不要讓 renderer 依 `executionId` 分組、決定訊息可見性或 key DOM；renderer 只使用 `msgId` 做 append/upsert。

## agent-config-flow#2 — Slash commands: provider-internal dispatch，不是 RPC channel  ·  [Decision]

**Decision**：Slash 是 provider 想特別解釋的字串，**不是獨立 channel**：

- Renderer 不替 provider 派發 slash — `agent.send(tabId, {inputMessage})` 一條路徑通吃普通 text 跟 `/cmd`；slash-origin picker 只補齊原命令的參數，status-bar control 獨立走 `agent-config-flow#16`。
- Provider 自己決定如何解釋 slash：Claude 在 `query()` 內 parse/dispatch；Copilot 交給 ACP CLI；Codex 在 app-server backend 將 Shelf-supported slash 映到對應 JSON-RPC route，unsupported route 明確回錯。
- Slash 輸出走 `fold_markdown` 渲染原語（label 是 `/cmd` 名、失敗用 `errorMessage`；見 `agent-ui#5`）
- Backend interface 只剩 `query(input, send)`，沒有 `handleSlashCommand`

與 `agent-ui#5` 一致：renderer 給框、provider 給內容。Lifecycle 對齊：slash 在外部就是個 turn，streaming → idle，跟 `queuedMessages` queue 邏輯共用、不需插隊。

**Stop 行為**：`stoppable` flag 是 provider-internal、不上 renderer（業界共識：stop 按鈕永遠在、能不能停由 provider 決定）。`/compact` 整個 SDK turn、`/clear` 的 dispose+rebuild 都用 `critical()` helper 包成 non-stoppable，stop() silently no-op（避免 SDK 卡在 half-compacted state）。

**Do not change casually because**：
- 不要把 SlashResult / slash_command RPC 通道復活 — 那條路就是這次砍掉的對象
- 不要為了 fast-path 給 `/help` 開特例（不走 `query()`）— 統一 lifecycle 比省幾 ms 重要
- 不要把 slash 偵測搬到 orchestrator 或 main 端 — 違反「provider 自主決定要不要解釋 prefix」（未來 Claude 想加 `\help` 之類也行）
- 不要在 renderer 加「stoppable」UI 狀態 — 加了就回到 RPC 心智模型、違反 message stream 一致性

## agent-config-flow#3 — Slash command routing + prefs flow  ·  [Decision]

**默認規則**：所有 slash 都送 provider — 不管 provider 認不認得。Renderer 只在一種情境內留手：`OPTIONED_SLASHES`（`/model` `/effort` `/permission`）**無 args** 時開 inline picker 從 capabilities 取選項（省一趟 backend 來回）。其他狀況一律 fall through 給 provider。

### 流程

```
user types "/cmd [args]"
    ↓
InputZone parseSlashPrefix
    │
    ├─ cmd ∈ OPTIONED_SLASHES && !args
    │     → 開 inline <SelectionPanel>（從 capabilities 取選項）
    │       picker 選定 → factory 建立原 slash＋所選參數的正常訊息 → FIFO
    │       → provider applyConfigEdit（divider + capabilities，非 renderer-local）
    │
    └─ 其他狀況（含 OPTIONED_SLASHES with args、/help、/clear、未知 slash）
          ↓
       enqueuePendingSend + emitAgent('agent:send', { text: "/cmd args" })
          ↓
       agent-server handleSend
          ↓
       新 exec 尚未完成初始化 → 等待 shared initialization barrier
          ↓
       backend.query(input)
          ↓
       provider 自己 parseSlashPrefix(input.prompt)
          │
          ├─ provider 認識 → imperative apply + fold_markdown (pending → success/error)
          │                 + 必要時 send({ type: 'capabilities' })
          │
          └─ 不認識 → fold_markdown errorMessage: "Unknown command: /cmd"
```

### Prefs (`model` / `effort` / `permissionMode` / native selections) 的擴充行為

走「**renderer 發起 → provider 執行 → 廣播 capabilities → renderer 落地**」：

- 專案保存的 prefs 用於初始化或明確的設定操作。Provider 負責套用設定，並提供 live status 和 capabilities 的權威快照。Renderer 依快照顯示目前狀態，並依確認結果保存偏好。
- 打字 slash 與 slash-origin picker 走正常訊息；status-bar picker 走獨立 session control（`agent-config-flow#16`）。Provider 套用並確認後發布 capabilities，**無 renderer 樂觀更新**。
- Renderer `AgentView` 觀察 capabilities，跟 savedPrefs 比較後保存。若有 `confirmedPrefs`，只保存該 explicit patch；其他 provider 沿用 snapshot 同步（`agent-config-flow#13`）。
- Backend 拒絕的 edit 不發布成功 capabilities，也不保存該 edit。Claude 尚無 live session 時，保存的是下一個 session 的 options；不是宣稱 SDK 已預先驗證該值。

**Provider 差異**：
- Copilot（ACP）：model/effort 直接對 live ACP session 套用；permission UI 走 provider-native mode + `allow_all`。兩者不冒充 canonical `permissionMode`，但各自的 confirmed current value 會持久化，並在 session warm-up 重套（`agent-config-flow#9` / `agent-config-flow#10`）
- Claude：持久 streaming session 的 live model／permission edit 等 SDK control 成功後才更新 closure；effort 關閉並排空舊 consumer，下個 session 以新 options resume。尚無 session 時先保存 options，值由 SDK 實際收到時驗證。

### 配套 invariants

- `setModel` closure mutation **必須在 SDK 確認後才執行**（Copilot Bug 1 教訓 — 之前先改 closure 再 await session.setModel，throw 時 closure 跟 SDK session 永久脫鉤）
- 一般輸入不攜帶 prefs，也不以另一份 last-applied cache 判斷 provider 設定；初始化與明確 edit 是唯一設定入口（agent-config-flow#14）。
- `OPTIONED_SLASHES` value 是 picker key（跟 SelectionPanel / prefs key 對齊）；slash name 可能不同（e.g. `/permission` → `permissionMode`）— 為了 typing 短

### 不要改

- 不要把 prefs 改回「renderer optimistic apply + 不問 backend」— bug 來源（dirty state 落地 + status bar 跟 backend 不一致）
- 不要在 renderer 端攔截「unknown command」— 該讓 provider 回，user 才知道 slash 被 dispatch；renderer 攔截 = provider-specific slash 死路
- 不要在 renderer 加 model validation against capabilities — SDK 是唯一仲裁者（Claude `supportedModels()` 會隱藏但實際接受 legacy models）
- 同值 no-op 依 provider 已套用的狀態判斷，不以訊息附帶的舊 prefs 覆蓋 live state。
- 不要在 capabilities-driven persist 加 throttle/debounce — capabilities event 自然就是「有變化才 broadcast」，下游沒 spam 風險

## agent-config-flow#4 — Model 顯示：intent-driven，alias 不被 per-turn 解析值覆蓋  ·  [Decision]

**Background**：Claude SDK 0.3.x 的 `supportedModels()` 回傳的是「推薦 alias」清單（runtime 拿、非寫死）：`default`（= recommended，現為 opus 4.8）/ `sonnet` / `haiku`。**清單裡沒有 `opus`**。使用者選 alias 後，SDK 每個 turn 回報的 `message.model` 是解析後的具體 id（如 `claude-opus-4-8`，init 甚至帶 `[1m]` 標記）。

**Problem**：舊邏輯把 per-turn 解析的具體 model 經 status 事件灌進 `actualModel`，導致 flip-flop：選 `default` → query 後顯示 `claude-opus-4-8` → 重啟又變 `default`。

**Decision**：status bar 顯示的 model 是 **intent**（使用者選的），由 capabilities channel + intent seed + 明確 edit 驅動，**per-turn status 不帶 model**。再依 intent 性質分流：

- **intent 是 alias（在 `supportedModels()` 清單內）** → 永遠顯示該 alias，不被解析值覆蓋。`default` 維持「跟著 recommended 走」語意，不 pin 死、重啟一致。
- **intent 不是 alias（使用者 pin 了具體 / custom id）** → 採用 SDK 實際回報的 model，promote 到 `currentModel` 並重發 capabilities → 顯示 + project config 都更新成實際 model。

判斷邏輯抽成 pure helper `shouldAdoptResolvedModel(resolved, currentModel, aliases)`（claude/helpers.ts），query loop 呼叫。守備：synthetic `<...>` 跳過、unchanged no-op、`currentModel` 未設視為 unpinned 不 promote、alias 清單未填（warmup 未完）不 promote 避免誤判。

**為何不 pin alias**：
1. `default` 字面意思就是 recommended — pin 死等於放棄追新（4.9 出來跟不上）
2. 解析 id 帶 `[1m]` 等標記，不保證是合法 `--model` 輸入，餵回 API 可能壞
3. 清單沒 `opus`，選 alias 是「我要推薦的」不是「我要這個特定版本」

**Do not change casually because**：
- `setStatus` 不要再加 model 欄位 — 顯示走 capabilities，避免 per-turn 覆蓋
- 不要在 renderer 判斷 alias vs 具體 id — provider 有 `cache.models`（SDK 清單）才是權威，renderer 的 `capabilities.models` 含 custom models 會誤判
- 不要為了「想看 default 實際跑哪版」把解析值 persist 進 `agentPrefs.model` — 那會 pin 死 alias；要顯示就走 annotation（另開 `resolvedModel` 欄位，未實作）

**Related**：`agent-server/providers/claude/helpers.ts:shouldAdoptResolvedModel` + query loop promotion；SDK `init.model` 是解析後具體 id（帶 `[1m]`）不是 alias。

## agent-config-flow#5 — Config 套用入口  ·  [Decision]

**Superseded by agent-config-flow#16.**

## agent-config-flow#6 — Config 套用職責邊界：能塞給 SDK 就塞，不擴張權責（model / effort / permission 同一套）  ·  [Decision]

**Background**：曾為修「Copilot 卡在外來 model id（`claude-opus-4.8` 漏進 `agentPrefs.copilot`）每回合報 not available」而在 provider 加自訂驗證（比對 `listModels()` 擋未知 id）。判定為**擴張 provider 職責**後撤回。延伸 `agent-config-flow#3`「不要在 renderer 加 model validation」到 provider 端，並把 model/effort/permission 收斂成同一條原則。

**統一原則（判準是「SDK 有沒有 apply 的 func」，不是「誰擁有 namespace」）**：
- **SDK 有 imperative apply func → 直接塞給它**，SDK 自己就是 validator，成功就用、**失敗照實 emit error**。不自己前置驗證。
- **SDK 沒有 live apply func → 在 provider 內準備下一個 session 的 options**，必要時關閉舊 session 並保留 resume；由 SDK 收到 option 時驗證，不另加自家白名單。不能只改展示 closure 卻讓既有 session 無限沿用舊 options。
- 不維護自家白名單前置拒絕 model——清單（`listModels()`）會落後 GitHub 實際支援（例：opus 4.8 已上線但 `listModels` 還沒列，前置擋會誤殺）。「卡在外來 id」靠 SDK 報錯 + 使用者改選（picker 只列合法值）復原。

**各 provider 的設定與確認方式**：

| knob | Copilot（ACP） | Codex（app-server） | Claude（持久 streaming session） | Antigravity（ACP） |
|------|------|------|------|------|
| model | `driver.setConfigOption(configId('model'), value)` | `thread/settings/update` 確認 model | live `query.setModel`，否則 seed `options.model` | ACP model config option |
| effort | `driver.setConfigOption(configId('thought_level'), value)` | 模型原生 effort 選項＋`thread/settings/update` 確認 | 關閉並排空舊 session，以新 `options.effort` resume | 依選定模型的 thought_level options 設定 |
| permission | native mode 用 `driver.setMode(value)`；native permission 用 `driver.setConfigOption('allow_all', value)` | 獨立 profile／approval／mode 原生設定（`agent-config-flow#13`） | live `query.setPermissionMode`，否則 seed options；bypass 同步 bridge flag，SDK 維持 default | ACP mode 由 session 確認；個別 MCP 工具的核准另由 provider 處理 |

（cutover 後 copilot 走 ACP：以上 native SDK 的 `session.setModel`/`session.rpc.mode.set` 已刪。）

**翻譯 adapter ≠ 驗證**：
- Shelf strategy 的 app 對外詞彙（permission list）是**共用單一來源** `PERMISSION_MODES` / `PermissionModeId`；Claude/Codex 各自翻譯或套用。
- Native strategy 不做 canonical 翻譯；opaque value 必須在 provider advertise 的 options 中往返。Copilot 的 mode 與 `allow_all` 各自交給 ACP 驗證。
- SDK 拒絕或 advertised state 不合法就照實 emit error；不可跳過 SDK action 卻回報成功。

**Renderer / Backend 分層（回應「picker 兩邊行為是否不同」— 不同只在 backend）**：
- **Renderer 對 provider 無感，依入口來源路由**：status-bar 送直接 control；slash-origin picker 補齊原 slash 後走普通訊息。
- **差異在 backend apply 收斂點**：provider 依 transport 套用或準備下一個 session 的 options；直接控制的 application policy 與錯誤見 `agent-config-flow#16`。
- 只有 slash／相容 configEdit execution 使用 `formatConfigAck` divider；直接 control 的等待、套用中與錯誤顯示在控制區；成功後收起回饋列，確認後的值由狀態列呈現。

**Do not change casually because**：
- 不要在 `gatherCapabilities`/`setModel`/`dispatchSlash` 加「model 是否在 `listModels` 清單內」的前置拒絕 — 交給 SDK，錯誤照實回。
- 不要讓 Copilot native permission 回流 canonical `PERMISSION_MODES`；strategy boundary 見 `agent-config-flow#9`。

## agent-config-flow#7 — Init readiness gate：caps RPC fail-closed，input 鎖到 `init 'ready'`（不 queue）  ·  [Decision]

**Background**：`gatherCapabilities` 在 tab-open 關鍵路徑上做慢速外部呼叫（Copilot：spawn CLI subprocess + `getAuthStatus` + `listModels`→GitHub，正常 ~3s，偶發 stall >30s）。main↔child 的 `get_capabilities` RPC 有 30s timeout。舊行為兩個雷：timeout **`resolve` 一包空 caps**、error payload **被忽略照樣 resolve 空**——都靜默，且 main 的 `.then` 照跑 → `init_status='ready'`。結果：status bar 全空、model picker 空，但 **pane 看似 ready、input 可送**（假可用）。

**Decisions**：
- **caps RPC fail-closed**：`remote.ts` getCapabilities 的 **timeout 與 error payload 都 `reject`（不再 resolve 空 caps）** → 流進 `startSession` 現成 `.catch` → `init_status='failed'` + reason → MessageList 顯示 Retry。**為什麼 fail-closed**：caps RPC 走的 `ensureClient`（spawn CLI）**與 turn 共用**，timeout 無法區分「只是 listModels 慢（turn 仍可用）」與「CLI hung（turn 也死）」；健康度不明時**寧可鎖住也不假裝可用**。（`getAuthStatus`/`listModels` 是 init 專屬、turn 不碰；但 spawn 共用 → 保守。）此舉**回歸** `remote.ts` 原註解本意「失敗時 throw 而非回空」。
- **Input readiness gate**：`InputZone` submit 鎖在 `tab.initStatus === 'ready'`；非 ready（`starting`/`failed`）時 textarea `disabled` + 誠實 placeholder，`handleSend` early-return。**不 emit、不進 queue**——queued 隱含「稍後一定送得出去」，init 未確立給不了此保證。ready event（`init_status`）就是解鎖訊號，不用另造 event。
- **fail-loud**：兩條 silent-empty 路徑現在 `log.warn`（`agent-remote` tag，帶 reqId + reason），不再無聲吞掉。

**Do not change casually because**：
- 不要把 timeout 改回 `resolve(空 caps)`「讓 UI 至少顯示點東西」——那正是假可用 + 讓訊息 queue 進未確立的 backend 的來源。要嘛 reject（現況），要嘛未來把慢的 `listModels` 移出關鍵路徑（背景載入）讓 ready 快而可靠。
- `checkAuth` 已 `try/catch → false`，getCapabilities reject 是**既有設計預期**（`remote.test.ts` 已斷言），不是回歸。
- E2E 靠 fake provider 的 `SHELF_TEST_CAPS_FAIL` env（`capsFail` fixture option）驅動 failed-init；**不要**改成用 provider name 分派 fail backend —— 會撞 `agent-deploy-copilot`/`-mcp` 這些在 SHELF_TEST_MODE 下開 Copilot tab 且預期成功的既有測試。
- 不要把 provider 的 config-edit apply 抽成跨 provider 共用函式 — apply 語意本質不同，只共用 `formatConfigAck` 文案與 wire 形狀。
- 不要在 renderer 依 provider 分流 config-edit — 分層邊界在 backend。

**Related**：`agent-config-flow#3`、`agent-config-flow#16`、`agent-config-flow#4`、`agent-server/providers/{claude,copilot,codex}/index.ts`、`agent-server/providers/types.ts`、`src/shared/config-ack.ts`。

## agent-config-flow#8 — Dispatcher model cache 與 capabilities 回覆時序 · [Decision]

> 適用於 dispatcher 路徑（`architecture/agent-dispatch`），現為預設。model list 的 ~1.3s `listModels`（唯一走網路的 caps 呼叫）從 per-session 各自 fetch，改由 **per-host dispatcher** 快取跨 session/跨 project 共用。舊 per-session 直連 path 以 flag 保留為**過渡 fallback**（移除已列管）。

**Cache home = dispatcher，不是 client**：cache 住在 dispatcher（比任何 exec 都長命 —— exec per session 生滅，per-host front 常駐）。第一個 exec fetch → write-back 到 dispatcher；後續 exec（甚至同 host 上不同 project）從 dispatcher 讀到 → 真正跳過那趟 `listModels`。跨 project 共用成立是因為 **cache 生命週期與 exec 生命週期解耦**，不是因為 exec 互通。

**Cache-aside（dispatcher 是被動 store，Redis 式）**：exec miss → 問 dispatcher → dispatcher 只回 hit/miss，**自己不 fetch**；miss 時 **requester（exec）自己** 用自身 provider capability fetch，再 write-back。dispatcher 保持 dumb passive store（對齊「broker 不做重活」）。無跨 exec lock：同時 cold-open 各 fetch 一次，write-back idempotent、last-writer-wins 無害（YAGNI）。

**TTL**：dispatcher 用自己的時鐘記錄寫入時間，預設 30 分鐘。查詢過期條目時移除條目並回覆 miss。Copilot 的 `getAuthStatus` 提供登入狀態、類型與 host，因此 Copilot 依 TTL 限制同 host 換帳號時沿用清單的時間。

**只快取 provider catalog**：dispatcher 存的是 provider 不透明 blob，由 exec 決定範圍。Copilot 命中可省 `listModels`，仍會建立 client、檢查登入。Codex 同時快取模型及其原生 effort 選項，保留各 session 的 auth、有效設定、權限及 thread 初始化。

**Codex 認證範圍**：預設檔案登入以 `CODEX_HOME`、auth 檔案版本、config 版本和相關環境變數做不透明 key，沿用 dispatcher 的 30 分鐘 TTL。缺少 auth 檔案或 home 設定有 credential-store override 時直接做即時發現。可見清單只在包含明確指定的模型時滿足原本會查隱藏模型的請求。空清單、bundled fallback 和 session 自訂模型不寫回。未指定模型的偏好探測仍以請求 cwd 讀取設定。

**Caps ordering：per-sid，在 session_ready 之後**。`get_capabilities` 是 per-`sid` 且在 `open_session → session_ready → get_capabilities(sid)` 之後，由該 sid 的 **exec runtime** 回答（auth probe + dispatcher cache），**不是** dispatcher 回答（保持 dispatcher thin）。這取代舊的「tab-open 時無 session、caps 順帶 lazily spawn proc」流程。

**Do not change casually because**：
- 別把 cache 搬回 client / `state.models` 當真相源 —— 只有 dispatcher 這層能跨 exec 共用（含不可 multiplex 的 provider）；client 端最多是冗餘副本。
- 別加 account-guard 假裝即時失效 —— Copilot `getAuthStatus` 給不出 per-account identity，建不起來；靠 TTL 是刻意取捨。
- 別移除 TTL 想「只靠 account-guard」—— 一次性 blocking init 會 frozen-for-life，TTL 是唯一 backstop。
- 別讓 dispatcher 去 fetch（delegate/orchestrate）—— 破壞 cache-aside 的 passive-store 性質，把重活塞進該保持 thin 的 front。

**Related**：`agent-config-flow#7`（一次性 blocking init → 為何需要 TTL）、`connection-health#7`（cache side-channel 跟 pong 一樣被 dispatcher peek、不 relay 到 main）、`contracts/agent-wire-protocol`（Boundary 2 `cache_get`/`cache_reply`/`cache_put`）、`architecture/agent-dispatch`。

## agent-config-flow#9 — Canonical 與 native permission 是互斥 flow  ·  [Decision]

Provider 以 capability strategy 選一條路：

- `shelf`：沿用 `permissionModes` / `currentPermissionMode`、`permissionMode` config edit、per-message pref diff 與 confirmed-capability persistence。
- `native`：capability 帶專用 mode/permission descriptors；renderer 送 `nativeMode` / `nativePermission` config edit。confirmed descriptor current values 分別寫入 `AgentPrefs.nativeMode` / `AgentPrefs.nativePermission`，warm-up 也只從這兩個欄位重套；舊 `permissionMode` 不參與 native flow。

持久化的是 project-level confirmed selection，不是 backend truth cache。Runtime 仍以 native descriptor 的 provider snapshot 為權威：ACP notification 可在沒有 active execution 時到達，因此 execution-less `capabilities` 必須走 session sink；收到 provider update 或完整 set-config response就用完整 snapshot 取代舊 state，不自行 merge 猜測。UI 顯示 provider option label/current value；status-bar 使用直接控制，slash-origin selection 使用普通訊息（`agent-config-flow#16`）。只有 present、非空的 confirmed value 更新 preference；provider 未 advertise control 不代表刪除已存值。

**Do not change casually because：** 不要同時 expose canonical 與 native permission controls；不要把缺少的 native control補成 Shelf default；不要讓 `permissionMode` 與 native 欄位互相 migration 或覆寫。Renderer 只判 strategy/descriptor，provider identity 與 ACP vocabulary 留在 backend。

**Related：** `agent-config-flow#10`、`agent-providers#45`、`contracts/agent-routing`、`contracts/agent-wire-protocol`、`architecture/agent-execution`。

## agent-config-flow#10 — Warm-up 先確定 final session，再完成 init apply 後原子發布 capabilities  ·  [Decision]

**Decision：** `AgentPrefs` 在 capabilities RPC 中是 desired initialization intent，不是已確認 runtime state。Provider 必須先完成 resume；若符合窄化的 missing-session recovery 才建立 replacement session。取得 final session 的 advertised controls 後，先驗證完整 saved selection set，再完成該 provider 的 init apply，最後只發布一份 confirmed capabilities。Copilot 對每個新建立的 final ACP session，依 model → effort → native mode → native permission 順序把存在且已 advertise 的 saved selection 各送進 SDK 一次；restored snapshot 與 intent 同值不能省略這次 outbound apply。Renderer 收到 final capabilities 後轉送 Shelf report 給 main repository，在 serialized mutation 中比較並保存 prefs；main 不代做 provider 設定套用，不新增 `confirmed_config` 或第二個持久化責任人。

**Reason：** Session pointer 與 project selection 是兩條生命週期。Resume 失敗改走 new session 只代表 provider conversation context 無法延續，不代表 model、effort 或 permission selections 應回到 provider defaults。Final session snapshot 是 runtime status 的真相源，但不是 caller 已將 initialization intent 送進這個 session 的證明。固定走 `establish final session → apply saved perf → build final capabilities → emit status`，可避免 Shelf 的同值 guard 省略可控的 SDK call，也不需要推測 SDK 的 cache 或內部狀態機。

**Lifecycle / confirmation：** Authoritative init apply 每個 final session 只執行一次；重用已初始化 live session 的一般 capabilities read 不重送全部 perf，真正改變的後續 intent 仍走既有 setter。Config-option setter 以 SDK 回傳的完整 snapshot 確認。Native mode 一律送 `session/set_mode`，並以「RPC 成功且目前 observed mode 等於 requested mode」為完成條件：restored mode 已同值時不要求 redundant notification，異值時則等待 `current_mode_update` 或等價的 authoritative mode snapshot。

**Failure boundary：** Warm-up 先驗證所有 saved values 都在 final snapshot advertise 的 options 中。Setter failure、confirmed mismatch、mode timeout、session teardown 或 connection teardown都 reject initialization，且不得發布中間 capabilities；失敗的 initial apply 保持未完成，後續 init 可重試。一般 config edit 同樣只有成功 confirmation 才發布 capabilities。

**Do not change casually because：** 不要在 initial apply 恢復 diff-only guard，也不要把 force apply 擴張成每次 capabilities read 或每個 turn 都重送。不要為推測中的 SDK cache 加 forced transition、polling 或 permission callback compensation；只有 protocol-compliant init apply 後仍確認是 SDK defect，才另立有 upstream trace、適用範圍與移除條件的 workaround。不要在 missing-session fallback 前套用、讓中間 notification 穿過 warm-up gate，或把責任擴張到 main。

**Related：** `agent-config-flow#3`、`agent-config-flow#7`、`agent-config-flow#9`、`agent-providers#51`、`architecture/agent-execution`、`contracts/agent-routing`。

## agent-config-flow#11 — Session replacement 使用 confirmed snapshot，不擴張每次 QueryInput prefs  ·  [Decision]

**Decision：** Provider-owned session replacement 以 replacement 開始前的 provider-confirmed runtime selections 作一次性 initialization intent。Copilot 將 model、effort、native mode、native permission 擷取成 `AgentPrefs`-shaped opaque snapshot；共用 replacement helper 只把 snapshot 原樣交回 provider initialization callback，不讀取或保存內容。Snapshot 在 clear 完成後丟棄，不是第二份 project prefs cache。一般 `QueryInput` 維持既有 model／effort／canonical permission 欄位，不為 clear 每次附帶完整 `AgentPrefs`。

**Status boundary：** Session replacement 以 `status.contextUsage: null` 明確移除舊 session 的 context-usage segment；欄位省略仍表示不更新，不能用 synthetic `0%` 代表 fresh session。只有 provider 取得新的 authoritative context usage 才再發布值。Account-level credits 與 session identity 無關，因此 clear 不修改 credits。

**Reason：** Durable project prefs 走 canonical repository，但 provider 在 clear execution 中已持有 SDK 確認過的完整 live-session state。使用這份 confirmed snapshot 可在不讓 dispatcher 理解 slash、不增加每個 send payload 負擔、也不建立長期 backend prefs cache的前提下初始化 replacement。明確的 nullable status sentinel 則能區分「清除舊值」與「本次沒有 usage update」。

**Do not change casually because：** 不要從 renderer 再發一條 clear-only prefs RPC、讓 dispatcher parse `/clear`、在 provider 長期 cache project prefs，或只移轉 `QueryInput` 已有的 model／effort而遺漏 native selections。不要用 falsy/no-op status 模擬清除；省略 `contextUsage` 必須繼續保留現值，`null` 才是清除契約。

**Related：** `agent-config-flow#9`、`agent-config-flow#10`、`agent-providers#52`、`contracts/agent-wire-protocol`、`architecture/agent-execution`。

## agent-config-flow#12 — 已保存設定不可用時由使用者清除並重試  ·  [Decision]

**Decision：** Provider 在能確認特定 saved selection 失效時提供 typed recovery。錯誤畫面保留 Retry，另提供 Retry with default <欄位>；後者只刪除該 Project／stable session 的指定 Prefs，等待保存與 refresh 完成，再以原 sessionId 重試。相同 provider 的其他 View 不受影響，pending recovery 亦按 Project＋session 去重。省略欄位時沿用 provider 初始化／session 行為，不清除對話或其他設定，也不新增另一套復原生命週期。

**Reason：** 初始化錯誤 overlay 中無法使用 picker，而不變的 saved intent 會重複失敗。指定欄位復原讓使用者修正設定，保留初始化失敗不冒充 ready 的契約。

**Do not change casually because：** Renderer 不解析 error 文字或自行判斷 provider 值。main 在 serialized mutation 執行時才比較 savedValue 並條件刪除；若設定已變，保留新值並以最新資料重試。保存失敗不得 init；保存後 refresh 失敗只重讀，不能回滾或重存舊資料。Capabilities 原始 Shelf report 每份只轉送一次，由 main 依最新 prefs 比較／合併，不在 renderer 預先算 diff 或組整個 map；更新／Retry 順序見 projects#13。一般查詢、登入、網路或無法分類的 setter 錯誤只提供 Retry。Claude 的 model catalog 不是拒絕 legacy/custom model 的依據。

## agent-config-flow#13 — Codex 使用原生 controls，Prefs 與有效預設分離  ·  [Decision]

**Decision：** Codex 的 Mode、Permission profile、Approval、Effort 與 Model 獨立。Profile／mode／模型 effort 來自原生列舉；Approval 依 pinned protocol 提供 `untrusted`、`on-request`、`never`，再套用管理限制。切 Mode 保留有效 model／effort；profile 不暗改 approval。模型切換若不支援目前 effort，拒絕該 edit 並保留原值。

**Why：** 共同權限模式會掩蓋 provider 的實際能力，並重複維護映射。原生控制讓 adapter 直接使用上游欄位；沒有列舉介面的 Approval 仍集中維護原生選項，不能宣稱零硬編碼。

**Granular why-not：** Granular 是多個 approval 類別的結構化 policy，提供編輯需要額外細項 UI、組合驗證與測試，超過既有控制原生化的範圍。已有 granular 顯示 Custom 並保留，只有使用者明確選擇另一個 Approval 才替換。它不是失效 Prefs，也不能塞入只接受字串的欄位或列成假的可提交選項。

**State boundary：** 原生有效值供顯示，explicit Prefs 才是下次初始化意圖。Codex capabilities 用 `confirmedPrefs` 表示可保存的 patch；初始化空 patch 不將原生預設 pin 到磁碟。其他 provider 保留既有同步方式。設定修改必須由 app-server 確認才更新 UI／保存，closure mutation 不是確認。

**Confirmation boundary：** experimental API 是原生 Mode／profile 套用與 thread settings 更新的必要條件。通知與 RPC 可交錯，同值不保證有通知；已有相同 confirmed value 時 no-op。start／resume 沒有 mode snapshot，首次明確 Mode apply 可用成功 RPC 確認指定值，其他有效設定仍維持已知 snapshot。更新失敗或逾時不發布成功；狀態不確定時阻擋後續設定與 turn，要求 reconnect。

**Migration：** project schema v3 由 v0/v1/v2 載入邊界將 Codex 舊 default／plan／bypassPermissions 轉為等價 profile＋approval，保留已有 native intent、移除舊 permissionMode。舊 plan 僅是唯讀權限，不推導原生 Plan mode。遷移不放在每次 provider connect；沿用下一次 atomic save 才落盤。其他 provider 不變。

## agent-config-flow#14 — 初始化屬於 exec incarnation，一般輸入不重送設定  ·  [Decision]

**Decision：** 一般 send 僅帶內容、附件及 queue correlation；slash 與相容 configEdit
仍以 FIFO 執行，status-bar 設定走獨立 control（agent-config-flow#16）。main 提供按需讀取 canonical Project
explicit prefs 與 custom models 的入口；remote 只持有初始化 promise／proc identity／
epoch，不 cache prefs。並行 capabilities probe 與輸入等待同一屏障；初始化成功才送
prompt，失敗呈現 init failed 與 recovery metadata，不把失敗當成可送訊息的狀態。

**Reason：** 每訊息附帶保存值會把設定套用與一般輸入綁在一起，還可能與 provider
已確認的 live state 不一致。只做第一次開 tab 的初始化也不足：休眠 dispose 後的
新 exec、登入 reconnect、dispatcher 同 channel 的 exec 替換都必須重新初始化。
替換通知清除完成標記；新 probe 讀取最新保存值，唯一 request id 與 epoch 檢查
阻止舊回覆把新 incarnation 標為 ready。沒有新增另一個設定／輸入排程器。

**Do not change casually because：** 不得靠下一則訊息補套設定。Claude init／picker／
typed config slash 共用 applyPreference：live model／permission 先等 SDK 完成才
發布成功，effort 等舊 consumer 結束才允許新 session，避免舊 finally 清掉新 turn。
失敗不發布成功 divider／capabilities。尚無 live session 時只準備 SDK options，不
宣稱已預驗模型值。Copilot final-session apply、Codex confirmedPrefs／native controls／
uncertain gate、saved-pref recovery 與 clear replacement 的 confirmed snapshot 均保留。

閒置退休後，send、相容 config edit 和 status-bar config 都先等待同一個 exec 初始化。
初始化可透過尚在 grace 期的 dispatcher 或新 dispatcher 建立 exec。Wake 的 capabilities
請求要求 provider 恢復已保存的原對話 ID；Codex 與 Copilot 的一般開啟流程仍保留既有的
missing-session 處理。原對話恢復失敗時，保留指標並呈現 init failure。Retry 沿用同一個 View。

停止另有 queue 清除與中斷語意。停止期間已到達 main 的 send 和 config 等待該次停止與必要的
provider 恢復完成。Claude 一般 interrupt 保留 SDK query；中斷失敗並退休 query 時用原 ID
恢復。Copilot / Antigravity 用既有 ACP resume 或 load，Codex 用既有 thread resume。
Setup 或恢復期間未送達的 composer 請求會還原文字、附件與圖片並顯示失敗。Queue receipt
計時從寫入 exec 開始。送達不明時保留原有的確認規則。

## agent-config-flow#15 — Message factory 建立輸入，Sender 只協調流程  ·  [Decision]

**Decision**：Caller 提供來源、原文、附件與回覆要求；共用 factory 驗證結構、補預設值
並產生 msgId。跨 process 接收端共用驗證但保留既有 ID，入口 adapter 確認來源可信性。
Sender 只協調檢查、目標查找與執行服務，不依來源拼 prompt、不封裝 provider 協定。
訊息不帶 target／cwd／session／execution／provider prefs；configEdit 是互斥控制輸入。

**Reason**：各入口共用訊息契約，避免 renderer 的 optimistic message 與 Telegram 的
原文／模型提示各自組裝而分散身分規則。replyRequirement 與 content 分開，共通指示
由 provider 在模型輸入邊界使用；slash 保留原始語法，不能先附加提示而產生虛構參數。
附件保留必要 metadata 與未知格式 MIME fallback，不因結構收斂順帶限縮支援範圍。

**Do not change casually because**：msgId 不證明來源／權限，也不等於去重保證。
既有 queue snapshot 仍使用 clientMsgId（共通 Sender 將 factory ID 映射過去），Telegram
保留直接 user-message mirror，省略 optimistic projection。optional history inputMessage
metadata 不要求舊資料遷移。訊息本身不承擔執行／交付狀態；共通 Sender 的 queue
確認、具型別錯誤與晚到對帳見 `agent-core#13`。不因此加入重送或 queue／UI 重構。
具體型別見 `contracts/agent-routing`。

## agent-config-flow#16 — Session control 與訊息生命週期分離  ·  [Decision]

**Decision：** Status-bar picker 以獨立 requestId 提交 session control，不建立輸入訊息／execution
ID、queue chip 或 idle。Model 確認成功後由共用 control 層送一筆 system timeline 紀錄，沿用
formatConfigAck 與一般 content/history 路徑；同值 confirmed 也記錄一次確認，等待／拒絕／不確定
與逾時後晚到結果不產生成功訊息。紀錄確認的是 session 選擇，不宣稱當前推論已切換。Slash-origin picker 保留命令名稱，factory 組成正常 slash
訊息並入 FIFO；共同 UI 不抹除來源。Provider 共用真正的 setter，但直接控制不重用有
divider／idle side effect 的 query wrapper。同值仍回 confirmed，避免 pending 永不結束。Stop 會以 rejected 明確取消已進 queue 且未開始套用的 control，包含已排 microtask 但尚未呼叫 setter 的請求。停止期間到達 main 的新 control 與 send 等待 stop 和必要的原對話恢復。已開始套用者保留原確認與 uncertain 規則。新舊請求均不自動重送。

**Reason：** 設定變更不是推論工作，不能只為了抵達 setter 就等完所有 queued messages。
共用層負責一個 View 一筆 pending、correlation、timeout 與 start barrier，provider 封裝
實際套用及確認。完全分散的 provider lifecycle 會重複清理並產生不同排序；coalescing 與
多筆控制 queue 並非 MVP 必要，model／effort 也不能只按同 key 防競態。

**Application boundary：** Claude model／permission 使用 streaming setters；critical execution
期間延後。Effort 在前景 execution 結束後排空並重建 session；若仍有 active cycles 或
background tasks，在 mutation 前明確拒絕，不中斷背景工作。Copilot model／effort／allow_all
以 ACP response configOptions 確認，native mode 保留 notification gate 並延後。Codex
所有直接 controls 保守等 idle，保留原生 RPC／notification 確認與 uncertain gate。確認是
session 設定，不承諾目前 inference 已改用新值；尚無 Claude live session 時仍只是設定
下個 session 的 options，不宣稱 SDK 已預驗。協定／mock 證據不等於 live inference 保證。

**Failure boundary：** Deferred 不算套用時間；30 秒 apply timeout 從真正開始套用才起算。
明確 pre-mutation rejection 可繼續使用；setter／transport 結果不確定不宣稱回滾，不重送，
保留 queued input 並阻擋新 execution，要求 reconnect。UI recovery 必須先結束／停止工作並
明確取消 queued input，避免 restart 靜默丟資料。能力狀態仍只由 authoritative reports
更新，持久化沿用 per-View prefs 的 serialized mutation 與 confirmedPrefs explicit patch。

**Do not change casually because：** 新 execution 必須等 accepted control 完成；不能將
control 加入 message snapshot 或用控制結果結束 execution。Request 綁定 initialized
incarnation，reconnect／close 結束 pending，舊 ID 不得污染新 session。IPC progress 與
invoke 結果的送達順序不可作為保證，terminal 結果之後的 progress 必須忽略並記錄。
建立 wire 結果時只挑契約欄位，不可 spread inbound envelope 蓋掉 response type。
Claude 前景工作記錄提交時的 model revision；收到該工作回報的 resolved model 時，只有
revision 仍符合目前設定才允許 promotion，避免舊回覆覆寫執行中已確認的新 model 選擇。
