---
type: context
title: Agent UI
related:
  - architecture/agent-execution
  - contracts/agent-wire-protocol
  - contracts/agent-routing
  - context/agent-core
  - context/agent-config-flow
  - context/agent-providers
---

# Agent UI

> Agent View 的 renderer 呈現層：plan panel、status bar、picker form、事件/store 分離架構、訊息渲染原語。

## agent-ui#1 — Sticky Plan Panel：provider plan 都收斂成 snapshot  ·  [Decision]

**Decision**：AgentView 在 input 上方有個固定 panel，顯示當前 plan/todos 狀態。Backend 透過獨立 `AgentEvent::plan` event + `AGENT_PLAN` IPC channel 覆蓋式更新（不進 timeline；見 `agent-ui#5`）。Replace-semantics（每次直接覆蓋整段內容），content 為空字串時 panel 隱藏。

**各 provider 接法不同**：
- **Copilot（ACP）**：標準 `plan.entries` 轉成 checklist；draft `plan_update` 依 `plan.type` 讀取 `plan.entries` 或 `plan.content`，不讀取可選的檔案 `path`。Session driver 按 `planId` 保存完整替換內容，按首次出現順序以空行合併成現有 `{type:'plan'}` snapshot；`plan_removed` 只刪除指定 ID，重複或未知 ID 的移除為冪等操作，所有內容為空時隱藏面板。無 ID 的標準 plan 使用獨立槽位，避免 draft 刪除誤清標準計畫。狀態跨 prompt 保留、session 間隔離、forget 時清除；load replay 只累積計畫狀態，後續計畫事件再發完整 snapshot，仍不重播 timeline。這是現有單面板的相容投影，不提供多計畫選擇器或檔案開啟功能，也不新增 capability 宣告。
- **Codex（app-server）**：建立與恢復 thread 時明確設定 `tools.update_plan.enabled=true`，讓模型可使用原生 checklist 工具（上游預設關閉；不修改使用者 config.toml，也不切換 collaboration mode）。`turn/plan/updated` 的 `plan: [{step,status}]` 轉成 checklist snapshot（pending／inProgress／completed → `[ ]`／`[~]`／`[x]`）；空陣列清空 panel，explanation 不作為待辦。Plan mode 的 `plan` item 文字仍走同一個 `{type:'plan'}` snapshot，但不能取代獨立的待辦更新通知。Malformed snapshot 留診斷並拒絕整份更新，避免部分套用或誤清空；renderer 不感知 transport。
- **Claude**（SDK 0.2.x）：攔截 `TodoWrite` tool_use，把 `todos` 陣列轉 markdown checkbox
- **Claude**（SDK 0.3.142+ 起）：`TodoWrite` 被 `TaskCreate / TaskUpdate / TaskGet / TaskList` 取代，是 delta-by-id 不是 snapshot。Provider 內維護 `tasks: Map<taskId, TaskRecord>` 鏡射 SDK task store，每次 Task* 事件處理完都呼叫 `renderPlan()` 整份重發 `{type:'plan', content:md}` — 對 renderer 維持 snapshot 介面不變
- **Claude**：`ExitPlanMode` 直接用 `input.plan` 字串（兩個 SDK 版本都一樣）
- Provider 的 `/clear` 都要主動發空 plan event 清 panel（Claude 還要 clear `tasks` + `pendingTaskCreates` Map）

**Reason**：
- Plan/todo 是「持續被 mutate 的單一 state」，不適合塞在 chat history 裡（會洗版、看不到當下狀態）— 因此走獨立 event channel 不進 message timeline
- Plan panel 跟 message list 視角互補：panel 顯示 latest，list 顯示 history（tool call 何時被呼叫）
- Replace-semantics 跟各 provider 的原生語意吻合：provider內可維護 delta/cache，對 renderer 一律整份重發

**Do not change because**：
- 不要把 plan 放回 message channel — 是 state update（替換語意）不是 timeline append
- Tool call 不要從 message list 拿掉 — history 視角有用（debug 時看時間軸）
- 不要把 plan panel 做成 collapsible inside chat — 用戶要的是「永遠看得到當前狀態」

## agent-ui#2 — Status bar 內容由 provider 決定，renderer 只渲染  ·  [Decision]

**Decision**：Status bar 的所有「provider 知識」欄位（rate limit、context %、permission mode、effort）改用統一 schema：
- **純顯示欄位** → `StatusSegment = { text, severity? }`，provider 把 label 翻譯、reset 倒數格式化、severity 判斷全包好，renderer 只做 `data-severity` → CSS color 對應
- **Cycle 欄位** → `CycleOption = { value, displayName, severity? }`，provider 決定每個 option 的顯示字 + 嚴重度，renderer 負責選擇互動（點欄位開啟選單，選定後才更改）

狀態資訊以 `data-severity` 表達 normal、info、warning、critical。Prefs 欄位另有文字配色契約。Model 和 Effort 採中性色，權限依 provider 的 capability option 取 normal、warning 或 critical。既有 info 權限（例如 plan）在狀態列視為 normal。各 provider 依穩定的選項 ID 提供層級，主題決定文字顏色。執行狀態的圓點仍由執行狀態控制。

**Reason**：
- Vocabulary 跟 UX 訊號是 provider 領域知識（`five_hour` / `premium_interactions` / `bypassPermissions` 各自的危險程度），散到 renderer 寫 `if rateLimitType === 'five_hour' ...` 就是違反 `agent-providers#1`
- 選單開啟與選取行為是 UI 互動，硬塞到 data model 裡反而過度抽象 — 所以分兩種 schema：純顯示用 `StatusSegment`，可互動用 `CycleOption`
- 共用 helper（`severityFromUtilization`、`formatResetCountdown`）放 `providers/types.ts`，避免兩 provider copy-paste

**配套**：
- Claude / Copilot 都自己決定 quota label（`5h` / `premium`）跟 severity 邊界（例如 Claude 的 `status: 'rejected'` 即使 utilization 50% 也算 critical）
- 額度 tooltip 在 hover 與既有工作區控制項焦點入口顯示。以整條狀態列上緣為基準，留至少 4 CSS px，並依 pane 寬度換行。Renderer 在 App 本機時區將未來的 `resetAt` 顯示為 `MM-DD HH:mm` 或跨年 `YYYY-MM-DD HH:mm`。過期、無效、缺少時間與 unlimited 均只顯示原額度說明。底列倒數由 provider 格式化。
- 100% 不 cap — overage 真實顯示成 `120%`（Copilot 月配額用爆會超過 100%）
- Permission mode 顯示字也由 provider 決定（`default → ask`、`bypassPermissions` 原樣 + critical 嚴重度）
- Renderer 完全不知道 `five_hour`、`premium_interactions`、`bypassPermissions` 等字串存在

**Do not change because**：
- 不要把 severity 換成 raw color（`'red'` / `'#e06c75'`）— 失去抽象，主題切換時改不到位
- 不要把 cycle 結構也包成 `StatusSegment` — 選取行為是 renderer 領域，過度抽象沒效益
- 不要在 renderer 寫 quota / mode 的特殊翻譯（例如 `if (mode === 'plan') color = blue`）— 這是 provider 該決定的，severity 已經傳達意圖

## agent-ui#3 — Picker_request 收編 AskUserQuestion / Elicitation 為多題互動 form  ·  [Decision]

**Decision**：`picker_request` 是 agent 主動發起的多題結構化 form 唯一 channel：
- Wire shape：`prompts[]`（N 題）+ per-prompt `multiSelect` / `options[]`；`inputType: 'text' | 'number' | 'integer'` 時 renderer render 自填欄（覆蓋 AskUserQuestion 隱含 Other）
- `PickerResolvePayload`：`{ answers: Array<string | string[]> }` index-aligned 或 `{ cancelled: true }`
- 單選題切換答案來源時會清除前一個答案。選擇既有選項會清空自填欄，編輯自填欄會取消既有選取。多選題會將非空的自填值附加至已勾選的答案。
- Claude：`canUseTool` 攔 `toolName === 'AskUserQuestion'`，轉 picker_request，SDK output JSON 塞 `{ behavior: 'deny', message }` 餵回 model（GOTCHAS 有 hack 說明 + 回歸測試）
- Copilot ACP 尚未重建 elicitation → picker；Codex app-server 的 MCP elicitation 目前 fail-loud cancel。只有 Claude 的 AskUserQuestion picker 路徑完整啟用。

**Do not change because**：
- **不要把 permission 跟 picker channel 合併** — permission 的 "Allow/Deny/Allow and remember" 字串是 app-owned 需 i18n、picker label 是 agent-supplied 不能翻譯；resolve shape 也不一樣（`{behavior, scope?}` vs `{answers}`），合併要寫 adapter。Ownership 邊界從 channel 層退到 field-level discriminator 比分兩個 type 還醜
- **不要在 renderer validate 數字 min/max** — SDK 是仲裁者，validation 失敗 LLM 自己會 re-prompt
- **不要把 AskUserQuestion 加進 disallowedTools 退回純文字** — 我們已有 picker UI 跑完整流程

**驗證資產**：
- `scripts/spike-askuser.ts` — SDK 升級時跑一次驗 canUseTool deny+message hack 仍 work
- `src/agent-server/providers/claude/claude.test.ts`、`src/agent-server/providers/copilot/copilot.test.ts` — wire transformation 單元測試

## agent-ui#4 — Agent View 採事件 / Store 分離架構（InputZone 與 MessageList 間接相依）  ·  [Decision]

### Renderer state, events, and IPC

| 機制 | 職責 |
|---|---|
| Store | 集中管理 renderer 本地狀態。透過 store 讀取，透過具名 action 修改。Action 同步呼叫，可回傳值，例如 `peekAgentTab` 讀取或 `enqueuePendingSend` 寫入。 |
| Event bus（`src/renderer/events.ts`） | 傳遞跨元件事件或操作意圖，由其他元件或集中處理的 handler 訂閱。 |
| IPC（`window.shelfApi.*`） | Renderer 呼叫 main process 的唯一通道，preload 只負責 RPC 轉接。 |

需要立即取得回傳值時，直接呼叫函式。拆成 request／response event 會把一次同步操作變成非同步流程，還得額外配對請求與回覆。

UI 元件與 keybindings 透過 `emit()` 發出跨元件或跨子系統的操作意圖。呼叫 main 或跨子系統的副作用（例如終止 PTY、釋放 terminal、持久化）由 `App.tsx` 集中處理，或由它註冊的 handler 處理。子元件直接發事件，省去共同父層轉送 action 的 prop callback，減少耦合和連鎖渲染。

### Agent View example

**Decision**：Agent View 的輸入意圖走 event bus，訊息狀態由 per-tab store 持有：

```
InputZone ──enqueuePendingSend──────▶ agentTabStore (per-tab)
    │                                             ↓ subscribe
    │                                         MessageList
    └──emit('agent:send', ...)───────▶ EventBus
                                          ↓
                                 ipc-agent.ts handler
                                 （由 App.tsx 註冊）
                                          ↓
                                 shelfApi.agent.send(...)
```

職責分配：
- **InputZone** — 收輸入、emit event，**不知道 MessageList 存在**
- **MessageList** — subscribe store、純 render，**不知道 InputZone 存在**
- **EventBus** — 傳遞 action，不存 state（已存在 `src/renderer/events.ts`）
- **`ipc-agent.ts` handler** — 接收送出意圖並轉交 main，由 `App.tsx` 註冊
- **agentTabStore** — per-tab scoped，唯一 message state

兩個 sibling 間 **間接相依**：input 送出的訊息透過 store 流到 MessageList，沒有 prop 直接串、沒有共享 state 持有者。

**Reason**：透過事件和 store 協作，讓兩個 sibling 元件保有各自的職責：
- MessageList subscribe store slice → 只在 messages 變化時 re-render，input 打字不波及；不需要手動 memoize 一堆 props
- Tab unmount 才安全：messages 在 store 不在 component state，non-active agent tab 可 unmount 釋放記憶體不掉資料

**為什麼是這個架構而不是其他**：

| 選項 | 為什麼不採用 |
|------|------------|
| 父層 coordinator + 共享 state | 父層 state 變化照樣 cascade re-render，沒解決問題 |
| 直接 props 串 input ↔ messages | 耦合最緊，違反「sibling 不該知道對方」 |
| 純 event bus（messages 也走 event） | event bus 不適合存 state，messages 需要 source of truth |
| 純 store（input 也直接寫 store） | input 直接呼叫 store API，比 event bus 緊耦合；side effect routing 不明 |
| **Hybrid（採用）** | 動作走 event bus、狀態走 store，職責清晰 |

**Do not change because**：
- **不要把 input 跟 MessageList 透過共同父層 state 串** — 父層 state 變化照樣 cascade re-render，沒解決問題
- **不要把 messages 留在 component state、其他搬 store** — tab unmount 會掉資料
- **送出訊息的 IPC 由集中註冊的 handler 處理**。`InputZone` 準備輸入、登記本地 pending 狀態並發出送出意圖

**Related**：`storage#1`（Per-project storage）。

## agent-ui#5 — Agent Message Type 渲染原語化（9-variant union + Plan side-channel）  ·  [Decision]

**Decision**：`AgentMessage` discriminated union 從「provider 語意命名」（thinking / tool_use / file_edit / intent / slash_response / plan / text / system / error / user）重構成「**渲染原語命名**」9 個 variant，plan 從 message channel 抽出成獨立 AgentEvent。

新 union：
- 純 inline：`reply` / `note` / `system` / `error` / `user`
- 訊息列表已有內容時，只要分頁仍在執行或有待送訊息，列表底部就會顯示執行提示，回覆與 Thinking 串流期間也會保留。
- Provider 的 `status.runningDetail` 可在執行提示後顯示暫時文字。新字串取代上一段，省略欄位保留，傳 `null` 或回到 idle 時清除。此文字只存在目前分頁的執行狀態。
- Agent 回覆完成後，行內程式碼底色右側常駐低對比的複製圖示，圖示隨文字末段換行。滑鼠移入或鍵盤聚焦時加亮，成功時短暫顯示綠色勾號。文字可選取，連結內的行內程式碼保留連結操作。歷史回覆使用相同的顯示入口。獨立的 `pre > code` 區塊（含單行）仍在滑鼠移入或鍵盤聚焦時顯示複製按鈕，觸控環境直接顯示。剪貼簿保留程式碼的空白與換行。
- 可收合卡片（共用 `FoldBase` interface）：`fold_text` / `fold_code` / `fold_markdown` / `fold_diff`
- **`plan` 不在 union 內** — 走獨立 `AgentEvent::plan` + `AGENT_PLAN` IPC channel → 直接寫 `agentTabStore.currentPlan`，永遠不進 timeline

**Reason**：
- 依 [wire 渲染原語契約](../contracts/agent-wire-protocol.md)，renderer 對可收合卡片依 body 格式渲染。SDK 的 thinking／tool use／slash response 由 provider 轉換。
- 新增類似 entity 要新 type：未來加 MCP rich output、custom slash 等都要 variant + builder case + renderer case + CSS class
- 語意洩漏到 settings：舊 `AgentDisplayKey` 是 `thinking|tool_use|file_edit|intent`，使用者要記「Tool Use」對應到哪些工具；新 key 是 4 個 `fold_*`、跟 body format 1:1
- `slash_response` 跟 `tool_use` 結構同形但分兩個 type 是歷史包袱；`file_edit` 成功/失敗用不同 body shape 本來就該共用 fold 殼（這四個舊 type 都已併入新 fold_* 系列）

**Key Q-locked 決策**：
- **`note` marker（▸）由 renderer 渲染** — provider 只給純內容，視覺契約跟 `error` 紅色 / `reply` markdown 同層級
- **`subtitle` 截斷由 CSS 處理** — provider 給完整字串、renderer CSS truncate + `title={subtitle}` tooltip 給 hover 看原文，不在 provider 截斷
- **`errorMessage` 兩層分工**：
  - `fold_*` 卡片的 `errorMessage`：tool/action/slash 回報的錯誤（例如命令無法執行、Edit old_string not found、/compact 失敗），紅色 banner inline 在卡片內
  - `AgentEvent::error` (無 msgId)：transport/framework 失敗（連線斷、agent-server 沒起來、JSON parse fail），main 端 `dispatchEvent` mint msgId 轉成 renderer `error` message
  - `OutgoingMessage msgType='error'`：provider 業務層錯誤（已有 turn 上下文）
- **`fold_code` vs `fold_markdown` 區分**：markdown 是否解析。`fold_code` 用 `<pre>` 不解析（shell stdout、raw output 含 `*` `#` 不會誤判）；`fold_markdown` 解析 markdown（slash 結果、MCP rich text、想顯示 code 包 ```lang fence）— **不另開 `fold_json`**
- Codex 的 `MCP tool` 卡片沿用 `fold_markdown` 的卡片收合及區塊預覽（見 agent-ui#19）。Renderer 從既有卡片格式取出 Arguments 和 Result，讓 JSON Arguments、一般文字及 JSON Result 隨可用寬度換行。一般文字以原文呈現，保留換行、縮排與剪貼簿內容。含明確程式碼圍欄的 Result 沿用 Markdown 排版，其中 JSON 圍欄支援視覺換行。歷史卡片採同一規則。
- **`FoldBase` interface 共享** label / subtitle / errorMessage，避免四個 fold 重複定義
- **失敗卡片的展開與摘要**：四種 fold 卡片在每次掛載後首次有失敗詳細內容時自動展開。可用滑鼠或鍵盤操作同一個標題按鈕，重複的失敗更新會保留手動選擇。`errorMessage` banner 與命令執行狀態位於詳細內容區外，收合時仍可見。只有錯誤摘要的卡片維持既有標題呈現。重新掛載或從歷史載入時會重新套用首次展開規則。
- **`fold_code` 閱讀控制**：Settings → Agent → Display 的 Command output preview lines 設定全域預覽行數，接受正整數，儲存後立即套用。預設最多顯示 16 個畫面行（含自動換行），預覽無捲軸。輸出超出預覽時以輸出框底緣中央的雙箭頭切換預覽與全文（展開向下、收合向上），按鈕位於捲動區外；全文沿用限高捲動區，兩種模式均可複製全部已收到的輸出。沒有獨立 details 的卡片展開時顯示完整 subtitle 並隱藏標題列的重複 subtitle，收合時恢復單行預覽；有 details 時依下述描述與詳細文字規則呈現。不提供第二層 Show／Hide details。保留換行、引號與既有 redaction；不解析 command 或補讀重導向檔案。控制只依渲染原語，不判斷工具名稱。沒有輸出的空 body 不顯示空白輸出框。複製失敗顯示回饋並記錄 msgId／target，不記錄文字內容。
- **`fold_code.execution` 可選狀態**：狀態與 exit code 不從 body／錯誤文字推測。succeeded 是正常結果，不顯示成功 badge 或 exit 0，但 metadata 照常保存供狀態對帳與歷史恢復；其他狀態提示在收合區外，失敗收合後仍可見。failed 有明確非零退出碼時，顯示 `Exited with code N` 並保留警示樣式與輸出。退出碼對應整次呼叫，無法判定個別命令的語意；既有 History 只隱藏與退出碼重複的舊 Codex 通用 banner，其餘診斷照常呈現。failed／declined／interrupted／unknown 首次出現時採與失敗相同的展開策略。已確認 terminal 不被晚到 running／partial output 改寫；衝突 terminal 留診斷，unknown 可被後到的確定結果補正。idle、exit snapshot、reload 對有 metadata 的未完成卡片標結果未知，即使已有輸出；不宣稱程序已停止。無 metadata 的舊卡維持舊邏輯。
- **Provider 證據範圍**：Codex commandExecution 的 inProgress／failed／declined 直接映射；completed 只有明確 exit 0 才 succeeded，非零為 failed，缺 exit code 為 unknown。矛盾或未知原始欄位留警告。ACP execute-kind 依標準 tool status（pending／in_progress／completed／failed）映射；Claude Bash 依 tool_use／tool_result.is_error 映射。後兩者表示工具呼叫結果，不代表背景程序已結束，也不解析文字取得 exit code。其他工具維持無 metadata；目前沒有 provider 將 turn 取消直接映成 interrupted。
- **描述與詳細文字**：fold_code 可提供獨立 `details`，此時 subtitle 收合／展開都留在標題，details 在展開區可複製；空字串表示只有描述，不把描述當程式碼。省略 details 的舊訊息沿用 subtitle 移入展開區的行為。非空 details 即使沒有輸出仍可展開。這避免把 provider 的人類描述誤當完整命令，renderer 不解析工具或命令語意。
  ACP 工具沒有結構化檔案路徑、以 title 作描述時，也明確提供空 details，展開直接顯示結果；此規則不依語言、標題長度或 Tool 字樣猜測，不改動檔案路徑與實際命令的呈現。
- **輸出複製入口**：fold_code 的詳細文字（details 或舊訊息的 subtitle）與 output 各使用內容容器右上角複製圖示，不占獨立控制列；按鈕在 pre 外並保留鍵盤焦點、tooltip 與複製回饋。成功時該按鈕短暫顯示勾勾，1.5 秒後恢復，不新增文字列以避免卡片高度跳動；失敗仍顯示錯誤文字。即使目前只顯示預覽，仍複製完整原始 output。兩個複製入口分別使用 Copy details／Copy output 的可存取名稱；長輸出預覽控制仍獨立。命令／路徑使用次要文字色，輸出維持主要色；相鄰內容區之間留 12px，若有長輸出控制列則在命令區與控制列之間留 12px，以區隔輸入資訊與結果。
- **不做 hidden** — `collapsed` 留 header 在 timeline 事後 trace；hidden 違反「不在意但回頭要找得到」原則
- **Plan 抽出獨立 event channel**：plan 是 state update（替換語意，當前 plan = X），不該擠進 timeline；error 不像 plan 抽出是因為它兩層都該進 timeline（差別只在來源層級）
- **Streaming flag 留在 `WithMsgId` 最外層** — 是 lifecycle metadata 跟 msgId 同類，不是 content 屬性。實際只有 `reply` / `fold_text` 會用，其他 type 不設

**不做 migration**：
- User = developer，IDB 歷史可棄
- Settings 舊 key (`thinking` / `tool_use` / `file_edit` / `intent`) 直接拿掉、不轉換
- 歷史 IndexedDB v3 → v4 已採 clean break，SQLite 遷移沿用此相容邊界

**Do not change because**：
- 不要在 renderer 加任何「if (toolName === ...) special case」分支 — 渲染決策走 type，type 決策已在 provider
- 不要把 plan 放回 `AgentMessage` union — plan 屬性是「替換式 state update」、不是 timeline append
- 不要把 `fold_*` 收回成單一 `fold` type + `bodyFormat: 'text'|'code'|'markdown'|'diff'` discriminator — TS narrowing 變兩層，format-specific 欄位擴充會污染其他 fold 類
- 不要在 renderer 解析 label / content 語意（例如「label === 'Thinking' 就顯示閃爍 caret」）— 動態 affordance 純靠 `streaming` flag + body cursor
- 不要為 errorMessage 也加獨立 setting key — 永遠強制顯示，不暴露關閉選項

**Related**：`agent-config-flow#2`（Slash 內部 dispatch — slash_response type 廢除、改 emit fold_markdown）、`agent-ui#1`（Plan panel — 從 message channel 攔截改成獨立 event channel）。

## agent-ui#6 — App.tsx 解構 useStore() 必須包含所有使用的欄位  ·  [Gotcha]

**Symptom**：`settings is not defined` ReferenceError，app 白屏。

**Root cause**：`const { projects, activeProjectIndex, sidebarVisible } = useStore()` 漏了 `settings`，但後面直接用 `settings.themeName`。在 minified bundle 中變成未宣告的變數。

**Fix**：確保 `useStore()` 解構包含所有後續使用的欄位。

## agent-ui#7 — Agent View 初始化及 dispatcher 重連提示 · [Decision]

首次初始化維持 pane-scoped dim+blur overlay。初始化進行中以 `role="status"` 顯示 spinner 與 `initPhaseLabel` 的階段文字。初始化失敗以 `role="alert"` 顯示原因與 Retry。兩種情況都停用輸入。

已 ready 的 Agent View 收到 dispatcher health `dead` 時，在輸入區上方顯示 pane-scoped 「Connection lost」alert 與 Reconnect 控制。文字、游標與附件留在原 composer。Reconnect 沿用既有 retry-init 及 project refresh，將恢復狀態記在同一個 tab，並顯示 `Reconnecting…`。新 dispatcher 會在 capability probe 完成前發布 health seed，因此送出要等 health 恢復且 init 回報 ready。重連失敗時保留草稿與重試控制。

停止確認後，健康的 Agent View 維持 ready。Enter 和 Send 都將輸入交給同一個 queue，CLI 恢復後依序執行。若恢復失敗，timeline 保留已接受的輸入並顯示原因。設定結果未確認時，**Retry settings** 在同一對話執行讀回；只有符合原請求的對帳結果才能清除提示。確認需要登入時，由 AuthPane 接手。Composer 保持掛載並保留草稿。

AuthPane 顯示期間也保留原 pane 的連線提示與 Reconnect。dispatcher 斷線或恢復期間停用依賴 dispatcher 的裝置登入與認證檢查操作。開始重連時清除舊 dispatcher 的 device code 與輪詢狀態，讓使用者在新連線就緒後可重新登入或 Retry。

**Init phase ownership**：會回報 deploy / connect / checking-auth phase 的 capability probe 屬於 init / re-init lifecycle；發起它的 workflow 必須對稱送出 terminal `ready` 或 `failed`，不能只把 `initStatus` 推回 `starting`。登入完成後的 re-init 是這類 workflow：成功時先發布 fresh capabilities / auth state 再送 `ready`，probe error 則帶 reason 送 `failed`。

AuthPane 的手動 `checkAuth` 是不同 surface：busy / error 由 AuthPane 自己負責，所以 auth-only probe 從 process setup 到 capability RPC 都必須 phase-silent，不可改動既有 `initStatus`；成功結果仍要經共用 post-auth result path 發布 fresh capabilities，避免 pane 清掉後 models / modes / commands 還停在未登入時的空資料。Renderer-facing check 只需要 boolean，structured capabilities 保留在 main/backend 邊界內。

手動檢查進行中停用重試按鈕。`checkAuth` IPC 拒絕時，AuthPane 保留登入提示，以 alert 顯示失敗原因，並在 `finally` 恢復重試按鈕。只有確認認證成功才解除登入提示。

Device login 的開始 IPC 拒絕或回傳 false 時，以 alert 顯示原因並恢復 Log in 和 Retry。取消 IPC 拒絕時，保留 device code 與輪詢狀態，以 alert 顯示原因並恢復 Cancel。Provider 的 `auth_login_done` 決定已開始的登入結果。

**Related**：[connection-health#8](connection-health.md)、[Agent Dispatch](../architecture/agent-dispatch.md)、[ConnectionOverlay](../../src/renderer/components/agent/ConnectionOverlay.tsx)。

## agent-ui#8 — Agent tab store 生命週期跟 logical tab，不跟 component mount  ·  [Decision]

**Decision**：`agentTabStore` 的 entry 由 AgentView mount 做冪等初始化，但只在真正的 agent tab teardown 時刪除。React component unmount 只卸下 view，不代表 logical tab 已被刪除；所有 close tab、remove project、disconnect project 路徑都經過統一 teardown owner。

**Reason**：renderer store 持有 messages、capabilities、auth、queue、tasks 與 init status，生命週期屬於 logical tab。父層 reconciliation、layout 或其他 view 結構變化可能讓 component unmount/remount；若 cleanup 在 unmount 時刪 store，同一個 live backend session 會被重建成 renderer 預設 `starting`，並遺失其餘 renderer-local state。

**Do not change casually because**：不要把 store deletion 放回 AgentView effect cleanup，也不要在個別 close/disconnect handler 各自複製 cleanup。前者把 render lifecycle 誤當 domain lifecycle，後者會讓某些 tab-removal path 漏清或重複清理。

**Related**：`projects#1`（mounted project/tab identity）、`src/renderer/tab-teardown.ts`。

## agent-ui#9 — 訊息列是 CLI 式線性 timeline，不以 execution 分組  ·  [Decision]

**Decision**：`MessageList` 直接依 per-tab store 的 message 順序渲染，不把 user / agent 訊息衍生成 execution block，也不接收 start marker。新 `msgId` 依事件到達順序 append；既有 `msgId` 就地 upsert。`executionId` 只留在 main/backend 的 status、cancel、idle 與 permission lifecycle routing，不得影響 renderer 的訊息可見性、DOM 分組或間距。

唯一保留的階層衍生是 subagent `parentToolUseId`：`buildMessageTimeline` 只把訊息收進前面已出現、實際能承載 nested UI 的 `fold_code` 工具卡；父卡不存在或不能承載 children 就 fail-visible 放回 top-level。這是工具內容的歸屬，不是對話 turn。

**Streaming settlement**：renderer 是文字 delta 的唯一 accumulator。execution active 時只有最新 live segment 顯示 caret；idle 會 settle 並持久化當下 partial。idle 後若又收到 chunk，仍 append/upsert 且立即持久化，但保持 settled、沒有 caret，也不把 execution 狀態翻回 active。

**Reason**：conversation content 已是 session-scoped delivery，store 本身也是 ordered flat array。UI 再按 execution 重建區塊既重複建模，也讓延遲 finalize、server auto-resume 或邊界 attribution 影響顯示；訊息是否出現不應依賴控制層 metadata。

**Do not change casually because**：不要為了視覺分段重新加入 start marker、用 `executionId` key DOM、或把「找不到 execution」當成不 render 的理由。若需要閱讀間距，只能根據訊息自身 presentation type 做 styling，不能恢復 execution lifecycle coupling。

**Related**：`architecture/agent-execution`、`contracts/agent-wire-protocol`、`background-tasks#7`、`src/renderer/components/agent/MessageList.tsx`、`src/renderer/agentTabStore.ts`。

## agent-ui#10 — Clear History 必須使進行中的 history hydration 與 chunk buffer 失效  ·  [Gotcha]

**Symptom**：Clear History 已把 timeline 清空後，舊的 tool / reply 卡片又出現；SQLite rows 可能已經刪除，但 renderer memory 被舊 snapshot 回填。

**Root cause**：Agent tab 初始化會透過 IPC 非同步讀取 SQLite，而 clear 不會取消已送出的 load；若舊 load 在 clear 後才 resolve，就會把 pre-clear snapshot merge 回當前 store。同時，renderer 的串流批次 中尚未 flush 的 stream chunk 也能在 clear 後 append 回 timeline。

**Fix / note**：Per-tab history load 使用 per-init identity token；init 捕捉 token，clear 與 remove 先 invalidate，load resolve 時只有 token 仍一致才可 merge。Clear 先同步發布 pending chunk 並取消 timer，再清除已發布的訊息及待儲存快照。這只使 renderer-owned pre-clear work 失效，不改變 session-scoped content 可在 execution idle 後抵達的契約（`agent-ui#9`）。

Agent View 的 Clear History 在回覆中、尚有 pending sends 或沒有訊息及背景任務卡片時停用。確認視窗會說明清除該 View 的訊息、本機儲存的訊息歷史及背景任務卡片，並保留草稿與 provider 對話脈絡。切換 View 會關閉確認視窗。原生確認視窗優先使用 Escape 關閉，取消 pane 中待確認的停止手勢。確認前以最新 store state 比對原 tab/session、回覆與排隊狀態，以及開窗時的訊息和任務卡片快照。若期間有新回合或歷史更新，原確認失效。

## agent-ui#11 — SQLite dirty snapshot 必須依 session + msgId upsert  ·  [Gotcha]

**Symptom**：重新開啟 agent history 後，同一則 Copilot reply 出現多張逐步變長的副本；live timeline 原本只有一張。

**Root cause**：execution idle 後仍可收到合法的 session-scoped late chunk（`agent-ui#9`）。每次 late flush 都會產生同一 `msg.id` 的較完整 settled snapshot；若 persistence 逐次新增 row，不同 save window 就會把同一 logical message 寫成多筆 row，hydration 再逐筆顯示。

**Fix / note**：SQLite 對 `(session_id, msg_id)` 設唯一約束。Dirty save 的 UPSERT 更新 timestamp 和 payload 並保留 `db_id`，讓相同 timestamp 的訊息維持插入順序。舊資料匯入也使用同一約束，保留 SQLite 已確認的快照。

**Related**：`agent-ui#9`、`agent-providers#37`、`src/renderer/storage/agent-history.ts`。

## agent-ui#12 — Message auto-follow 只能捲動 timeline 本身  ·  [Gotcha]

**Symptom**：Agent View 的 message history 看似被壓成一小條，input 與 status bar 整體上移，pane 底部留下空白；DevTools 顯示 `.agent-messages` 的實際高度仍然正確，把 `.terminal-view.scrollTop` 設回 `0` 後版面立即恢復。

**Root cause**：對 timeline 尾端 sentinel 呼叫 `scrollIntoView()` 時，瀏覽器可以為了讓 target 可見而捲動所有 scrollable ancestors；`overflow: hidden` 只隱藏 scrollbar，仍允許程式化捲動。因此 auto-follow 除了捲 message history，也可能改變 `.terminal-view.scrollTop`，讓整個 AgentView 被祖先 viewport 裁切。

**Fix / note**：auto-follow、tab 重新顯示與 Jump to latest 都直接對 `.agent-messages` 呼叫 `scrollTo({ top: scrollHeight })`。不要用 `scrollIntoView()`，也不要靠每次強制重設外層 `scrollTop = 0` 掩蓋已發生的位移；回歸測試必須同時確認 timeline 能到底、且 `.terminal-view.scrollTop` 維持 `0`。

列表依原生 scroll 事件更新跟隨狀態，因此拖曳捲軸、點擊軌道、wheel 或鍵盤離開底部都會暫停跟隨。向上的 wheel 與列表焦點下的向上捲動鍵會提早暫停，讓瀏覽器完成原生捲動。往下回到距底部 8 px 內、點擊 Jump to latest 或新增尾端 user 訊息會恢復跟隨。8 px 容差也涵蓋 Chromium 在 Jump 後送達的少量原生捲動位移。切走 tab 時保留跟隨狀態，切回後只有正在跟隨的列表會追上最新內容。串流更新在畫面繪製前直接定位到底部。

開關諮詢 transcript 或調整窗格會改變列表可用尺寸，單靠訊息更新無法處理這類重新排版。可見列表用 ResizeObserver 在繪製前依既有跟隨狀態貼底。Chromium 可能在 ResizeObserver 前派送排版造成的 scroll 事件，列表在尺寸待處理時略過該事件，保留使用者的跟隨狀態。

**Related**：`src/renderer/components/agent/MessageList.tsx`、`e2e/agent-flows.spec.ts`。

## agent-ui#13 — 輸入來源只呈現已保存的發送時 metadata  ·  [Decision]

**Decision:** user timeline 與帶 canonical metadata 的 pending chip 共用來源標示。
舊 Telegram 訊息顯示 Telegram，Agent 顯示 From 加發送時 displayName；一般 Agent View
輸入及沒有來源 metadata 的舊 history 不加標籤。標籤是文字，與正文及回覆要求分開。

**Reason:** 同一 View 可顯示人工、委派和舊 Telegram 輸入，需要看出來源而不修改
訊息內容或路由。發送時名稱快照能在來源 View 改名、關閉或 history 恢復後維持
原有語意；從正文、目前 View／provider 猜測來源則會誤標或改寫歷史。

**Do not change casually because:** source label 不證明權限，不增加回覆工具或自動
回覆引導；入口來源驗證與穩定身分仍由原有邊界管理。不要為呈現標籤遷移 history、
查目前名稱或把 provider 細節帶入 renderer。舊資料缺 metadata 時不補猜測值。

## agent-ui#14 — 訊息列表 gap 與使用者輪次留白 · [Decision]

主對話與巢狀子代理列表共用 `--agent-message-gap`。訊息列外距預設為 0，非首列的使用者訊息在列表 gap 之外另加 `--space-3` 的上方留白。排在另一則使用者訊息正下方的待送訊息只使用列表 gap。使用者泡泡使用主題 `terminal.cyan` 的半透明底色與 `--radius-control` 圓角，保留文字內距。青色底色讓使用者泡泡與使用 `--surface` 的 Markdown 程式碼區塊容易區分。一般訊息保留少量上下 padding，Command 標題保留點擊內距，Markdown 與展開內容保留各自內容排版。

Settings → Agent → Display 的 Message spacing (px) 保存為全域 `agentMessageGap`，預設 2px；接受非負有限數值，允許小數且不設上限。沿用 Save／Cancel 草稿流程，Save 後套用到所有 Agent 列表，不涉及 provider 設定。改間距時只在原本跟隨底部的列表補捲到底，避免將閱讀歷史的使用者拉回最新訊息。

## agent-ui#15 — 檔案操作名稱與內容格式分離 · [Decision]

Shelf 定義共通顯示原則，provider 根據原生資料的結構與完整度實作：可靠辨識的操作用 Create file／Read file／Edit file／Delete file／Move file；內容決定 fold_diff、fold_code 或 fold_markdown，不固定操作對 card。無法辨識的資料保留原文 fallback 與診斷，不從空字串猜刪檔或從工具名稱猜新增。Renderer 不認識 provider 工具，沿用既有格式設定，不增加 CRUD config。

Codex add/delete 提供檔案原文，使用 fold_code；一般 update 與帶內容的搬移提供可解析 patch 時使用 fold_diff；純搬移的目的路徑顯示在 subtitle。解析失敗保留原始 Markdown fallback。fold_code 明確空 body 且無 nested children 時只顯示標頭與既有錯誤／狀態區，不提供空展開；摘要保留箭頭欄位的空位，使標題位置與列高對齊一般卡片，但不顯示箭頭或提供展開互動。缺 body 仍表示 pending，兩者不可混淆。格式改變會自然改用對應的既有展開設定。

Codex 獨立 path/move_path 顯示值按執行環境 cwd 縮短：專案內相對路徑、專案外原樣；不修改原始資料與 body 內文。工具與命令的內文不做路徑替換。commandActions 可能只列出複合命令的一部分讀取動作，因此 Command 保留完整命令與輸出，不以單一 read action 假裝是純讀檔。

Claude Read／Edit 使用明確檔案標題；Write 開始時不猜新增或覆寫，成功結果的 type:create/update 才決定 Create file／Edit file。僅對單一 tool_result、有效結構與相同原始 filePath 採用 SDK tool_use_result；結果的實際內容優先於輸入預覽。structuredPatch 通過行數與共通 hunk 驗證後使用 fold_diff；無 patch 或 patch 異常時保留結果文字（Edit 保留結果 oldString/newString），異常留診斷。缺結果、配對歧義、路徑不符或工具失敗時維持既有結果／錯誤行為。originalFile:null 不作新增依據，因大檔覆寫也可能沒有原文。獨立路徑顯示採共通 cwd helper，Read 範圍與內文保持原樣。

Copilot ACP 的 read/edit/delete/move 在附帶 locations.path 或 diff.path 時使用 Read file／Edit file／Delete file／Move file，Find／Search 仍保留其分類。獨立路徑依 session 執行環境 cwd 縮短；完成更新省略 locations 時沿用同一 toolCallId 的路徑，明確提供空陣列或 null 則清除。原始路徑與內容不變；new/load/resume 均保存 cwd，renderer 不參與工具分類。實際 read/edit 事件可提供路徑及 diff，但新增／刪除也可能只表示為 edit 與空字串，因此不從空 oldText/newText 猜 Create／Delete。只有 shell execute 事件時保留命令，不猜 CRUD，也不解析 shell 包裝。

## agent-ui#16 — Agent tab provider identity is independent of its label and connection · [Decision]

**Decision:** Agent tabs resolve provider identity from the canonical session-keyed Agent View, with the registry name in the icon tooltip and tab accessibility description. One renderer component selects local SVGs for Copilot, Codex and Antigravity, and the ordinary letter C for Claude. The C is Shelf's text identifier, not a brand logo; Claude artwork is excluded because its usage conditions remain unresolved. Internal or unknown providers use the generic Agent fallback. Text and monochrome masks inherit theme text color and remain separate from unread/mute indicators. Only Agent tab labels truncate to reserve room for the icon and controls.

**Reason:** Custom names and disconnected or starting backends do not reliably identify the provider. Distinct marks or ordinary text identifiers allow recognition without hovering; a shared fallback for all providers would defeat that purpose. The decorative icon adds no duplicate accessible text. Local assets avoid network dependencies and preserve inspected geometry. The text alternative completes the UI without making a legal determination or requiring brand permission from the user.

**Do not change casually because:** Runtime status and provider identity are independent. Asset sources, pinned revisions, copyright licenses and trademark limitations are recorded in `src/renderer/assets/agent-providers/README.md`; the license notices also travel inside each SVG. Future brand assets need the same review, with one presentation mapping rather than provider-specific conditions across tab consumers. The shared provider registry must not depend on renderer asset URLs.

## agent-ui#17 — Composer 共用 Send／Stop 與 pane 鍵盤操作 · [Decision]

Composer 右側使用同一個按鈕。閒置時顯示 Send，沿用 Enter 的文字／附件、初始化、重連、委派及圖片準備防護。執行或佇列尚未清空時顯示 Stop。Enter 仍可送入伺服器佇列，Shift+Enter 插入換行。

輸入框、訊息列表及 pane 內其他可聚焦元件共用 1.5 秒雙 Esc。Escape 先交給上層選單、預覽或對話框處理，關閉手勢會使待確認的 Esc 失效。按住 Esc 產生的重複事件不計入。焦點離開 pane 或 pane 隱藏會取消待確認的 Esc。Stop 按鈕與雙 Esc 共用中止路徑，清除已排隊的訊息並保留尚未送出的文字和附件。Copilot／Codex 初始化完成後，即使閒置仍可用雙 Esc 停止 provider 的晚到工作，參見 [agent-providers.md](agent-providers.md) 的 agent-providers#43。

訊息列表容器可在點擊空白或拖曳選取時保有焦點，供原生捲動、選取及複製使用。Chromium 收到 Esc 後可讓該容器符合 `:focus-visible`，即使容器已略過 Tab 巡覽。CSS 只移除容器本身的原生外框，子控制項各自的焦點提示照常顯示。

共用摺疊標題的滑鼠點擊完成展收後，訊息列表在文字選取已收合時將焦點交回同一 pane 的 composer，並保留歷史捲動位置。這讓下一次 Esc 及 Enter 由 composer 收到，即使點擊前焦點在編輯器外。Chromium 若在 Esc 時仍聚焦標題按鈕，會讓按鈕符合 `:focus-visible` 並顯示 2px 外框。鍵盤啟用標題時保留原焦點和焦點提示，讓使用者繼續操作展收與閱讀控制項。

Split 容器填滿工作區，為 pane 內以絕對定位呈現的 Agent View 和 Terminal 內容提供非零高度。焦點隔離的 E2E 先確認兩個 pane 實際可見，再將焦點在 Agent 訊息列表和 terminal 輸入之間切換。

## agent-ui#18 — Agent 決策面板的鍵盤焦點 · [Decision]

工具核准與結構化問詢出現時保留當前焦點。用 Tab 或滑鼠把焦點移入面板後，方向鍵、Enter 與 picker 的 Space／Esc 才交給該問詢處理。問詢自填欄的 Enter 可送出答案。方向鍵離開自填欄時把焦點移回面板，後續按鍵仍作用於同一問詢。IME 組字期間由輸入法處理按鍵。

工具問詢的鍵盤 capture 限於面板，讓同一 Agent View 的 composer 仍可用 Enter 送出或排隊。從 slash 開啟的本機設定選單聚焦目前選項並沿用面板鍵盤操作。全域提示則依各自的 overlay 接收按鍵。

狀態列設定選單由同一 View 的 composer 接收方向鍵與 Enter。方向鍵移動反白與箭頭，並以目前項目標記及即時狀態文字提供輔助技術資訊。主鍵點選選項時保留 composer 的 DOM 焦點。Enter 確認一次並保留草稿，長按產生的重複事件不會送出草稿。

Esc 可從同一 pane 取消設定，包含點擊空白處後落在 body 的焦點。取消保留草稿、設定與正在執行的工作，並重置停止手勢。上層介面或 IME 使用按鍵期間，設定選單讓出鍵盤事件。工具權限與結構化問詢優先於設定選單。相關斷言見 [Agent 鍵盤操作驗證](../verification.md#agent-鍵盤操作)。

狀態列可見期間共用一個尺寸觀察器。欄位加入或移除時同步更新觀察目標；欄位或容器尺寸變更時依實際列位置更新分隔線。隱藏或卸載時釋放觀察器。

## agent-ui#19 — Agent 閱讀區與底部面板各自捲動 · [Decision]

底部的問詢、Plan、背景工作與委派面板共用可捲動區域，最多佔 Agent View 高度的一半。訊息列表保留最小高度，composer 位於面板區域之外。Plan 維持在訊息區下方，沿用原有的顯示條件與面板內捲動。

Composer 使用 CSS `field-sizing: content` 隨草稿換行增高。單行為 24px，超過 200px 時在輸入框內捲動，避免每次編輯都從 JavaScript 寫入高度後同步讀取版面。歷史捲動區使用 `contain: layout style` 界定內部版面。Jump to latest 在該區內 sticky 定位，歷史圖片預覽使用原生 modal dialog 的 top layer，補全選單和 Esc 提示位於歷史區之外。

`@` 檔案補全與 `/` 命令共用非 modal 選單。選單左緣對齊 composer 輸入列，透過各 Agent View 的 CSS anchor scope 貼住本 pane 的歷史區底緣，最多顯示五列。底部面板壓縮歷史區時，清單上限隨可用高度縮小。選單脫離排版流，保留歷史區與輸入區幾何。選取列移出可見範圍時只調整清單自身的 `scrollTop`，避免瀏覽器連帶捲動祖先。檔案列以檔名為主、目錄為輔，補全與可存取名稱使用完整相對路徑。

Autopilot 使用 app 共用右側欄。底列入口位於 Notes 左側。每個 parent 以「專案 / Agent View」為標題，列間以細線分隔，worker 在所屬 parent 下縮排。標頭顯示 worker 總數，各 parent 列顯示各自的操作、授權摘要與狀態。Worker 摘要上排由左至右排列展開箭頭、分支及純文字報告數量。有報告、進度或錯誤時，整個上排是原生按鈕，支援 Enter、Space 及 `aria-expanded`。展開後箭頭朝下。沒有報告時省略數量。沒有細節時，上排只顯示分支文字。分支及下排的 provider／模型貼近樹狀引線並共用左緣，展開箭頭位於引線末端與文字之間。下排顯示 provider、模型與狀態；worker 狀態為 Unknown 時隱藏 Intervene。停止委派置於摘要右側，展開報告時維持在摘要兩排的垂直中心。切換專案或分頁時依 parent View 身分保留 worker 清單及報告的展開狀態。面板獨立捲動，窄欄允許長標題、分支、模型與授權摘要換行。權限與回報提示以視窗為定位範圍，避免被捲動區裁切。

Autopilot 側欄只列出已連線 Project 的 parent 群組，標頭只計算這些群組登記的 worker。Renderer 以 parent 所屬 Project 有 runtime tabs 判定連線，Agent View 暫時不可用時仍顯示 Parent unavailable。已連線 Project 的零 worker 群組以及 worker 已斷線的群組仍可見。Project 斷線會隱藏整組，重連後由現有快照顯示原有委派與授權。

已登記 worker 的 × 開啟獨立居中的 Stop delegation 確認。Shell DOM 的 modal top layer 仍在原生 Project View 下方，因此確認使用 Shell 的最上層原生 View。Shell 開窗時捕捉該列的 parent View、task ID 與 delegation ID，確認後由主程序核對同一筆登記。開啟時聚焦 Cancel，取消或按 Escape 後回到 worker 的 ×，確認後聚焦側欄的關閉按鈕。確認保留 worker 的報告與 worktree。

主程序首次成功保存某個 parent View 的 worker 綁定後，只有當該 View 是前景分頁且共用右側欄皆未開啟時，renderer 才自動開啟 Autopilot 並保留現有焦點。背景或其他側欄使用中時，底列入口顯示提示點，直到開啟側欄。重啟後的初始快照及接續只刷新清單。

Worker 引線沿用左側 subproject 的樹形規則。前方 worker 的垂直線延伸到下一列，最後一列的垂直線止於分支標題的橫線。展開報告後，引線仍以分支標題為基準。可見的 worker 清單在第一列前留白。Worker 列的 hover 與焦點底色涵蓋面板全寬，左右留白屬於列本身，展開與停止委派仍由各自的按鈕接收點擊。分支名稱沿用等寬字體設定。

底列、快捷鍵與面板關閉按鈕各自控制指定的右側面板。Notes、Skills 與其他面板可同時開啟，開啟另一個面板時保留現有編輯器及草稿。主動關閉 Notes 或 Skills 時，各自執行其離開檢查。保存期間只合併同一面板的重複關閉請求，另一個編輯器或面板仍可操作。保存失敗時，原編輯器保留草稿供重試。

一般回覆與 Markdown 卡片的灰底 fenced code，以及 MCP Arguments／Result 的灰底 JSON 與原始輸出，各自以排版後的高度（含視覺換行）判斷是否超過 300px。短區塊顯示全文，超高區塊各有按鈕可原位展開及縮回。複製一律取完整區塊原文，水平捲動及換行方式沿用各區塊的排版。Markdown 與 MCP 卡片的普通文字自然排版，對話列表負責垂直捲動。卡片標題控制整張卡片的收合。Diff 卡片維持 300px 的可捲動預覽及全文切換。

已排隊與已開始執行的使用者訊息共用附件呈現。排隊時使用本機已備妥的縮圖與檔案顯示名稱，使純附件訊息等候期間也有可辨識的內容。

歷史訊息的縮圖從該筆訊息保存的 `images` data URL 開啟 Shelf modal。標題優先使用對應圖片檔名，沒有附件 metadata 的歷史使用 `Image 1` 等標題。預覽先按比例顯示完整圖片，點圖可在原始尺寸捲動檢視，再點一次回到整圖。Close、Escape 和點背景都會關閉預覽並保留歷史列表的捲動位置。排隊中的縮圖維持靜態顯示。

## agent-ui#20 — Agent 執行中的無輸出計時 · [Decision]

Agent View 自當前回合開始或最後一次輸出滿 30 秒後，在原 running 指示顯示 `Waiting for output · m:ss`，並保留雙 Esc 停止提示。Provider 明確回報的 `runningDetail` 優先顯示。清除該欄位後，指示依實際無輸出時間恢復。

各 View 使用自己的單調時鐘時間戳，切換分頁保留已經過的時間。連線心跳、usage、排隊提示、使用者訊息與獨立背景工作事件都不刷新時間。串流與工具卡片更新沿用現有內容路徑。只有可見的 View 掛載 running 指示、計時器與 spinner。回到 View 時，指示從原時間戳計算等待時間。

## agent-ui#21 — Agent 檔案預覽關閉後的連結外框 · [Gotcha]

**Symptom**　用滑鼠開啟 Agent Markdown 的檔案預覽再按 Esc，原連結會出現鍵盤焦點外框。

**Root cause**　Chromium 的 `dialog.close()` 會將焦點還給原本的連結。Esc 讓恢復焦點的連結符合 `:focus-visible`。

**Fix**　保留瀏覽器的回焦行為。從滑鼠開啟的預覽按 Esc 時，暫時隱藏原連結的外框，直到連結失焦或收到下一次鍵盤或指標輸入。滑鼠按 Close 與鍵盤啟用連結沿用原生焦點指示。

## agent-ui#22 — 唯讀諮詢列與並排 transcript · [Decision]

Agent 工作區在底部面板中提供獨立的 Consult 列，每筆諮詢各自顯示狀態、provider、model 與動作。完成後保留列供使用者回顧。仍在啟動或執行的列須在三秒內第二次按下結束，已完成、失敗及閒置的列可以直接移除。

View 在原工作區右側開啟唯讀 transcript。關閉 transcript 只收起畫面，移除列會關閉同一筆 transcript 並釋放其記憶體歷史。失敗的列提供錯誤摘要和移除動作。

Renderer 的諮詢 store 由 owner tab 持有，隨 Agent View 卸載解除訂閱並清除。開啟 transcript 時載入保存的歷史，並以事件 offset 接合即時串流。完成後等待 owner 接收的諮詢列顯示 **Waiting for current turn**，休眠時仍顯示。**Ready for review** 表示需要人工檢視。Owner 確認 queue 接收後才沿用正常歷史儲存，在 timeline 顯示可折疊 Markdown。

Consult 卡片唯一的按鈕是卡片收合標題。卡片內的 fenced code 直接顯示內容，保留一般 Markdown 的程式碼樣式。


## agent-ui#23 — 串流批次與歷史卡片的渲染邊界 · [Decision]

文字與 thinking delta 在每個 Agent tab 內累積 50 ms 後一次發布。工具卡片、狀態、決策、送出與其他非 delta 更新先同步發布待處理的 delta，並取消原 timer。Finalize 帶有同一訊息的完整內容時取代該訊息尚未發布的 delta。Tab 關閉或 View 卸載時也同步發布待處理的 delta。

MessageList 另外訂閱三個全域設定欄位：Agent 顯示模式、命令預覽行數、訊息間距。Timeline 重建時會重新分組 nested array，未變更的訊息物件及 nested 成員讓 React 略過舊卡片。已展開的 Diff 卡片依 diff 物件重用行對齊結果。

## agent-ui#24 — Renderer Markdown 的 HTML 與連結邊界 · [Decision]

Agent 訊息、Notes 與 Skills 預覽共用 Markdown renderer。原始 HTML 顯示為文字，Markdown 圖片預設呈現替代文字，避免預覽自動載入站外資源。HTTP、HTTPS、file、mailto 和無 scheme 的連結沿用 Link Open Gate，其餘 scheme 只顯示連結文字。Notes 貼上的圖片由獨立的 `NoteImage` 元件呈現。

已收完的 Agent Reply 可顯示所屬 Project 下的 PNG／JPEG。Main 由 Agent View 綁定取得 Project，核對路徑和圖片內容後才提供位元組。Renderer 對進入可見範圍的圖片建立暫時 Blob URL，離開訊息生命週期時釋放。載入失敗時顯示替代文字。單獨圖片沿用歷史附件的預覽。連結內的圖片維持原連結操作。
