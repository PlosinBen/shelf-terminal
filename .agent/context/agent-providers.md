---
type: context
title: Agent Providers
related:
  - architecture/agent-execution
  - contracts/agent-routing
  - context/agent-core
  - context/agent-config-flow
  - context/agent-ui
---

# Agent Providers

> Claude、Codex 與 Copilot 共用 Shelf 的介面，各自封裝 SDK、登入、模型與權限行為。

## agent-providers#1 — Provider 行為對外一致，差異封裝在 Provider 內部  ·  [Decision]

**Decision**：`agent-server` 的 provider 實作共用 backend 介面（`gatherCapabilities`、`query`、`stop` 等）。各自解讀 SDK 事件、工具名稱、provider 專屬 slash 語法及行為。Renderer 可用 provider 身分呈現名稱等標示，互動與渲染以 Shelf 的 capabilities 和訊息契約為準。

**典型差異點**：
- **Model list**：Renderer 從 capabilities 取得模型選項。清單來源由 provider 決定。
- **Slash commands**：Provider 負責解讀並派送各自的命令（見 `agent-config-flow#2`）。
- **Context 管理**：Provider 負責各自的 session 與 context 管理策略。
- **Auth**：Provider 把登入需求轉為 Shelf 的 `auth_required` event。

**Reason**：Provider 可各自調整行為，renderer 依賴的 IPC 契約維持一致。

**Anti-pattern（不該這樣做）**：
- Renderer 寫死 `if (provider === 'copilot') ...` 攔截特定 slash command
- Renderer 知道某個 provider 的 model list 要動態 refetch、另一個不用
- Status bar 或 SettingsPanel 為某個 provider 開特殊 UI 分支
- 共通層按 provider type 重新解讀已轉換的訊息

**Do not change casually because**：不要為了「圖方便」在 renderer 加 provider-specific 條件分支 — 短期省 5 行 code，長期回頭重構要付 5 倍代價。新需求進來時先問「能不能塞進 provider 介面」，不行才考慮擴介面，最後才動 renderer。

## agent-providers#2 — Copilot 依賴 CLI 自己的登入狀態、token 不經手（原則保留；SDK dual-path 機制已於 cutover 刪除）  ·  [Decision]

**現況（copilot = ACP backend 後）**：原則不變 —— Shelf 不經手/不自存 copilot 憑證,依賴官方 CLI 自己的登入狀態（同 `agent-providers#1`）。但**實作機制已換**:`copilot --acp` 靠 CLI 自身的登入（device-login `agent-providers#10`、token-env `agent-providers#12`),per-appId 隔離（`agent-providers#15`）。

**已刪除（superseded）**:原本 native SDK backend 的 auth dual-path —— `CopilotClient` 啟動時「有 `gh` → `gh auth token` 當 `gitHubToken`（`useLoggedInUser:false`）繞 keychain / 沒 `gh` → `useLoggedInUser:true`」+ helper `buildCopilotAuthConfig`/`readGhToken` —— **隨 native SDK backend 一起刪除**。它是為未簽章 macOS build 繞 Keychain 提示的過渡設計,ACP 不經 SDK spawn CLI server、無此 keychain 問題,不再需要。

**Do not change casually because**：別以為 copilot 還有 `gh auth token`/`useLoggedInUser` 這條 —— 那是已刪的 SDK 路徑。現行 auth 看 `agent-providers#10`/#12/#15。

## agent-providers#3 — Agent provider custom model registry — Claude merge SDK + user，Copilot 簽名對稱但忽略  ·  [Decision]

**Decision**：`gatherCapabilities(cwd, sessionId, customModels?)` 簽名統一加 `customModels?: ProviderModel[]`。Claude 用 pure `mergeClaudeModels()` 把 SDK 動態 list 跟 user 自訂 entry 合併（同 id 以 user 覆寫）；Copilot 簽名收下但函式內忽略 + 註解。

`AppSettings.providerModels` key 從 `PmProviderType` 廣化成 `PmProviderType | 'claude'`。Settings UI 用 `AGENT_PROVIDER_REGISTRY`（目前只有 Claude）多渲染一個 section，行為跟 PM provider section 一致。Main 在 `startSession` 時 `loadSettings()`，把 `providerModels[provider]` 透過 `getCapabilities` → IPC → agent-server 傳到 backend，session 內 closure cache（user 改 settings 要重開 agent tab 才生效，不做 hot reload）。

**Reason**：
- Claude SDK `supportedModels()` 只回 4 個 alias，抓不到舊版 full ID（如 `claude-opus-4-6`）。User 要舊版又不想我們寫死預設 list（會跟 SDK drift）
- Copilot SDK server-side 驗證 model 名稱，custom 會被拒；介面對稱但忽略比 throw 更乾淨，未來 API 改了拿掉 `_` 前綴即可

**Do not change casually because**：
- 不要在 Settings UI 列 SDK 預設 model — 會 drift；Models tab 只列 user 自訂 entry
- 不要把 Copilot 塞進 `AGENT_PROVIDER_REGISTRY` — SDK 會拒，UI 給 user 設了沒效果只會誤導
- 不要在 renderer 直接讀 settings — 走 main 的 `loadSettings`，避免 renderer 感知 main 的 storage layout

## agent-providers#4 — Permission semantics 全部收進 provider，dispatcher 只做 IPC routing  ·  [Decision]

**Decision**：所有跟 permission 相關的行為細節（bypass 短路、acceptEdits 自動允許、plan mode 阻擋、session allowlist「always allow this tool」）都實作在 `agent-server/providers/<name>.ts` 裡。`agent-server/index.ts` (dispatcher) 不存任何 permission 狀態、不做任何 mode 判斷，只負責 IPC routing 和 backend lifecycle。

**Reason**：
- 延續 `agent-providers#1` 的封裝邊界。各 provider 的權限能力不同（Claude `updatedPermissions` addRules destination=session / Copilot `kind`-based + native `autopilot`），由 provider 保留各自的原生機制。
- session allowlist 在 Claude 是「白送」（回 `updatedPermissions` 後 SDK 自己接管，連 `canUseTool` 都不會再 invoke）；dispatcher 一律「自己存 Set」就丟掉這個白賺

**Companion details**：
- `bypassPermissions`：Claude 在 `canUseTool` 開頭 short-circuit auto-allow，SDK 的 `permissionMode` 一律送 `'default'`（避開 `allowDangerouslySkipPermissions` 旗標）；Copilot 走 native `autopilot` SessionMode
- `plan` / `acceptEdits`：Claude 透傳 SDK（兩者 SDK 內建語意非平凡，不要重造）；Copilot adapter 自己決定怎麼對應（`acceptEdits` 目前無對應就從 capability list 拿掉，"honest capability surface"）
- session allowlist (未來)：Claude 用 SDK `updatedPermissions: [{type:'addRules', destination:'session', ...}]`；Copilot 看 SDK 支援度，沒對應就 provider 內 closure `Set<string>` fallback
- Permission popup 第三按鈕「Allow for session」由 renderer 加，但「session allow 之後怎麼記住」是 provider 的責任
- **Capability descriptor（label / severity）走中央定義**：`PERMISSION_MODES` / `EFFORT_LEVELS` 放 `agent-server/providers/types.ts`，provider 用 `pickPermissionModes(['default', 'plan', ...])` 宣告支援哪些 ID。Provider 自證「我支援什麼」，不重複定義 displayName 或 severity（那是 app 層級的 UX 一致性）

**Do not change casually because**：
- 不要在 dispatcher 加 `Map<provider, Set<toolName>>` 之類的 cross-provider permission 狀態 — 看似 DRY，實際上強迫所有 provider 走最低公分母
- 不要為了「對稱」逼 Claude 不用 `updatedPermissions` 改自己存 Set — SDK 白送的不要不拿

## agent-providers#5 — Copilot 工具卡片可能永遠 running（`tool.execution_complete` 不回）—— turn 結束要收尾孤兒卡  ·  [Gotcha]

**Symptom**：Copilot 跑大範圍 `rg`/grep（本機），工具卡片無限「running」，**從不結束、也不報錯**。看起來像 bash/工具沒回應。

**Root cause**：每個 tool 的卡片在 `tool.execution_start` 建立、進 `inflightToolUses`，要等對應 `tool.execution_complete` 才填好結果並移除。但 Copilot CLI 內部某些工具（觀察到大範圍 rg）會**卡死、永遠不發 `tool.execution_complete`** —— 上游問題，我們改不了它本身。turn 層 `sendAndWait` 要到 30 分鐘 timeout 才丟錯（且 SDK 文件明載 timeout「does not abort in-flight agent work」），使用者不會等那麼久 → 卡片無聲空轉。SDK 也**不串流**工具中間輸出（`tool.execution_partial_result` 實測 `partials:0`），所以期間零回饋。

**Fix**：turn 結束（success / error / timeout / **使用者按 Stop→abort**）一律走 `query()` 的 `finally` → `finalizeOrphanedToolCards()`：把 `inflightToolUses` 殘留的卡片各發一張帶 `errorMessage` 的終止卡（同 msgId 讓 renderer upsert），大聲 `console.warn` 留痕，再清空 map。決策抽成純函式 `buildOrphanFinalizeMessages`（helpers.ts）可單測。實際效果：使用者按 Stop 即把空轉卡片變「Tool did not complete…」紅字，不用乾等 30 分鐘。**這只治「靜默空轉」，不治根因（CLI 工具卡死）。別把 timeout 從 30 分鐘調短來「解決」—— 會誤殺正常的長 turn；問題在孤兒卡沒收尾，不在 timeout 值。**

## agent-providers#6 — 列表類 provider 輸出 = 各 provider 自組渲染原語（md），不建共通 result type  ·  [Decision]

**Decision**：像 `/mcp` `/skills` 這種「列出 session 載入了什麼」的輸出,**每個 provider 用自己的 runtime shape 直接組 markdown**(渲染原語)再 `reply` 出去。**不**先把各家資料 normalize 成一個跨 provider 的共通結果型別。Claude 使用 SDK shape；Codex 使用 app-server list routes；Copilot ACP 由 CLI 原生派發。共通層只保留無語意的排版工具。

**Reason**：各家提供的資料不同。例如 Claude 的 MCP 狀態可包含每個 server 的工具和 annotations，而 Copilot 的狀態資料未必有這些欄位。由 provider 依其資料組出渲染內容，可避免共通層逐家解讀欄位。

**結果**：Claude與Codex各自產生 provider-owned輸出，Copilot CLI原生輸出；renderer只接收渲染原語，不知道來源 transport。

**Do not change casually because**:不要「為了一致」再把這類輸出抽回共通 normalized struct —— 那會重新把各家差異上收到共通層,造成權責倒置、卡住新 provider。要共用就只共用 `md-table` 這種無語意工具。判準:**跨 provider 共用「無語意工具」可以,共用「帶語意的結果型別」不行**。

**Related**:`agent-providers#1`、`skills#3`、[渲染原語契約](../contracts/agent-wire-protocol.md)、`agent-server/providers/{md-table,claude/helpers,copilot/helpers,fake/index}.ts`。

## agent-providers#7 — Claude SDK `rate_limit_event` 在 `status:'allowed'` 不帶 `utilization` —— status bar quota 平常只能顯示 bucket+reset  ·  [Gotcha]

**Symptom**:Claude 的 status bar quota 段平常長 `5h: — ↻3h`(bucket 名稱 + reset 倒數，但百分比是 `—`),只有配額快爆或已擋時才會冒出真正的 `%`。看起來像我們算漏了 utilization。

**Root cause**:SDK 的 `SDKRateLimitInfo.utilization` **只在 `status === 'allowed_warning' | 'rejected'` 才有值**;正常的 `'allowed'` 態被 SDK 靜默丟掉 —— 即使底層 `anthropic-ratelimit-unified-*-utilization` HTTP header 一直帶著這個數字。這是上游限制,不是我們的 bug。(另 `resetsAt` 是 Unix 秒、`formatResetCountdown` 吃毫秒,故 `*1000`。)

**Fix / workaround**：`rateLimitInfoToSegment` 保留 bucket 和有效的重設倒數，有效 `utilization` 換算為剩餘比例，缺值顯示 `—`。`allowed_warning` 至少顯示 warning，`rejected` 顯示 critical，即使缺少 `utilization`。`rate_limit_event` 把各 bucket 累積後隨 status 發送。

**上游狀態與回檢條件**：[anthropics/claude-code #50518](https://github.com/anthropics/claude-code/issues/50518) 請求對 headless SDK consumer 暴露 per-bucket utilization，但已因 stale 以 not planned 關閉，不能解讀成修復，也不列為等待原票落地的 active watch。後續 SDK 升級若有正式契約或實測證據顯示正常態會提供 utilization，再驗證 quota 顯示並評估 fallback 是否仍必要；不要僅因 issue 關閉移除缺值處理。若發現新的精確 tracker，再加入 [Upstream Watch](../UPSTREAM_WATCH.md)。保留本節 citation anchor。

**Related**:`agent-providers#1`、`agent-core#10`(Copilot 把 quota 掛在 mid-turn streaming status 上)、`agent-server/providers/claude/{helpers,index}.ts`。

## agent-providers#8 — streaming-input session 下 `/compact` 完成訊號是 `compact_boundary`,不是 `compact_result`  ·  [Gotcha]

SDK 0.3.159 **並存**兩種 compact 完成訊號:`status` 形狀(`subtype:'status'` + `compact_result` + `compact_error`,`sdk.d.ts:3585`)與 `SDKCompactBoundaryMessage`(`subtype:'compact_boundary'` + `compact_metadata`,`sdk.d.ts:2646`)。但**現行 streaming-input persistent-session 模式只發 `compact_boundary`、不發 `status`+`compact_result`**。所以偵測 `/compact` 完成一律判 `subtype === 'compact_boundary'`(純函式 `isCompactBoundary(msg)`)。**別改回 `compact_result`** —— 它雖仍在 SDK 型別裡,但這個 session 模式不會發它,選了就每次卡「Compaction did not complete」(靠 `closeForegroundTurn` fallback)。失敗沒有獨立訊號:boundary 不來就是失敗,無 `compact_error` 明細。若日後 session 模式或 boundary 形狀再變,先看 `sdk.d.ts` 的 `SDKCompactBoundaryMessage` 真實定義再改。

**Related**:`agent-config-flow#2`(`/compact` 走真 SDK turn + `stoppable=false`)、`background-tasks#1`(`pendingCompactMsgId` per-turn 狀態)、`agent-server/providers/claude/index.ts` 的 `isCompactBoundary`/`routeForeground`。

## agent-providers#9 — Copilot ACP 直接使用鎖版的 standalone CLI；SDK 僅負責 account quota  ·  [Decision]

**現況**：Copilot conversation 直接 spawn standalone CLI binary + `--acp`（ACP over stdio）。`@github/copilot` 是 exact direct dependency，平台套件提供真正的 binary；`@microsoft/copilot-sdk` 僅用於獨立的 `account.getQuota`，不參與 conversation transport（見 `agent-providers#26`）。SDK 的 `copilotCliVersion` 必須與 CLI pin 相符，測試同時檢查已安裝版本與精確 dependency 宣告；CLI 的 SDK RPC protocol 與 ACP protocol 是不同邊界。

`resolveCopilotBinary()`（`copilot/helpers.ts`）三環境都指向平台套件 `@github/copilot-<platform>-<arch>` 的 standalone binary：dev 來自 node_modules；packaged 來自 extraResources `copilot-cli/@github/copilot-<plat>-<arch>/`；remote deploy 傳送對應平台 binary。`COPILOT_CLI_VERSION` 必須與宣告的 exact dependency、實裝 CLI 版本一致，drift-guard 同時檢查宣告與實裝版本。Shelf 啟動 Copilot CLI 時透過共用的 copilotEnv 強制設定 `COPILOT_AUTO_UPDATE=false`，讓 CLI 版本隨 Shelf 發版更新。

**Reason**：CLI 是 Shelf 直接啟動與部署的 runtime，不能只靠 SDK 的版本範圍間接決定。升級時先評估當時最新穩定版，再鎖定通過相容性驗證的確切版本；檢查所有支援平台的套件、ACP lifecycle/native controls、launch flags，以及保留的 SDK quota 路徑。預發版與 floating latest 不進 dependency pin。

**Runtime / packaging boundary**：SDK quota 使用 bundled JS + standalone CLI stdio，不需 SDK optional in-process companions 或 koffi native；packaging 明確排除這些 native assets，standalone CLI 仍從 `@github/copilot-*` 放入 extraResources。若改用 in-process transport，必須重新建立 native 配送與 ABI 驗證。Linux CLI 官方 manifest 宣告使用系統 OpenSSL，需 libssl.so.3／libcrypto.so.3；Shelf 的 arch/libc/Node gate 不檢查這兩個動態載入依賴。musl 套件存在或 `--version` 成功不等於 headless/ACP 可啟動：Alpine arm64 有既有 native bootstrap 的 Node-API symbols／cliParse 或 cliUserArgs 失敗，不能用 version-only deploy test 宣稱對話正常。

**Do not change casually because**：不要將 conversation 改回 SDK transport。升 CLI 時同步更新 runtime pin，確認遠端套件可下載並執行部署後的版本檢查；SDK 不必跟著無條件升級，但它對新 binary 的 quota 相容性仍須驗證。

**Alpine 處置**：Copilot arm64-musl 的啟動失敗是既有問題，接受暫緩處理，不作主要功能升版的前置條件。這不表示已驗證可用，也不取消其他 provider 的 Alpine 路徑；回檢條件見 [IMP-4](../improvements.md#imp-4--copilot-在-alpine-arm64-的-standalone-cli-無法啟動對話)。

**Related**：`deployment#4`、`agent-providers#13`、`agent-providers#26`、`src/main/agent/agent-runtime-versions.ts`、`agent-server/providers/copilot/helpers.ts`。

## agent-providers#10 — Copilot 互動式登入靠 CLI `copilot login` device flow，不靠 SDK、不自刻 client_id  ·  [Decision]

**背景**：Copilot auth 會過期，需要 app 內一鍵重新登入。Shelf 的 SDK quota client 使用 headless stdio-RPC 與既有登入，不負責互動式登入；帳號 device flow 由 standalone CLI 的 login 命令處理。

**Decision**：由 agent-server spawn CLI 的 `copilot login`（OAuth device flow）驅動登入。實測（Docker headless）確認：無瀏覽器/無 TTY 下它**印出 `To authenticate, visit <url> and enter code <XXXX-XXXX>` 後持續輪詢**，格式穩定；local（有瀏覽器）時 CLI 還會自動開瀏覽器。所以：
- **CLI 擁有 OAuth client_id**，我們不碰未公開的 client_id（自刻 device flow 會被迫拿它 → 破裂風險）。
- agent-server `parseLoginPrompt` 抽 stdout 的 `{verificationUri,userCode}`（純函式，`copilot/login.ts`），走 wire `auth_login_prompt` 回 main；main 以來源 project/tab 將預填 `?user_code=` URL 送進 app-level external-URL intent gate。這對 **remote 是必要的**：CLI 跑遠端、輪詢與 credential 寫在遠端（正確，SDK 也在那讀），但 Copy/Open 的決策與 default-app side effect 留在本機。
- **成功 = login 進程 exit 0**（不靠 parse 判成敗，只靠 parse 取 URL/code）；取消 = kill；失敗 = 非 0（`auth_login_done{ok,cancelled,error}`）。
- **spawn env 必須剝除 `COPILOT_GITHUB_TOKEN`/`GH_TOKEN`/`GITHUB_TOKEN`**（`scrubLoginEnv`）—— 否則 CLI 依 `copilot help environment` 的優先序直接吃 token 短路、不走瀏覽器。
- login child 是 agent-server **直接子進程**（非 `setsid` detached）→ 不進 reaper（那是給逃離 process tree 的 detached shell），改在 `dispose()` kill。

**AuthPane**：oauth kind 顯示「Log in」按鈕，透過 `agent.startLogin` 啟動 provider 的登入流程。輪詢中顯示可點的預填 URL、`userCode`、Waiting 和 Cancel。自動產生的 intent 與使用者點 fallback link 都進同一 gate，預設 Copy，可選 Open 或 Cancel。`auth_login_done{ok}` 由 `finishLogin` 清除登入提示，取消完成後恢復 Log in，失敗則顯示原因。開始與取消的 IPC 回覆處理見 [agent-ui#7](agent-ui.md)。

**Do not change casually because**：① 別改成自刻 GitHub device flow（B 案）—— 要拿未公開的 Copilot client_id，破裂/維護風險高，除非官方提供穩定 SDK 登入 API。② 別在 agent-server 或 main 收到 prompt 時直接開瀏覽器；remote 沒有可用瀏覽器，且使用者必須先決定 Copy/Open/Cancel。③ 別忘了 env 剝 token，否則互動登入會被既有 token 短路。

**Related**：`contracts/agent-wire-protocol`（`auth_login_prompt`/`auth_login_done`）、`contracts/external-url-intent`、`agent-providers#2`（gh token 路徑，與互動登入正交並存）、`agent-server/providers/copilot/login.ts`、`src/main/agent/login-url-intent.ts`、`src/renderer/components/agent/AuthPane.tsx`。

## agent-providers#11 — 登入成功後在跑的 `copilot --acp` 是否讀得到新憑證，是 field-test open item  ·  [Gotcha]

**現況（copilot = ACP backend 後）**：原本「native SDK 的常駐 `CopilotClient` runtime 在登入前 spawn 即無 auth、登入後不重讀憑證,要丟棄 `state.client` 重 spawn」這條 —— **隨 SDK backend 一起刪除、不再適用**（ACP 沒有常駐 SDK client）。

**但相同性質的疑慮可能仍在（未驗證,field-test 觀察）**：`copilot --acp` 進程在 caps 時就 spawn（可能早於登入）;in-app device-login 把憑證寫進 `COPILOT_HOME` 後,**正在跑的那顆 --acp 進程是否會重讀 config-home 的新 auth,還是要重生連線?** 目前連線只在 **appId 變更**時重生(`agent-providers#15`),**登入不觸發重生**。若 CLI 不 mid-process 重讀 → 登入後首個 turn 可能仍認證失敗,需要一個「登入成功 → 重生連線」的動作。**確認前別假設沿用即可用。**

**Related**：`agent-providers#10`（device-flow 登入主流程,ACP 沿用）、`agent-providers#15`（appId 變更才重生連線）、`agent-server/providers/copilot/index.ts`（`startLogin`）。

## agent-providers#12 — Copilot CLI 自行處理執行環境中的 token 認證  ·  [Decision]

**Decision**：copilotAcpEnv 保留執行環境，CLI 自己處理既有 token env；Shelf 不解析或
保存 token。互動登入使用 scrubLoginEnv 排除 token，維持原生 device-flow 語意。
Shelf 不提供 Project Secret Variables；Project.envPlain 是明碼設定，不是機密保存入口。

**Reason**：provider 認證歸原生 CLI，不能把一般 env 設定宣稱為安全的 token 保管服務。

**Do not change casually because**：不要為了補憑證管理而把 token 寫入明碼 Project config，
也不要把 CLI 執行環境與互動登入環境混為一談。

**Related**：agent-providers#10、agent-providers#15、project-env#8。

## agent-providers#13 — ACP toolkit 服務官方 ACP provider；目前 production consumer 是 Copilot  ·  [Decision]

**Decision**：Shelf 的 ACP client/translation toolkit 保持 provider-agnostic，供官方直接提供 ACP mode 的 provider 使用；目前 production consumer 是 `copilot --acp`。Codex 改走官方 app-server JSON-RPC，Claude 保持官方 Agent SDK。

**Reason**：協定共用只在 provider 真正採 ACP 時成立。Copilot 仍需要 connection/client/translation/permission/capabilities 與 Shelf MCP bridge；Codex app-server 提供更完整的 thread/control/context/account surface，不應為了重用 toolkit 而退回第三方 ACP adapter。

**Do not change casually because**：不要移除 Copilot 仍使用的 shared ACP toolkit；也不要為表面一致把 Codex 或 Claude 強制包回 ACP。選擇 transport 要以 provider 官方、完整的 runtime surface 為準。

**Related**：`agent-providers#14`、`agent-providers#33`、`skills`、`mcp`、`agent-server/providers/acp/*`。

## agent-providers#14 — 整合新 provider/能力：先查 prior art（agent 官方 docs → Zed → SDK types），別從「標準說 X」推  ·  [Decision]

**Decision**：接一個新 provider 或新能力時,查證順序固定:(1) 該 agent 自己的官方 docs;(2) **已整合它的 reference client（尤其 Zed —— ACP 的 reference 實作）**;(3) SDK types/examples。**這三步之後才自己 probe/猜**。

**Reason**：這次 spike 每個走錯的彎（猜 MCP-over-ACP `mcp/*` tunnel、猜 skill `additionalDirectories`、messageId/URL-mode 假設、stdio MCP command 是不是絕對路徑）**全部來自「上層標準說 X,所以 agent 一定做 X」**,而不是「這個 agent / Zed 實際上怎麼做」。**agent 本身 + 它的 reference 整合才是 source of truth,不是上層協定標準。** ACP schema 說 `McpServerStdio.command` 是「absolute path」不代表 copilot 會照做/會 PATH 解析 —— 唯一可信的是實測 copilot 或看 Zed 怎麼送。

**Do not change casually because**：別把「協定/SDK 文件這樣寫」當成 agent 一定這樣實作 —— 兩者常有落差,以 agent 實測/reference client 為準。

**Related**：`agent-providers#13`、`mcp`（#1040 stdio 就是靠查上游 issue 定位,不是靠 probe）。

## agent-providers#15 — Provider auth = device-scoped：per-appId config-home ENV 隔離 device-login；token-env 正交  ·  [Decision]

**Decision**：provider 的 device-login 憑證按 **appId 隔離**,方法是把 CLI 的 config-home ENV 指到 per-app 目錄:copilot `COPILOT_HOME`、codex `CODEX_HOME`、（未來）claude `CLAUDE_CONFIG_DIR` → `~/.shelf/apps/<appId>/{copilot,codex,claude}`。Env 必須同時設在 login 與 runtime spawn（Copilot `--acp`、Codex `app-server`）。因為 config-home 是行程 env、spawn 當下固定,appId 變更要重生連線。

**Reason**：provider auth 本質是 **device-scoped**（GitHub device-flow / codex device-code 授權的是一台裝置）。remote 上**一組 appId 就是一台 device**（一個 install/client）→ 按 appId 隔離 = 讓 auth 邊界對齊 device 邊界,語意正確,非防禦性 hack。**多租戶正確**:一台 remote 服務多個 client（不同 appId/帳號）,共用 `~/.<cli>` 會撞 auth。「一次性重登」不是 regression,是**正確的一次 device 授權**（Shelf 是它自己的 device;使用者 terminal 的 `~/.<cli>` 是另一個 device-context,不該默默沿用）。守 `agent-providers#12` 原意「不承攬憑證」= 不 parse/copy auth 內容;**ENV 改 config dir 是給路徑,不算承攬**（複製憑證檔才算,已否決）。

**token 路徑正交**：帳號級 TOKEN env（copilot `COPILOT_GITHUB_TOKEN`/`GH_TOKEN`、`ANTHROPIC_API_KEY`）不受 home 隔離 —— 它注入帳號憑證、短路 device-login,跨 device 生效（`copilot/login.ts` 的 `scrubLoginEnv` 就在互動登入時剝掉它們免短路）。home-env 隔離的是 **device-login store**;token-env 是獨立的帳號 override。兩者並存不衝突。

**claude 例外（已知、非平凡的未來 migration）**：claude auth 是 `sdk-managed`，仍靠 **ambient `~/.claude`**。AuthPane 的 Log in 只在來源 project 開可見 terminal 執行公開的 `claude auth login`；它不把 Claude credential 搬進 per-app home。套 device 模型到 Claude 仍會 (a) 打破 ambient 沿用 (b) 要重做 credential ownership (c) 撞 `CLAUDE_CONFIG_DIR` 弱連結（未文件化）。只有 OAuth 路徑受影響（`ANTHROPIC_API_KEY` = 正交 token 路徑），所以 Claude 現況刻意留 ambient（odd-one-out）。

**Do not change casually because**：別只在 run 設 config-home 而漏了 login（憑證會寫錯目錄）;別以為 appId 在 caps 前就有（要 thread 進 `get_capabilities`,否則 caps-time spawn 拿不到 home）;別把 device-home 隔離跟 token-env 混為一談。

**Related**：`agent-providers#12`、`agent-providers#10`、`contracts`、`agent-server/providers/copilot/helpers.ts`、`agent-server/providers/codex-shared/runtime.ts`。

## agent-providers#16 — Provider backend = 純 SDK/CLI adapter；provider 目錄互相孤立  ·  [Decision]

**Decision（兩條互補的界線）**：
- **provider = 純 SDK/CLI adapter**：backend 只負責跟自己的 SDK/CLI 對話（`session/new`、`prompt`、`set_mode`、device-login）。**任何非-SDK/CLI 的事 —— fs、路徑/投影、跨切面協調 —— 都是外部,要委派**:emit 給 agent-server,或交給 agent-server 擁有的 shared func。**provider 自己絕不碰 fs。** 現存 conformant 例:`loadProjectedMcpServers`、`getShelfMcp`、skill 投影（provider 只宣告 `skillTarget`,agent-server 執行 `projectAppSkills` —— 見 `skills`）。
- **provider 目錄互相孤立**：一個 provider 目錄**不 import 另一個 provider 的內部檔**。真正跨 provider 共用的邏輯**抽成 shared 模組**（`acp/` toolkit、`providers/shared.ts`、`mcp-config`…）,不伸手進別人目錄。新 provider 一律做成自足;要共用先抽出來。

**Reason**：這是 CLAUDE.md「renderer 三機制職責」精神下移一層到 provider。fs/投影收到中央 = 冪等/原子/去重只做一次、無跨進程 race（見 `skills` 的 `projectAppSkills`）;provider 只碰 SDK/CLI = 職責單一、好測、換 provider 不牽動 fs 邏輯。目錄孤立 = 刪/換一個 provider 是整包操作,不用回頭查它伸手進了誰。（反例已修:copilot-acp 曾 import `copilot/login`,cutover 時把 login 移進 copilot 目錄它該屬的地方。）

**Do not change casually because**：別在 provider backend 直接寫 fs（symlink/mkdir/rm）—— 交給 shared func;別讓 provider A import provider B 的檔（要共用就抽 shared 模組,否則刪 B 會炸 A）。

**Related**：`agent-providers#1`、`skills`（skill 投影權責:provider 宣告 / agent-server 執行）、`agent-server/providers/{shared.ts,acp/*}`。

## agent-providers#17 — Permission mode 整合政策：native mode 映射到 Shelf 詞彙,可映射全暴露,不可映射 hide+log  ·  [Decision]

**Superseded by `agent-providers#45`.**

## agent-providers#18 — Provider 清單單一來源:`AGENT_PROVIDERS` registry,型別 derive,消費端一律 iterate  ·  [Decision]

**Superseded by `agent-providers#36`.**

## agent-providers#19 — ACP tool-call update 是 partial:title 要在 provider 層 carry-forward,別讓 title-less update 覆蓋成 `Tool`  ·  [Gotcha]

**Symptom**：Copilot（及任何 ACP provider）的工具卡片全部顯示成無意義的 `Tool`,原本的工具標題（如 `Grep`/`Edit file.ts`）不見了。

**Root cause**：ACP 的 `tool_call`（初次）`title` **必填**,但 `tool_call_update`（帶 status/結果的後續）是 **partial update** —— `title` optional,未給即「不變」。而 Shelf wire 的 `message` 是 **full upsert-by-msgId**(renderer `agentTabStore.upsertById` 依 `msgId=toolCallId` **整個覆蓋** card)。所以帶結果卻沒 title 的 update 一旦 translate 落到 `label:'Tool'` fallback,就把初次的好標題蓋掉。

**Fix / note**：在 agent-server 的 ACP 層還原 partial 語意，renderer 維持 full-replace。Session router 持有 `createToolMetaCarry()`，按 toolCallId 保存 title、kind 與 locations，轉換前先補回省略的欄位；locations 的明確空陣列或 null 會清除舊值。Terminal update 補齊後移除該工具紀錄，session reset/forget 清除 router。不要讓 renderer store 做 partial merge，以免 ACP 語意洩漏到共通 renderer。

## agent-providers#20 — ACP 工具卡片:`kind` → 短 label(粉紅工具名)、`title` → subtitle(灰色描述),對齊 claude 的 label/subtitle 語意  ·  [Decision]

ACP execute 有有效字串 rawInput.command 時輸出 Command 與獨立 details，title 留作描述；缺少命令時維持 Execute 並提供空 details，避免把描述放進程式碼區。Raw input 與其他 metadata 一樣按 toolCallId carry 至 terminal update，renderer 不辨識原生工具。Copilot provider 在進入 driver 前，僅對 completed、有效 structuredContent.shellId 與精確 `<shellId: ID completed with exit code 0>` 尾註一致的結果移除成功包裝；其他內容、非零退出、failed 或缺證據一律保留。只同步替換與 rawOutput.content 完全相同的 ACP text block，不掃描任意輸出。清理記錄 sessionId/toolCallId debug 訊息，不記錄命令或結果全文。

**Decision**：ACP tool_call 的 wire 卡片 **`label` = `kind` 對應的短工具名**（`read`→`Read`、`search`→`Search`、`execute`→`Execute`…；`other`/缺 → 泛用 `Tool`），**`subtitle` = 影響的檔案路徑（ACP `locations[0].path`,否則 diff block 的 `path`),沒有路徑才退回 `title`**。對應 `translate.ts` 的 `TOOL_KIND_LABELS`/`toolKindLabel()` + `firstDiff().path`/`locations`。

- 檔案路徑優先的原因:copilot 的 edit 工具 `title` 是泛用的 **`apply_patch`**（沒帶檔案),但 ACP 標準欄位 `locations`/diff `path` 有絕對路徑 → 拿它當 subtitle 才對齊 claude（`Edit` → subtitle=`<file path>`）。無檔案的工具（execute/search）沒有 locations → subtitle 退回 `title`（命令/pattern）。

**Reason**：這對齊 claude provider 的槽位語意——`label`（渲染成**粉紅**的主標）= **短工具名**（`Read`/`Edit`/`Bash`）、`subtitle`（灰色副標）= **目標/描述**（`stripCwd(file_path)` / input args）。copilot 的 `title` 是「動作＋目標」揉成的**長句**;若把整句塞進 `label`,一整欄粉紅長字**難以聚焦閱讀**。改用短 `kind` 當 label、長 `title` 退到 subtitle,一欄短標籤好掃視,細節在灰字。

**Do not change casually because**：(a) 別把 `title` 放回 `label`——會回到「一片粉紅長句」的難讀狀態。(b) copilot 的 `kind` **不可靠**（它把 search 標成 `other`），所以 `other`/缺一律落 `Tool`,不要假設 kind 一定精準。(c) `kind` 純驅動 label 文字,**不決定** fold_diff/fold_code（那由 `firstDiff(content)` 判）。

### Gotchas
- ACP `tool_call_update` 是 partial，但 wire `message` 是 full upsert；session router 按 toolCallId carry title、kind 與 locations，避免完成更新遺失標題／路徑（見 `#19`）。有結構化檔案依據的 Read／Edit／Delete／Move 加上 file 名稱；路徑依該 session 的 cwd 縮短，完整規則見 `agent-ui#15`。

**Related**：`agent-server/providers/acp/{translate,client}.ts`、`agent-server/providers/claude/index.ts`（`subtitle` 慣例）、`src/renderer/components/AgentMessage.tsx`（`FoldHeader` label+subtitle）、`contracts/agent-wire-protocol`。

## agent-providers#21 — messageId-less ACP 文字用「工具邊界」切段(mirror Zed),否則一個 turn 的文字折疊成一張早期卡  ·  [Decision]

**Background/Symptom**：copilot `--acp` **省略 `agent_message_chunk.messageId`**（ACP 唯一的訊息邊界訊號;spec 對「省略時」無 fallback,見官方 message-id RFD）。Shelf 必須自行產生 fallback id；同一 turn 若只用一個 id，開場與工具後的收尾會折疊到最早卡片；若 namespace 使用 process-local turn sequence，agent-server restart 後 resume 同一 session 又會重用歷史 id，讓新回覆覆寫舊卡並留在舊 timestamp，看起來像當前對話漏訊息。

**Decision**：在 `client.ts drivePromptTurn` 為每個 prompt 建立跨 process 唯一的 opaque namespace，並用 **tool 邊界切段**——文字之後出現 `tool_call`(wire `message`)就 `seg++`,下一段文字換新 id `sessionId#promptUuid:text:<seg>`(text/thinking 共用 seg)。**Mirror Zed 參考 client** 的 `push_assistant_content_block`:上一筆是 assistant message 才 append、是 ToolCall 就開新 entry。每段文字各自成卡、落在自己的時序位置；agent 有提供真 `messageId` 時原樣使用。

**Do not change casually because**：ACP 沒有「訊息完成」旗標(`ContentChunk` 只有 content/messageId/_meta;`stopReason` 是 turn 級),tool 邊界是唯一可靠的推斷。fallback namespace 不可退回 process-local counter，也不可從 content 推導；renderer 的 `msgId` 是 session history 的 upsert key，必須對所有已持久化歷史保持唯一。agent 若**有**送 messageId(codex)則 `namespaced` 直接用真 id、不套切段,別破壞那條路徑。

## agent-providers#22 — reconnect 排序用「發起時間」:`upsertMessage` 必須持久化 upsertById 保留後的 timestamp,不是原始 msg  ·  [Gotcha]

**Symptom**：live 順序正確,但 disconnect→reconnect 後,一個 turn 的所有 reply **全擠到最後**(過了交錯的工具卡),時序跑掉。

**Root cause**：卡片的正確排序時間是**發起時間**(工具 = 初次 `tool_call`;文字 = 初次串流,`flushChunkBuffer` 建卡時 `Date.now()`)。`upsertById` 在**記憶體**保留這個早 timestamp(finalize/completed 替換時 `next[i]={...built, timestamp: prev[i].timestamp}`)→ live 正確。但 `upsertMessage` 的 `markDirty` 原本存的是**原始 `msg`**(buildAgentMsg 的 finalize-time `Date.now()`,晚)→ IDB 存成「結束時間」→ reload 依 `by-session-time` 重排就用了結束時間。

**Fix / note**：`upsertMessage` 改成 `markDirty(tabId, tabs.get(tabId).messages.find(id))`——持久化**記憶體裡保留後(發起)的** timestamp。原則:**訊息/工具一律以發起時間排序**;任何「替換既有卡」的持久化都要存保留後的版本,別存新 msg 的時間。

## agent-providers#23 — copilot read/view 內容在 `rawOutput`(非 `content`);完成但無輸出的工具要標 settled,避免 reload 誤判 orphan  ·  [Gotcha]

**Symptom**：(a) Read/Viewing 工具卡片內容空白;(b) reconnect 後這些卡片被標紅 `Session ended before completion`。

**Root cause**：copilot 的 read/view 把檔案內容放 **`rawOutput`**(`{content: "..."}`),**不是** ACP 標準 `content` 陣列;translate 原本只讀 `content` → 內容被丟掉、卡片無 body。而 renderer reload 的 `reviveOrphanPending`(`storage/agent-history.ts`)把「無 body 且無 errorMessage」的 fold 卡片當成**崩潰在半途的 in-flight 工具** → 補 `Session ended before completion`。

**Fix / note**：`translate.ts` `rawOutputToText()` —— `content` 為空時 fallback 抓 `rawOutput`(handle `{content}` copilot / `{formatted_output}` codex / 純字串)。另:`status==='completed'` 但仍無文字的工具,**送空 body `{content:''}`** 標記 settled(reload 就不誤判);renderer `AgentMessage` fold_code 對**空 content 不渲染空灰條**。in-flight(pending/in_progress)仍保持無 body → 真崩潰照樣被 reload 標出。

## agent-providers#24 — Copilot `task_complete` 有內容時視為一般對話結尾  ·  [Decision]

**Decision**：pure ACP translator 以共用精確判斷識別 `task_complete`／`Task completion`，把帶內容的摘要直接翻成 Markdown `reply`（靠 session-scoped tool metadata carry 保留 title），一律使用一般 assistant 對話 surface；裸訊號（無內容）仍不顯示。Autopilot completion gate 使用同一判斷，避免摘要轉換與執行完成識別不一致。

**Reason**：Copilot 把最終摘要放在 internal `task_complete` tool 的 `content`／`rawOutput`，而且是否另送 `agent_message_chunk` 不穩定。依前面是否已有 assistant chunk 分類，會讓同樣是最終回答的內容有時呈現成一般對話、有時落進 `Task completed` note。結尾語意應一致；即使前面已有進度文字，最終摘要仍是正常 assistant reply。

**Do not change casually because**：這是 **Copilot title 慣例的特判，不是 ACP 標準**；Copilot 改名就會失效。實際 ACP 可只提供 `Task completion` title，沒有 toolName 或 _meta 識別欄位，不能假設原生事件的名稱會傳給 Shelf。只接受已觀測的精確別名，不以相似字詞推斷完成。terminal update 可能在 prompt settlement、甚至下一 prompt 開始後才到（`#37`），所以 output sink 必須維持 session lifetime；不要用 stop reason 當內容 barrier。`task_complete` 無內容時仍只是一個控制訊號，不應產生空 reply。

## agent-providers#25 — Copilot ACP ctx 使用經驗證的 usage 欄位  ·  [Gotcha]

**現況**：CLI 1.0.103 的真實 new-session 與 reconnect/load 後對話都有有效的 `usage_update.used`、`size`，事件在 prompt 進行中到達，早於 `end_turn`。這些樣本沒有 `cost`，也沒有觀測到 session 建立／load 期間的 usage；不能推論每個 lifecycle 節點都會通知。Copilot provider 驗證 used／size 後發布 ctx 百分比，並保留診斷（`agent-providers#53`）。

**Reason**：共用 ACP translator 遇到缺少／零 denominator 會產生合成的 `ctx: 0%`。Copilot 因此在 provider 邊界驗證並轉換，避免套用共用 fallback。Context limit 必須來自實際事件，不硬編或從 model 名稱推估。其他 provider 的共用 translator 行為不受這個 Copilot 邊界影響。

**Scope and limits**：[copilot-cli #4233](https://github.com/github/copilot-cli/issues/4233) 是 usage 能力的來源脈絡；有效 used/size 已可供 Shelf 整合，ctx 顯示目前沒有已證實的上游 blocker。觀測器僅摘要 notification 與 update 的 `_meta` 型別、key 數量及固定 allowlist 的 credit 欄位。含此診斷的真實 usage 樣本中，notification 與 update 兩層 `_meta` 都是 undefined，`cost` 也未提供；因此該樣本只有標準 used/size，沒有透過這些欄位提供 AI-credit。這不能推論所有 model／billing 情境均不支援，也不能宣稱 #4233 的完整 AI-credit parity 已修復。Account credit 刻意維持獨立的 SDK `account.getQuota` 路徑（`agent-providers#26`），不等待 ACP parity。Shelf 現有需求已足夠，但原提報者 PlosinBen 明確要求保留 #4233 的後續追蹤，核對 ACP AI-credit metadata、可用時的 cost，以及原票要求的通知時序；此追蹤不代表 Shelf 必須等待或改回 ACP credit。每個 turn 後通知是更新時機，不等於要求每個 turn 的獨立消耗量。不能把 session cost 當成 account quota；`numTurns`／`rateLimits` 沒有對應的標準 ACP 欄位。

**Related**：`agent-server/providers/copilot/usage-observation.ts`、`agent-server/providers/acp/translate.ts`、`agent-providers#26`、`agent-providers#53`。

## agent-providers#26 — copilot account credit 走 SDK `account.getQuota`（config-home auth）+ 每 host 快取 15 分鐘，View 就緒與回合結束時刷新  ·  [Decision]

**Decision**：copilot 的 **account-level AI-credit**（premium requests 用量）不走 ACP，使用 `@microsoft/copilot-sdk` 的 `account.getQuota`。封裝在 `agent-server/providers/copilot/credit.ts`:
- **Fetch**：`new CopilotClient({ mode: 'coding-agent', runtime: RuntimeConnection.forSpawnedStdio({ path: <shipped copilot bin>, env: copilotEnv(appId) }), github: { useLoggedInUser: true } })` → `start()` → `rpc.account.getQuota({})` → `stop()`。維持明確 stdio transport，不使用 SDK 的 in-process runtime；`mode` 不會啟動對話，quota client 不建立 session。`normalizeCredit` 取 `quotaSnapshots.premium_interactions`。已用量與有效上限齊全時顯示 `premium: used/total (pct%)`，只收到有效比例時顯示剩餘百分比。明確 `isUnlimitedEntitlement: true` 顯示 `∞`，已知窗口缺額度數字顯示 `—`，查詢失敗或沒有 premium snapshot 時保留現有畫面。
- **Auth = config-home,不碰 token 檔**：`useLoggedInUser:true` + `env.COPILOT_HOME = ~/.shelf/apps/<appId>/copilot`（ACP session 用的同一個 per-app config-home）→ SDK 用 CLI 既有登入態認證,不讀 copilot 私有 token 檔。守住 device-scoped-auth / provider-boundary（`#15`/`#16`）。
- **Cache-aside**：`refreshCopilotCredit` 打 dispatcher 的 per-host cache（`agent-dispatch.md` 的 `ModelCacheClient`）,**TTL 15min**。key = 單一 `account-credit`（**不帶 appId**:一個 host = 一個 config-home = 一個 user)。沒有 dispatcher cache 時退化用 process-local fallback（仍受 TTL 節流）。任何 error → fail-quiet 不顯示。
- **觸發**：已登入的 View 就緒與回合結束時，executor 使用 `refreshAccountStatus` 在背景更新。狀態走 executionId-less 路由。
- **送渲染**：credit status **不帶 `state`**（status wire `state?` 因此設為選配,避免 credit-only status 誤翻 streaming）。`execution-dispatcher` 特判「executionId-less 的 `status`」→ 走 `onSessionEvent`（session-scoped）→ IPC → store `setStatus` 合併 `credits` → `StatusBar.tsx` 渲染,不進 execution reader。

**Reason**：credit 是 account 級，ACP session usage 不提供對等的標準 account-quota 欄位（`#25`），因此獨立使用 SDK quota RPC。啟動 Copilot CLI 有成本。Dispatcher 共用快取並合併同一帳號世代的並行初次刷新。

**Do not change casually because**：(1) 拿掉「executionId-less status → onSessionEvent」特判,credit status 會因無對應 execution 被丟棄。(2) 把 `state?` 改回必填,credit-only status 會誤觸發 streaming 旁效。(3) cache key 加回 appId 會讓同 host 多 tab 各自 spawn,失去共用。(4) `account.getQuota` 是 `@experimental` → 一定 fail-quiet,別讓它 block execution 或 crash。

**Related**：`agent-server/providers/copilot/credit.ts`、`agent-server/providers/copilot/helpers.ts`（`resolveCopilotBinary`/`copilotEnv`）、`agent-server/exec.ts`、`agent-server/providers/types.ts`（`refreshAccountStatus` hook + `credits`）、`src/main/agent/execution-dispatcher.ts`、`src/renderer/components/agent/StatusBar.tsx`、`architecture/agent-dispatch.md`（per-host cache）。

## agent-providers#27 — streaming caret 維持「單一 active」不變式:flush 時 settle 非當前段,別等 turn-end idle  ·  [Gotcha]

**Symptom**：copilot 一個 turn 內出現多個閃爍光標——每則助理 reply 卡都掛著 caret,而不是只有正在輸出的那則。

**Root cause**：caret 就是 `message.streaming === true` 時渲染的 `.agent-cursor`（`AgentMessage.tsx`）。`streaming` flag 由 `appendChunk`/flush 設 true,但**原本只有 `setExecutionActive(false)`（turn-end idle）一條路清它,且一次清光**。boundary-split（`#21`）把一個 turn 的文字切成多則各自 msgId 的 chunk-only reply(無 per-segment finalize),中途沒有任何地方 settle 前一段 → 全部撐到 idle 才清 → 多 caret 併存。claude 因單一 msgId 全程同一則、不觸發。

**Fix / note**：在 `flushChunkBuffer`（`agentTabStore.ts`）維持**單一 active caret 不變式**:記住這次 flush 最後寫入的 msgId（buffer 為插入序,末筆＝最新＝ live），迴圈後把其餘仍 `streaming:true` 的 reply/fold_text 就地 `streaming:false` + `markDirty`（在段落邊界就落 IDB,對齊 `setExecutionActive(false)` 的清理與持久化語意;`appendChunk` 本身刻意不 markDirty,partial 不落盤,所以這裡是唯一寫入點)。**別改回「只在 idle 清」**——會讓 boundary-split 的每段殘留 caret。前提:ACP 邊界只往前走,不回填前一個 msgId(若某 provider 會回填,單一 active 假設要重審)。

**Related**：`src/renderer/agentTabStore.ts`（`flushChunkBuffer` / `setExecutionActive`）、`src/renderer/components/AgentMessage.tsx`（`.agent-cursor`）、`agent-providers#21`（boundary-split 是成因）。

## agent-providers#28 — Worktree startup override uses the provider registry  ·  [Decision]

**Decision**：New Worktree 的 `Startup tabs` selector 從 provider registry iterate。空值表示一個 Terminal；選擇 provider `P` 將 child list 設為 `[Agent(P), Terminal]`，其中 Agent 名稱使用 registry label。Parent config 不變，child 不繼承 tabs／Agent prefs／session。

**Reason**：不同 worktree 可明確選擇 provider，維持 id／label 的單一來源；不複製 parent layout，避免同 provider 多 View 的設定來源歧義。

**Do not change casually because**：不要在 dialog 硬編 provider 名單、把 selection 回寫 parent，或把 override 解讀成「替換某一個 inherited Agent」；multi-Agent list 沒有唯一可替換的對象。

## agent-providers#29 — Codex thought chunks may begin with formatting-only blank lines; strip only the leading blank lines  ·  [Gotcha]

**Symptom:** An expanded Codex Thinking card has a visibly empty area before its first thought.

**Root cause:** Codex ACP can prefix an `agent_thought_chunk` with blank lines. Thinking bodies intentionally preserve whitespace so normal prose and paragraph breaks remain faithful; forwarding that prefix therefore creates real rendered height, rather than merely an invisible transport detail.

**Fix / note:** At the ACP-to-wire boundary, remove only leading blank lines from thought chunks before emitting the Thinking stream. Do not trim ordinary assistant messages, tool output, trailing whitespace, or later paragraph breaks: those may carry user-visible formatting.

## agent-providers#30 — 「一個 CLI 服務多 session」是 per-provider 硬差異  ·  [Decision]

**Decision:** Copilot ACP與Codex app-server的底層 CLI protocol都能承載多個 session/thread；Shelf目前仍以 per-session execution隔離它們。Claude不行——Agent SDK的 `query()` 每個對話各自 spawn CLI，resume/fork也會產生新行程。

**Reason：** Shelf 目前「一 tab 一 CLI」對 Copilot/Codex 是 dispatch-layering 的**選擇**（每個 exec 各開自己的 client），不是 SDK 限制——這兩者可把 N 個 tab 收斂到一個 CLI（provider CLI 是記憶體最大宗）。對 Claude 是**硬限制**（一對話一行程），無法共享，只能靠 idle-teardown 之類手段回收。

**Trade-off（CLI 共享未做的原因）：** 共享 CLI = 該 provider 全 tab 共命運——一個 CLI crash 會拖垮它服務的所有 session;dispatch-layering 選 per-session 隔離部分正是為此。省記憶體要拿隔離性換,這是任何 CLI-sharing 設計要先權衡的點。

**Do not change casually because：** 任何「CLI 共享」設計只對 Copilot/Codex 成立；套到 Claude 會違反 SDK 的一行程一對話模型。

## agent-providers#31 — Claude resume/wake 成本由 spawn 主導、與 session 大小無關  ·  [Decision]

**Decision：** Claude resume-to-ready ≈ **~1.5s，且與 session JSONL 大小無關**（1KB 與 47MB 實測皆 ~1.5s）——由 `claude` binary 的 **spawn 主導**，不是 JSONL 載入；model 回應延遲 warm 與 resumed 相同（Claude 每輪都重送完整 context）。整個 Shelf 層 wake ≈ exec 開機 ~250ms + claude resume ~1.5s + MCP/skills reload（config-dependent，0…數秒）。裸 tab ~1.75s;**MCP-heavy tab 由 MCP respawn 主導、可能數秒**。

**Reason：** 這讓「idle 就 teardown、下次互動再 resume」對 Claude 成本低且不隨對話變長而退化——idle-teardown 這類手段對 Claude 划算。MCP-heavy tab 是唯一讓 wake 明顯變慢的變因，值得考慮排除或給較長 timeout。

**Do not change casually because：** 別假設「長 session resume 較慢」（47MB 實測已反證）；wake 慢的元兇是 MCP respawn，不是 history 載入。

## agent-providers#32 — Codex account quota/usage 走官方 `codex app-server` JSON-RPC，不走 TypeScript SDK  ·  [Decision]

**Decision：** Codex 的 account subscription quota / usage 要透過官方 `codex app-server` 的本機 JSON-RPC 讀取，而不是 `@openai/codex-sdk` TypeScript SDK。Shelf 已經為 Codex login spawn app-server，因此 quota/usage 應復用同一條 app-scoped `CODEX_HOME` auth boundary，呼叫：

- `account/read`：確認目前 account / auth 狀態（輸出可能含 email，UI/log 必須遮罩）
- `account/rateLimits/read`：ChatGPT/Codex rate-limit buckets
- `account/usage/read`：Codex token activity summary / daily buckets

**Reason：** 官方 TypeScript SDK 目前只在 turn lifecycle 裡提供 per-turn token `Usage`（例如 `turn.completed`），不提供 account-level subscription quota API。官方 Codex app-server manual 才列出 `account/rateLimits/read` 與 `account/usage/read`。這些 method 依賴 Codex service-backed auth（ChatGPT/device-code、external token、agent identity、PAT 等）；API-key-only / Bedrock 這類路徑拿不到 ChatGPT account quota。

**Observed shape（只讀 probe）：** 對 prod app scoped `CODEX_HOME=~/.shelf/apps/<appId>/codex` 呼叫 app-server 成功：

- `account/read`：`type: "chatgpt"`、`planType: "plus"`、`requiresOpenaiAuth: true`（email 已遮罩）
- `account/rateLimits/read` top-level keys：`rateLimits`、`rateLimitsByLimitId`、`rateLimitResetCredits`
- `rateLimitsByLimitId` 可有多個 bucket，例如：
  - `codex`：`planType: "prolite"`、`primary.usedPercent`、`primary.windowDurationMins`、`primary.resetsAt`、`credits`
  - provider/model-specific bucket（實測為 `codex_bengalfox`）：`limitName`、`planType`、`primary.*`
- `rateLimitResetCredits`：`availableCount` + `credits[]`
- `account/usage/read` top-level keys：`summary`、`dailyUsageBuckets`
- `summary`：`lifetimeTokens`、`peakDailyTokens`、`longestRunningTurnSec`、`currentStreakDays`、`longestStreakDays`
- `dailyUsageBuckets[]`：`startDate`、`tokens`

**Implementation note：** 這是 local app-server JSON-RPC，不是 OpenAI Platform public REST API；不要把它建模成一般 OpenAI API key call。輸出如果進 status/log/diagnostics，必須只保留 quota/usage 數字與 bucket metadata，遮罩 email / account id / token / auth payload。`rateLimitsByLimitId` 的 key 與 bucket 數量不可寫死；以 provider 回傳為準。

`account/rateLimits/updated` 是稀疏通知。Session 收到通知後使用既有連線讀取完整額度，與主動查詢及 `/usage` 共用窗口格式化，避免遺失未出現在通知中的 bucket。主動讀取的快照格式有獨立快取版本，已格式化的百分比在下游直接顯示。詳見 [Codex 通知契約](https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/app-server-protocol/schema/typescript/v2/AccountRateLimitsUpdatedNotification.ts)。

**Do not change casually because：** 別在 Codex SDK wrapper 裡硬找不存在的 account quota method；也別自行解析 Codex credential files。auth、refresh、credential layout 都應由官方 app-server/CLI 擁有，Shelf 只用 app-scoped `CODEX_HOME` 指定 device boundary 並打官方 JSON-RPC。

**Related：** `agent-providers#15`（per-appId `CODEX_HOME` device auth）、`agent-providers#16`（provider backend 不承攬 credential internals）、官方 Codex manual `codex-app-server.md` / `codex-sdk.md`。

## agent-providers#33 — Canonical `codex` 採 app-server-only，不保留 SDK/ACP fallback  ·  [Decision]

**Decision：** Canonical provider key 是 `codex`，直接使用 pinned `codex app-server` JSON-RPC。Production 不保留 `@openai/codex-sdk` wrapper、`@agentclientprotocol/codex-acp` adapter、hidden alias 或 runtime fallback。

**Reason：** live smoke 已驗證 app-server-only 能提供互動 provider 需要的一條 truth source：`thread/start`/`thread/resume`、`turn/start`、model catalog、skills/MCP status、slash/control、manual compact、account quota、session context usage、tool/file/command/MCP item notifications，以及 command/file/permission approval request bridge。TypeScript SDK 則是 `codex exec` wrapper；它缺少上述 control/context/status surface，若和 app-server 混用會把 session truth、compaction、context accounting、approval state 分裂成兩套 authority。

**Implementation note：** `providers/codex/` 封裝 app-server client/translator/config/auth/account status。Packaged與 remote runtime 只保留 `@openai/codex` CLI launcher、target native package與 agent-server bundle；shared ACP toolkit仍為 Copilot保留。

**Current app-server surface：** final provider behavior should stay on the app-server routes already proven/implemented: `initialize` / `model/list` for capabilities, `thread/start` / `thread/resume` / `turn/start` / `turn/interrupt` for session and turn lifecycle, `item/agentMessage/delta` and item notifications for timeline primitives, `thread/tokenUsage/updated` for session ctx, `thread/compact/start` for `/compact`, `mcpServerStatus/list` for `/mcp`, `skills/list` for `/skills`, and `account/rateLimits/read` / `account/rateLimits/updated` for quota buckets. `account/usage/read.summary.lifetimeTokens` is account-level activity, not session context pressure; do not label or position it as `ctx`.

**Open follow-ups：** MCP elicitation form 尚只 fail-loud cancel；`/ps`、`/stop`、`/clean` 等 background-task slash 仍因 app-server schema 缺穩定 route 而 explicit unsupported；create/delete file changes 若 app-server 只給 raw file content 而非 unified diff，UI 仍會 fallback markdown；reasoning item 常為空，暫保留 bounded `reasoning-notification` debug log觀察。Skill root 設計若要改，不要搬回舊 SDK 的 `$HOME/.agents/skills` 假設；先以 current app-server `skills/list` / `skills/extraRoots/set` 實測為準。

**Do not change casually because：** 不要把 TypeScript SDK 加回 production path 當 fallback；那會重建 hybrid transport 問題。若 app-server 有缺口，應在 app-server request/notification bridge 補齊或明確 unsupported，而不是讓同一 provider 在 SDK/app-server 間切換。

**Related：** `agent-providers#32`（quota/usage 走 app-server）、`agent-providers#15`（per-appId `CODEX_HOME` device auth）、`UPSTREAM_WATCH.md` Codex background-task tracker。

## agent-providers#34 — Codex app-server image input must distinguish data URLs from local paths  ·  [Gotcha]

**Symptom：** Sending a pasted screenshot/image through `codex` can fail with Codex trying to
read a path that starts with `data:image/png;base64,...`, eventually surfacing a local-image read
error such as "File name too long".

**Root cause：** Shelf's AgentView used to carry pasted images to providers as `images?: string[]`
data URLs. That made renderer-local preview format double as the provider transport contract.
Codex app-server does not accept `data:image/...` in its image URL path the way ACP providers accept
inline base64; when it sees that value it can attempt a local-image read with the whole data URI as
the path.

**Fix / note：** AgentView image input uses the same upload flow as Terminal files: bytes are
uploaded to the target cwd's `.tmp/shelf/`, then sent as shared `AgentImageAttachment` objects whose
`path` is readable by the agent-server/provider host. Renderer history/user bubbles may still keep
base64 data URLs for local preview, but `agent:send` / main→agent-server provider payloads use
`attachments`. Providers convert from the uploaded path to their native schema: Codex app-server
uses `{ type:'localImage', path }`; ACP/Claude providers read the file and build their inline base64
image blocks. Legacy `images?: string[]` remains transitional compatibility; Codex app-server now
fails loud if a data URL reaches it instead of sending it as `image.url`.

For ordinary file attachments, Antigravity and Copilot send ACP resource links to the verified
connector upload path. A resource link keeps the uploaded file accessible through the provider's
existing file-access policy. Inline resources require a separate capability and would send the
file bytes before the provider opens the path. [ACP Content](https://agentclientprotocol.com/protocol/v1/content)

**Do not change casually because：** Do not bind provider input back to renderer preview data URLs.
That reintroduces provider-specific assumptions at the wrong layer and breaks any provider whose
native input is a target-host file path. Conversely, do not move upload/path creation into a
provider-local temp dir when the existing connector upload path already handles local/remote target
placement and cleanup.

**Related：** `agent-providers#1`（provider 差異封裝在 provider 內）、`agent-providers#33`
（`codex` app-server-only path）、`contracts/agent-routing`（uploaded attachment send
contract）。

## agent-providers#35 — Persisted provider ids remain raw; runtime opens only registry-valid providers  ·  [Decision]

**Decision:** Project persistence admits unknown provider strings so old/future keys round-trip without migration. The renderer store boundary narrows raw ids through `AGENT_PROVIDERS`: explicit opens require a valid id; implicit and connect-time opens require a valid project default. Missing or invalid defaults create no AgentView and never fall back to Claude.

Project Edit renders an unknown default as no selection and preserves the raw value when the provider field is untouched. Only an explicit provider-field change replaces or removes it. Worktree creation never inherits an unknown default and requires an explicit valid selection.

**Reason:** Persisted configuration is external historical data, while runtime dispatch must be exhaustive over the current registry. Keeping those shapes separate avoids destructive migrations and prevents stale ids from reaching deploy/backend lookup.

**Do not change casually because:** Do not cast persisted strings to `AgentProvider`, restore a fallback provider, or filter stale keys independently in UI consumers. Raw compatibility belongs to the main project loader/formatter; runtime resolution and named writes belong at the canonical project/store boundary.

## agent-providers#36 — Provider key 是不可變 identity；registry 集中 presentation、visibility 與 runtime binding  ·  [Decision]

**Decision：** `AGENT_PROVIDERS` 是 provider identity 的單一來源。registry key 是跨 renderer state、routing、persistence、backend cache 與部署路徑流動的 opaque immutable id；`AgentProvider` 與可自訂 model 的 provider subset 都由 registry metadata derive，不另寫 union。`label` 只供顯示，`visibility`（`product` / `internal`）只決定 presentation policy，`bin` 則是 provider-specific remote runtime binding，允許 `null` 表示只需 base runtime。registry membership 代表 provider 是完整、可呼叫的 provider；backend factory 必須 exhaustive，provider 目錄 basename 也必須與 key 對齊（共用 toolkit 目錄除外）。

Renderer 在 dev/E2E 傳入是否顯示 internal provider 的環境政策，再由 registry helper 產生選項；label 不得回流成 routing key。Auth event 的 display content 由 provider 擁有並原樣顯示，也不得拿來推導 provider identity。`fake` 因此是普通的 registered internal provider：顯式選取時 identity 就是 `fake`；`SHELF_TEST_MODE` 只把 requested provider 的 backend implementation 換成 fake，requested key、per-provider cache 與其他 identity flow 不變。

**Reason：** identity 與 presentation 分離後，rename label 不會破壞已持久化設定或 runtime dispatch；新增 provider 只需在 registry 與 exhaustive factory 各完成一處。把 fake 正式建模為 internal provider，能沿用完整 production 路線而不引入 test-only validity 分支；保留 requested key 的 test substitution 則能驗證真實 provider state isolation。

**Do not change casually because：** 不要散落 provider key/label magic string（宣告本身、provider 目錄名與故意的 invalid fixture 除外）；不要用 label、auth 文案或 visibility 做 dispatch；不要為 fake 建特殊合法性路徑，也不要讓 test mode 把不同 requested provider 合併成同一 cache key。現有 persistence/auth/config location 不做 alias migration；若新增 provider，必須維持 key-isolated state、cache 與 runtime 路徑。

**Related：** `agent-providers#1`、`agent-providers#35`、`agent-core#5`、`deployment#8`、`src/shared/agent-providers.ts`、`agent-server/backend-registry.ts`。

## agent-providers#37 — ACP update router 必須是 session-scoped，不能綁 prompt settlement  ·  [Gotcha]

**Symptom：** Copilot 的最後一段（通常是 `task_complete` 最終總結）可能在 prompt response／stop reason 已 settlement 後才由 SDK callback 送達。若 update sink 跟 prompt 一起關閉，內容會延遲到下一次 send 或直接遺失。

**Root cause：** ACP SDK 的 prompt response 與 session notification callback 是獨立排程；response 先 resolve 不代表所有 renderable update 都已 callback。bundled Copilot ACP 更進一步以 `wait:false` 呼叫內部 `session.send()`，所以 `session/prompt` response 只代表工作已排入，不代表 Autopilot 已停止執行。這不是 Shelf 能以固定 delay 或一般 content drain 猜出的 protocol boundary。

**Fix / note：** ACP driver 的 update router 與 render sink 跟 session 同壽命；所有 ACP renderable updates 一律繼續走同一條 session content sink，所以 late final message 會按到達時序正常顯示。Copilot **Autopilot 的一般任務**額外以 provider-native `task_complete` terminal tool update 作 execution boundary：每個 prompt 都必須在 `session/prompt` 開始前先安裝 completion observer，因為 restored session 可能等到 prompt 已開始才送 authoritative `current_mode_update:'autopilot'`；prompt settlement 時再依當下 mode 決定是否等待。observer 先記住帶 title 的 tool id，後續同 id 的 `status:'completed'` 才 emit idle、完成 reader 並釋放下一則 queued send；`session/prompt` 提前回覆時仍維持 running。ACP 已透過 `available_commands_update` advertise 的 slash command（例如 `/compact`）由 command handler 自己完成，且不會呼叫 Autopilot `task_complete`，因此以該 command 的 prompt settlement 收尾；只看 `/` 前綴但未 advertise 的文字仍視為一般任務。其他 mode 沒有可靠 terminal signal，也以 prompt settlement 收尾並立即清除 observer/watchdog；因此 Copilot tab 即使 visually idle 仍保留 double-ESC stop affordance。

使用者要求取消是獨立的 control-plane boundary：若 Copilot 的 `session/prompt` 仍 active，provider 發出 `session/cancel` 後，`stop()` 必須等待同一個 prompt 回傳 `stopReason:'cancelled'`；prompt failure、其他 stop reason 或 bounded RPC timeout 都是取消失敗，必須 fail loud。無論 live prompt 或已 settlement，最後都解除 completion gate、forget driver session、關閉 ACP connection 並 kill CLI process，下一輪從 persisted session restore。原因是 CLI 的 cancel 會保留背景 shell，單憑 cancelled 不足以維持 Shelf 的停止效果。已 settlement 路徑沒有 acknowledgement 可等，採 best-effort cancel 後 teardown；活著的 CLI 無法送出 termination signal 時不得回報 stop 成功。此處涵蓋 CLI 管理的 attached shell，不承諾終止 detached 外部程序；不改 UI idle 語意。

成功 Stop 後，若下一個操作是狀態列設定，Copilot provider 以停止時的 cwd、appId 與 session ID 按需恢復同一個 session，再依恢復的設定快照套用變更。這個操作不送 prompt。若原 session 已不存在，回報設定未套用，保留原 context pointer；狀態列操作不得觸發新對話。

Tool call 的 display metadata 也是 session-scoped carry，以 `toolCallId` 暫存，terminal translate 後立即 evict；reset/forget 清空。driver 不保存 `textByMsg`，文字 delta 的累積與持久化只由 renderer 負責。`activeExecutionSend` 僅供當下 tool permission round-trip，不是一般 notification/content sink。

`kill()` 成功只代表 termination signal 已送出，stop 不同步等待 OS process exit；不得把 stop 的返回時點當成所有子程序已消失的證據。需要確認實際退出時，應檢查 PID／exit，並區分 CLI 管理的 attached shell 與 detached 外部程序。

**Do not change casually because：** 不要在 prompt 開始前用 cached mode 決定是否安裝 completion observer；mode update 與第一個 `task_complete` update 都可能在 prompt 內到達，事後補 observer 已經漏訊號。不要恢復 per-prompt update queue、`setImmediate`/短 quiet-period barrier、current/last prompt attribution 或把一般 stopReason 當 content gate。Autopilot completion 必須追蹤 `task_complete` 的 tool id，因 terminal partial update 可能省略 title；slash 例外必須比對 agent advertise 的 command name，不能把任意 slash-like 使用者文字都當 command。所有非等待路徑以及 stop/reconnect/dispose 都必須解除 completion gate，否則 watchdog、execution reader 與 send queue 會永久卡住。30 分鐘 watchdog 只處理上游漏訊號的故障：逾時明確 emit error 後 idle，不是正常完成判斷。active prompt 時不可把 `session/cancel` 已寫入 pipe 當成取消成功；post-prompt 因已無 ack boundary，必須 force-close，不能只送 notification 後假裝已停。

**Related：** `agent-server/providers/acp/client.ts`、`agent-server/providers/copilot/index.ts`、`src/renderer/components/agent/InputZone.tsx`、`e2e/agent-flows.spec.ts`、`agent-providers#24`（Copilot `task_complete` 最終總結）。

## agent-providers#38 — Codex persisted thread 找不到 rollout 時清 pointer 並明確開新 thread  ·  [Gotcha]

**Symptom：** Codex 每次發送都回 `thread/resume failed`、JSON-RPC `-32600`、`no rollout found for thread id ...`；重送只會重複同一錯誤。

**Root cause：** Shelf 的 `lastSdkSessionId` context pointer 不按閒置天數到期，但 app-scoped Codex home 裡的 rollout 可能因手動清理、config-home 搬移或 upstream retention 不存在。若每一 turn 都無條件用該 persisted id 呼叫 `thread/resume`，且明確 missing-rollout 後不清 pointer 或建立新 thread，stale id 就會永久卡住該 Shelf session。

**Fix / note：** 只有 app-server 明確回報 `thread/resume` + code `-32600` + 該 thread id 的 `no rollout found` 時才恢復：先 emit `lastSdkSessionId:null`（即使後續 start 失敗也不再重試 stale id），再 `thread/start`，成功後顯示一次 system notice 並保存新 id，原 prompt 照常進 `turn/start`。其他 resume 錯誤（auth、transport、timeout、response mismatch）一律維持 fail-loud，不得用 broad catch 靜默開新 thread；否則會把可修復的連線問題偽裝成對話 context 遺失。

這項 fallback 屬於一般初始化或 query。閒置喚醒與 stop recovery 要求原 thread 可用；rollout 找不到時保留 ID 並回報錯誤。

**Related：** `agent-providers#33`、`agent-config-flow#14`、`agent-server/providers/codex/index.ts`、`agent-server/context-store.ts`。

## agent-providers#39 — Codex capability probe 必須先用 `account/read` 擋住未登入 turn  ·  [Gotcha]

**Symptom：** 新的 app-scoped `CODEX_HOME` 尚未登入時，Codex tab 仍顯示可輸入；送出訊息後才在 Responses WebSocket 收到 `401 Unauthorized`，且 turn 因沒有 terminal event 持續顯示 running。

**Root cause：** `model/list` 未登入也可能成功，不能作為 auth probe。app-server-only cutover 若只取 model capabilities，就會漏掉原本 provider 的登入 gate。舊 app-server process 也可能保留登入前的 auth state；device-code login 由另一個 process 寫入 credential 後，post-login re-init 若不重生 runtime，仍可能回報未登入。

**Fix / note：** `gatherCapabilities` 在 `model/list` 前呼叫官方 `account/read { refreshToken:false }`。只有 `account === null && requiresOpenaiAuth === true` 才回 `authRequired:true` + ChatGPT device-code OAuth method；`requiresOpenaiAuth:false` 代表 active provider 不需要 OpenAI credential，不可誤擋。缺欄位或非預期 shape 一律讓 init fail-loud，不猜成已登入或登出。登入完成的 `reconnect` 要關閉舊 app-server，讓下一次 capabilities probe 從同一個 per-appId `CODEX_HOME` 重讀新 credential。

**Do not change casually because：** 不要用 `account === null` 或 `requiresOpenaiAuth` 任一欄位單獨判斷；API key、ChatGPT、Bedrock 等模式的 account shape 不同。不要把 auth probe 失敗降級成 bundled model fallback，否則 UI 會再次在未知 auth 狀態下放行 turn。

**Related：** `agent-providers#15`（per-appId device auth）、`agent-providers#32`（官方 account JSON-RPC）、`agent-ui#7`（AuthPane / post-login re-init ownership）、`agent-server/providers/codex/index.ts`。

## agent-providers#40 — Codex web search 使用無 body 的 fold card  ·  [Decision]

**Decision：** Codex app-server 的 `webSearch` / `web_search` item 由 provider 轉成 `fold_markdown` 渲染原語：`label` 固定為 `Web search`，頂層 `item.query` 放在 `subtitle`，不帶 body；query 缺失或為空時略過。Payload 的 `results` 不轉送 renderer。

**Reason：** Web search 與其他工具活動使用一致的 card 呈現，同時維持 renderer 只接收渲染原語、不理解 provider-native search result shape 的邊界。搜尋結果 UI 不屬於目前需求。

**Do not change casually because：** 不要為了顯示 `results` 在 renderer 加 Codex-specific 分支，或在沒有明確產品需求時擴張 search-result normalization；若要呈現結果，應另行定義跨層 UX 與資料契約。

**Related：** `agent-providers#1`、`agent-ui#5`、`agent-server/providers/codex/app-server-translate.ts`。

## agent-providers#41 — Copilot ACP 以 title 修正過度壓縮的 tool kind label  ·  [Gotcha]

**Symptom：** Copilot 尋找檔案時，卡片 subtitle 是 `Finding files matching …`，label 卻顯示 `Read`；搜尋內容時 subtitle 是 `Searching for …`，label 卻顯示泛化的 `Tool`。

**Root cause：** Copilot ACP adapter 不傳原始 tool name，且把部分工具壓成過度寬泛的 kind：`glob` 成為 `read`，部分內容搜尋成為 `other`。較精確的意圖只留在生成的英文 title（`Finding…`／`Searching…`）；共用 ACP translator 若只做 `kind → label`，就會顯示錯誤或泛化名稱。

**Fix / note：** label resolver 採兩層 fallback：先辨認窄且已知的組合（`read + Finding… → Find`、`other + Searching… → Search`），未命中再走標準 ACP kind map，最後未知值回退 `Tool`。這只改卡片 label；subtitle、body 與 `fold_code`／`fold_diff` 選擇不變。

**Do not change casually because：** 不要把所有 `read`／`other` 改成 `Find`／`Search`，也不要通用擷取 title 第一個單字；ACP title 是 provider 文案而非穩定 tool-name 欄位。若 Copilot 未來傳出原始 tool name 或修正 kind，應優先使用正式 metadata，再移除對應的窄相容規則。

**Related：** `agent-providers#6`（共用 ACP translation）、`agent-ui#5`（fold card 渲染原語）、`agent-server/providers/acp/translate.ts`。

## agent-providers#42 — Codex stop 必須關閉 app-server，不能只解鎖本地 turn  ·  [Gotcha]

**Symptom：** Codex 畫面已顯示 idle 時，背景 agent 仍可能繼續輸出或執行；double-ESC 無法停止。active turn 的 `turn/interrupt` 若失敗，UI 仍會回 idle，形成已停止的假象。

**Root cause：** Renderer 原本只在 execution busy 時允許 Codex stop；backend 又會吞掉 `turn/interrupt` 錯誤並直接 resolve 本地 completion。UI state 與 provider process 因此脫鉤，沒有任何 control-plane 證據證明背景工作已終止。

**Fix / note：** Codex tab 即使 visually idle 仍保留 double-ESC。若有 active turn，adapter 以原生 `{ threadId, turnId }` 送 `turn/interrupt`，並給一個 bounded acknowledgement window；無論 interrupt 成功、失敗或逾時，stop 都關閉 app-server 子程序、取消未決 permission request、清除 in-memory thread/runtime reference，再解鎖本地 turn。下一次 send 建立新 app-server，並用 persisted `lastSdkSessionId` resume 原 thread。Stop 開始時共用 queue 先拒絕尚未套用的 control 並阻擋 dispatch，避免 deferred setter 在 session teardown 後執行而誤判 uncertain；已開始的設定保留真正的確認／uncertain 邊界。若 force-close 本身失敗則 stop fail-loud，不得回報成功。

**Do not change casually because：** 不要把 `turn/interrupt` 已送出或本地 promise 已 resolve 當成實際停止；也不要在 force-close 時清掉 persisted thread pointer，否則取消會不必要地丟失對話 continuity。visual idle 只代表 Shelf 沒有 active execution，不代表 provider process 無背景工作。

**Related：** `agent-server/providers/codex/index.ts`、`src/renderer/components/agent/InputZone.tsx`、`e2e/agent-flows.spec.ts`、`agent-providers#37`。

## agent-providers#43 — Double-ESC stop 必須是連續且獨立的按鍵手勢  ·  [Gotcha]

**Symptom：** 使用者在 Agent input 打字時，Copilot 突然顯示 `Operation cancelled by user`。main log 證實 Shelf 確實送出 stop，但使用者沒有刻意連按兩次 ESC。

**Root cause：** 第一次 ESC 會把 stop confirmation armed 1.5 秒；原本只有逾時或 tab 不再 eligible 才清除。這段期間的文字輸入、paste、IME composition 都不會解除 armed，長按 ESC 產生的 repeated keydown 也會被當成第二次按鍵，因此正常輸入流程可能意外完成 stop 手勢。

**Fix / note：** Double-ESC 只接受兩次連續、非 repeat、非 IME composition 的 Escape keydown。第一次 ESC 後只要發生文字變更、其他按鍵或 composition key event，就清除 pending confirmation；第二次 ESC 只會重新 arm，不會停止。上層 UI 消耗的 Escape 也會取消待確認的手勢。即使畫面已顯示 idle，Copilot／Codex 的 pane 仍可用雙 Esc 停止 provider 的晚到工作。

**Do not change casually because：** 不要只依賴 1.5 秒 timer 或 `nativeEvent.isComposing`；timer 不是手勢連續性的證明，IME event ordering 也不能取代「任何輸入都中止 stop 手勢」的規則。也不要讓 `KeyboardEvent.repeat` 完成 double press。

**Related：** `src/renderer/components/agent/InputZone.tsx`、`e2e/agent-flows.spec.ts`、`agent-providers#37`、`agent-providers#42`。

## agent-providers#44 — Copilot ACP autopilot 不等於 allow-all；Shelf bypass 必須自行 auto-approve  ·  [Gotcha]

**Superseded by `agent-providers#45`.**

## agent-providers#45 — Permission control 由 provider 選 strategy；Copilot 原樣採 ACP state  ·  [Decision]

**Decision：** `ProviderCapabilities.permissionControl` 明示 `shelf` 或 `native` strategy。`shelf` 保留既有 canonical `permissionModes`、project pref 與 provider adapter；`native` 則提供一個 mode control 與一個 permission control 的 descriptor，renderer 只依 descriptor 畫 UI，不依 provider identity 分支。這是刻意窄化的 permission surface，不是把任意 ACP config 動態生 UI。

Copilot 選 `native`：ACP session modes 原值送 `session/set_mode`；ACP `allow_all` config option 原值送 `session/set_config_option`。兩者是獨立狀態，`autopilot` 不再映成 Shelf `bypassPermissions`，permission callback 也不自行 auto-approve。`/allow-all`、`/yolo`、`/reset-allowed-tools` 仍是 Copilot CLI 的原生 slash 語意，Shelf 不攔截或改寫。

**Truth / lifecycle：** UI 顯示以 `session/update` 與 config response 的完整 options 為準；bare acknowledgement 不做 optimistic mutation。Copilot 的 mode id 是 ACP well-known URI（例如 `https://agentclientprotocol.com/protocol/session-modes#autopilot`），而且同一份 mode state 同時出現在 `SessionModeState` 與 `category=mode` config option；`set_mode` 後目前會用完整 `config_option_update` 回報，因此 backend 必須把該 snapshot 的 `currentValue` reconcile 回 session mode，再發布 capabilities。只等 `current_mode_update` 或用 `autopilot` 短字串比較，都會讓 status bar／Autopilot completion gate 留在錯誤狀態。沒有 advertise 的 control 就省略，advertise 後 shape/value 不合法則 fail loud。native control 不讀寫 `AgentPrefs.permissionMode`，也不 migration/delete 舊值；confirmed mode/permission 分別使用 `nativeMode` / `nativePermission` 持久化。恢復或建立 final Copilot session 後，warm-up 會把 saved native selections 透過 SDK 送入一次，即使 restored current value 已同值；這是 init intent delivery，不是 provider truth cache。恢復既有 Copilot session 時，必須先用 agent advertise 的 restore method 取得 mode/config state，再執行 init apply 與產生 final capabilities；不可為了 discovery 先建立 fresh ACP session。

**Reason：** 保留 Shelf 統一詞彙雖有一致 UX，但需要維護 mode mapping、雙向同步、slash side effect 與 provider-specific error recovery。原生 CLI 使用者已熟悉其語意，也能直接查到上游文件；讓 SDK/CLI 保持 authority 可縮小失同步與漏接更新的風險。strategy seam 讓本次只改 Copilot，Claude/Codex 不受影響。

**Do not change casually because：** 不要用 provider-name branch 選 UI，也不要把 native control 持久化成 canonical permission pref。Native 專用 preference 欄位不改變 provider snapshot 的 runtime authority。不要把所有 ACP config option 泛化成 settings panel；若別的 provider 要 native strategy，必須明確描述同一個窄 surface。不要把 mode 當 allow-all，或重新加入 permission handler short-circuit。

**Related：** `agent-config-flow#9`、`contracts/agent-routing`、`contracts/agent-wire-protocol`、`src/shared/permission-controls.ts`、`agent-server/providers/copilot/index.ts`、`agent-server/providers/acp/client.ts`。

## agent-providers#46 — Copilot reconnect 依 ACP capability 選 restore；load replay 不進 Shelf timeline  ·  [Decision]

**Decision：** Copilot capabilities probe 在建立任何 native session 前先載入 provider-matched `lastSdkSessionId`。Agent advertise stable `sessionCapabilities.resume` 時走 `session/resume`；只有 legacy `loadSession` 時走 `session/load`。`session/load` 的 conversation replay 在 ACP driver hydration 階段不轉成 renderer content，但 mode、config options 與 available commands 仍更新 session state。Hydration 期間的 `current_mode_update` / `config_option_update` 是較新的 authoritative snapshot；ACP driver 必須把它們 reconcile 進 load result，不能讓 request response 的舊值在 await 返回後蓋回去。兩者都沒 advertise 就 fail loud。

Fresh capabilities probe 若建立 `session/new`，立刻透過 session-scoped `context_patch` 寫回 native ID；不能等第一個 prompt，因為 prompt 會 reuse live session 而不再發 patch。Restore failure 預設維持原錯誤並阻止 `session/new`；唯一例外是 `agent-providers#47` 的明確 missing-session recovery。

**Reason：** capabilities 在 prompt 前執行，若它先建立未持久化的新 session，renderer 歷史與 provider context 會分叉。Bundled Copilot 的 ACP surface 可能只提供會 replay history 的 `session/load`；Shelf 已有自己的持久 timeline，重播進 UI 會重複訊息，但完全忽略或晚套用 load notifications 會漏掉 config/command metadata，並可能把實際 Autopilot 誤判成 agent mode，跳過 `task_complete` completion gate 而提早 idle。分開「hydrate metadata」與「render replay」可保留單一 timeline ownership並繼續原對話。

**Do not change casually because：** 不要把 `loadSession: true` 當成可呼叫 `session/resume`，也不要無條件偏好 load；以 initialize capabilities 選 method。不要 broad-catch restore 後靜默開新 session，也不要把 `lastSdkSessionId` 暴露到 renderer/main wire。Replay suppression 只限 restore hydration window；正常 prompt update 仍必須完整送達。

**Related：** `agent-providers#37`、`agent-providers#45`、`architecture/agent-execution`、`contracts/agent-routing`、`contracts/persistence-formats`、`agent-server/providers/acp/{connection,client}.ts`、`agent-server/providers/copilot/index.ts`。

## agent-providers#47 — Copilot persisted session 明確不存在時清 pointer 並開新 session  ·  [Gotcha]

**Symptom：** Copilot tab 初始化失敗並顯示 `Resource not found: Session <id> not found`；Retry 只會用同一個 persisted `lastSdkSessionId` 再次 restore，因此無法自行恢復。

**Root cause：** Shelf 的 context pointer 可能比 Copilot CLI 的 session storage 活得久。Capabilities probe 會在顯示輸入框前 restore provider session；原本任何 restore failure 都 fail-loud，連 ACP 明確回報 session 不存在也不例外，所以 stale pointer 會永久卡住該 Shelf session。

**Fix / note：** 只有 ACP `RequestError.code` 等於官方 SDK `RequestError.resourceNotFound().code`（目前為 `-32002`），且 message 明確包含同一個 session ID 的 `Resource not found: Session <id> not found` 時才恢復：先 emit `lastSdkSessionId:null`，再走 `session/new`；成功後保存新 ID，並顯示一次 system notice 說明舊 conversation context 無法恢復。Final session 建立後仍須依 `agent-providers#51` 重套 project selections；replacement session 的 provider defaults 不是 durable preference。其他 restore failure（auth、transport、protocol、timeout 或不同 ID）維持 fail-loud，不得 broad-catch 後靜默開新 session。Regression mock 也必須由同一個 SDK helper 取得 code，不可另外手寫數字，否則會讓測試通過但正式 transport 無法觸發 fallback。

這項 fallback 屬於一般初始化或 query。閒置喚醒與 stop recovery 要求原 session 可用；ACP 回報 session 不存在時保留 ID 並回報錯誤。

**Related：** `agent-providers#38`（Codex 同類窄 recovery）、`agent-providers#46`、`agent-config-flow#14`、`agent-server/providers/copilot/index.ts`、`agent-server/context-store.ts`。

## agent-providers#48 — Copilot ACP 新 prompt 會 abort 上一輪並偽裝成使用者取消  ·  [Gotcha]

**Symptom：** 使用者沒有按 ESC，送出下一則訊息時，正常回答前仍出現 `Info: Operation cancelled by user`，而且兩段文字合併在同一個 assistant reply。

**Root cause：** bundled Copilot CLI 的 ACP `session/prompt` handler 在每個新 prompt 開始前無條件呼叫 `session.abort()`。若上一輪 ACP request 已回覆、但內部尾端工作仍在 settle，新 prompt 會 abort 該工作。Copilot 隨後 emit `session.info { infoType: "cancellation" }`；ACP adapter 丟失 `infoType`，將內容壓成無 message id 的 `agent_message_chunk`。共用 ACP translator 因此只能把它視為一般 assistant delta，並與同一 prompt 的正常回答累積在同一個 bubble。

**Fix / note：** 只在 Copilot provider 的 session-update 邊界辨認並略過精確的 adapter 產物 `Info: Operation cancelled by user`；共用 ACP driver 保持 provider-neutral。Autopilot execution 另等到 `task_complete` completed 才釋放下一則 queued prompt，避免因 ACP request 提前回覆而主動撞上這個 abort；窄文字 filter 仍保護其他 mode 與上游 race。Shelf 的顯式 stop 已由自己的 control/status path 回饋，不依賴這段 provider 文字。其他 `Info:`、warning、error 與正常 assistant chunk 不受影響。

**Do not change casually because：** 不要在共用 ACP translator 全域過濾這個字串，也不要把所有 `Info:` 都吞掉。上游若保留 `session.info.infoType`、改成非 assistant update，或不再在新 prompt 前 abort，應移除此窄 workaround 與對應 regression test。

**Related：** `agent-providers#37`、`agent-providers#43`、`agent-server/providers/copilot/index.ts`、`agent-server/providers/copilot/helpers.ts`、`agent-server/providers/copilot/copilot.test.ts`。

## agent-providers#49 — Claude OAuth 有效性以 CLI status 為準；warmup / Check again 共用三態 latch  ·  [Gotcha]

**Symptom：** OAuth token 過期的 Claude tab 在 warmup 仍顯示 history，直到送出第一則訊息才回 `401 OAuth access token has expired` 並顯示 AuthPane；未重新登入直接重試時，pane 又被錯誤清掉，下一個 turn 重複 401。

**Root cause：** SDK `accountInfo()` 的 `tokenSource` 只證明 credential 存在；過期 OAuth token 仍回 `oauth`，所以不能作有效性判斷。models/commands cache 又兼任成功 memo，live SDK query 也已讀入舊 token，單純再 probe 會同時沿用錯誤 verdict 與 stale query。bundled Claude Code 的登入 subcommand 是 `claude auth login`，不是一般 CLI 入口的 `claude login`。

**Fix / note：** warmup 與 Check again 都先用 provider 同一支 Claude binary / ambient env 執行公開的 `claude auth status --json`。first-party `loggedIn:false` 在建立 SDK query 前直接回 `authRequired`；非 first-party（Bedrock / Vertex / gateway）是外部 auth，不套 OAuth gate。probe 是 `authenticated / unauthenticated / unknown` 三態：fresh warmup 的 unknown 可退回 `accountInfo()` 相容路徑，避免 transient process error 誤鎖；一旦 CLI 或 structured mid-turn frame 確認 auth failure，就 latch，unknown 不得解除，只有 definite authenticated 才能清。Claude `reconnect()` 同步收尾 active turn、關閉/abort stale query、清 models/commands memo，但保留 `lastSessionId` 讓登入後 resume 原 history。AuthPane 的 Check again 只負責這條驗證；登入啟動與 PTY 互動由 `agent-providers#50` 的可見 terminal flow 負責。

**Do not change casually because：** 不要把 `accountInfo().tokenSource !== 'none'` 恢復成第一方 OAuth 的主要有效性判斷，也不要讓 unknown 清除已知 401；兩者都會重現「回 history、下一則再 401」。`checkAuth` 的 `reconnect → get_capabilities` 依 main→agent-server FIFO 順序成立，reconnect 必須同步 drop refs，但不得清 provider context pointer。不要用 SDK 未公開的 Claude OAuth control methods 取代 external CLI flow；目前的 UI/protocol 沒有承諾該私有 surface。

**Related：** `agent-server/providers/claude/auth-status.ts`、`agent-server/providers/claude/index.ts`、`src/main/agent/remote.ts`、`src/renderer/components/agent/AuthPane.tsx`、`e2e/connector/agent-deploy-auth.spec.ts`。

## agent-providers#50 — Claude sdk-managed 登入在來源專案開可見 terminal  ·  [Decision]

**Decision：** Claude AuthPane 的 Log in 不直接呼叫 SDK 私有 OAuth API；它使用 `authMethod.loginCommand` 發出 renderer-local typed intent，由 App 在來源 agent tab 所屬專案新增並聚焦 terminal tab，再交給既有 `tabCmd` / PTY spawn 執行。terminal 因此沿用同一個 cwd、connection 與 project env，登入憑證留在 Claude runtime 讀取的 host。完成 CLI flow 後，使用者回 agent tab 按 Check again 驗證。

**Reason：** `claude auth login` 是公開且可互動的登入 surface；可見 PTY 同時支援 local、SSH、WSL、container 與 headless paste-code flow。Claude Agent SDK 的 OAuth callback control methods 未公開，而且 upstream 在 refresh-token expiry 後仍有 callback 失敗案例；把 CLI spawn 成背景 child 則會隱藏 remote/headless 必需的互動。

**Do not change casually because：** `instructions[].command` 只供顯示，不能當作任意 command execution authority；只有明確的 `sdk-managed.loginCommand` 且使用者點擊 Log in 後才可啟動。handler 必須用來源 `tabId` 找 project，不可退回 current active project，否則 tab switch/race 會把登入跑在錯誤 host。terminal 建立失敗要在 AuthPane fail-visible 並記錄來源 tab id，不得 silent return。

**Related：** `agent-providers#49`、`contracts/agent-wire-protocol`、`src/shared/types.ts`、`src/renderer/components/agent/AuthPane.tsx`、`src/renderer/App.tsx`、`src/renderer/store-projects.ts`。

## agent-providers#51 — Copilot warm-up 在 final ACP session 重套並確認 saved selections  ·  [Decision]

**Decision：** Copilot capabilities warm-up 將 project prefs 視為 initialization intent。它先 resume/load persisted ACP session；只有 `agent-providers#47` 的 exact missing-session error 才換成 new session。取得 final session 的 modes/config options 後，hydrate current model/effort，再完整驗證 saved model、effort、native mode、native permission。每個新建立的 final session 依序將存在的 saved selection 全部送進 SDK 一次，即使 restored value 已同值；完成後才回傳 final capabilities。重用已初始化 live session 的 capabilities read 不重跑 initial apply，後續真正不同的 intent 仍走一般 setter。Warm-up 期間 provider update 不對外發布 capabilities。

**Confirmation：** Model、effort 與 native permission 以 `session/set_config_option` 回傳的完整 config snapshot 為權威。Native mode 在呼叫 `session/set_mode` 前先註冊 waiter，完成條件是 RPC 成功且 observed mode 等於 requested mode；restored snapshot 已同值時 state predicate 已滿足，不要求 redundant notification，異值時接受同 session 的 `current_mode_update` 或 mode-bearing `config_option_update`。值不符、session/connection teardown 或 bounded timeout 都 reject。Waiter 必須先註冊，因為 notification 可能早於 set-mode response。

**Reason：** Copilot replacement session 會帶 provider defaults；若只修 session pointer，model/effort/native selections 仍會遺失。Restored snapshot 是 runtime status 的真相源，但不是 Shelf 已將 initialization intent 送進 final session 的證明。固定走 `final session → set perf → final capabilities` 可讓 successful resume 與 missing-session replacement 遵守同一份 project-level selection contract；抑制 intermediate capabilities 則避免 renderer 把 temporary defaults 當成 confirmed state 寫回 project prefs。

**Do not change casually because：** 不要在 initial apply 用 restored equality 省略 outbound setter，也不要把 initial apply 擴張成每次 capabilities read 或每個 turn 重送。Provider 只編排 SDK contract，不推測或複製 SDK cache/state-machine；只有 protocol-compliant apply 後仍確認是 SDK defect，才另立有 upstream trace 與移除條件的 workaround。不要在 `ensureSession` 前套 prefs、把 config acknowledgement 當 confirmed changed state，或遇到任一 warm-up failure仍回傳 partial capabilities。Fresh pre-session auth probe 可以回 `authRequired`；但 final session 已建立後的 validation/apply/confirmation failure 必須 fail initialization。

**Related：** `agent-config-flow#10`、`agent-providers#45`、`agent-providers#46`、`agent-providers#47`、`contracts/agent-routing`、`architecture/agent-execution`。

## agent-providers#52 — Copilot `/clear` 以同 process 的 ACP session replacement 實作  ·  [Decision]

**Decision：** Copilot provider 將 `/clear` 視為 Shelf 公開的 conversation reset command，不把原始文字送進 `session/prompt`。Provider 在同一條 ACP connection 上忘記舊 session、清除 persisted pointer、執行 `session/new`，完成設定初始化後才回報 clear 成功。`/clear [PROMPT]` 只把 trailing prompt 送給 replacement session；任一 replacement／initialization 步驟失敗都不得退回舊 session。`/new` 與 `/reset` 不出現在 command catalog，手動送出時明確提示改用 `/clear`。

**Lifecycle：** Clear 前先擷取舊 session 的 provider-confirmed model、effort、native mode 與 native permission；reset 一次清除 session identity、driver metadata、advertised controls、current selections、initialization marker，以及 session-bound completion／permission state，但保留 process、connection、app identity、output sinks、login 與 account quota。Replacement 建立後重用 `agent-providers#51` 的 provider-owned initialization apply，再發布單一 final capabilities snapshot。新的 empty session ID 立即持久化；若日後 reconnect 時 upstream 無法 load empty session，沿用 `agent-providers#47` 的窄 missing-session recovery 與可見 notice，與初次 AgentView 的 empty-session 行為一致。

**Reason：** 標準 ACP 沒有保留同 session ID 的 context-clear operation，而 Copilot ACP 也不 advertise `/clear`；將文字直接 prompt 只會得到 model 回答，context 不會重置。`session/new` 是現有 transport 上最小且公開的等價操作。Slash 意義留在 provider，讓 dispatcher 與 renderer 不需要知道 clear 是 native command 或 emulated lifecycle；callback-based replacement helper 只編排 transaction，因此未來可重用而不吸收 Copilot state ownership。

**Do not change casually because：** 不要把 `/clear` 攔截搬到 renderer／dispatcher、重啟整個 Copilot process、呼叫 current ACP surface 不提供的 private SDK RPC，或把 `/new`／`/reset` 恢復成 alias。不要讓 bare clear lazy-create session，也不要為 clear 的 empty session 建特殊 reconnect 規則；這兩者都會讓 clear 後狀態偏離 freshly initialized AgentView。Raw `/clear` 與失敗 initialization 的 trailing prompt 永遠不能進入 `session/prompt`。

**Related：** `agent-providers#47`、`agent-providers#51`、`agent-config-flow#11`、`contracts/agent-routing`、`architecture/agent-execution`。

## agent-providers#53 — Copilot usage 在 provider 邊界驗證並顯示  ·  [Decision]

**Decision**：Copilot 在 `driver.onSessionUpdate` 前處理 `usage_update`，保留觀測紀錄，驗證 used／size 為安全整數、used 非負、size 正數且 used 不超過 size 後，發布既有 `status.contextUsage`。百分比由事件上限計算，不硬編模型容量；缺值或異常只記錄診斷，不合成零、不覆寫最後有效值。此 status 不帶 execution state，晚到更新不能把 idle 改成 running；account-credit 路徑獨立。

**Lifecycle**：只接受目前 connection 與 session 的資料。Session 建立或 output sink 綁定前暫存最新一筆有效資料，確認 session identity 並有 sink 後才發布；替換、reconnect、關閉與建立失敗時清除暫存。`/clear` 透過既有 null status 清除舊 ctx，等待新 session 的有效事件。

**Diagnostics**：走既有 `serverLog`，tag 為 `copilot-usage`。正常 usage 與 session/prompt start、settlement markers 用 info；異常值用 warn。每筆只包含 session／operation correlation、相對時序、output sink 是否已綁定，以及 used／size／cost 的型別與通過範圍驗證的數值、貨幣代碼。Notification 與 update 的 `_meta` 分別記錄型別、key count，以及 `ai_credits_used`／`ai_credits_remaining`／`aiCreditsUsed`／`aiCreditsRemaining` 的存在性、型別與通過 finite/nonnegative/range 驗證的數值；這些只是觀測候選，不宣稱上游採用此命名。未知 key 只記錄數量，不記錄名稱或內容；非空 metadata 沒有命中候選欄位時不能推論沒有 credit。任意字串、raw payload、prompt、account identity、credentials 與完整 `_meta` 不寫入。Main 預設 error，live observation 必須啟用 info 或 debug；只有同一測試序列的 markers 可見且 prompt 已 settled，才能記錄 no-event。Markers 描述 Shelf 操作時序，不宣稱 provider content 的 turn ownership。

**Reason**：有事件、欄位有效與可安全顯示是不同條件。Provider 邊界可避免升 CLI 意外啟用共用 translator 的 fallback，同時觀測 sink 綁定前及 prompt settlement 後的通知。固定欄位與數值範圍讓診斷保持有界；以 allowlist 摘要必要 metadata，避免缺少觀測資料卻誤判上游缺少能力。

**Do not change casually because**：不要把抑制搬進共用 translator，或以觀測樣本推定所有 model 的 limit、cost、AI-credit 或通知時序。驗證須涵蓋 malformed、missing、early 與 late arrival；不能把缺資料當成零。

**Related**：`agent-providers#25`、`agent-providers#26`、`architecture/agent-execution`、`agent-server/providers/copilot/usage-observation.ts`、`e2e/copilot-usage-observation.spec.ts`。

## agent-providers#54 — Codex File Changes 逐檔使用既有 File Diff，多 hunk 共用收合  ·  [Decision]

**Decision**：Codex 完整 `fileChange` snapshot 的一般 update（無 move）解析成每檔一張 `fold_diff`，同檔各 hunk 保留行陣列與兩側起始行號，卡片內分段呈現。沿用 File Diff display 設定，不新增 display type，也不改普通 Markdown 設定。舊字串 diff 與歷史保持相容。Failed／declined 沿用既有 errorMessage 與錯誤呈現，不額外切換成 Markdown。

**Identity／lifecycle**：Pinned Codex 0.171.0 的正式 started／completed 使用相同 changes，並沿用 item ID；逐檔 ID 由獨立 namespace 與 `[itemId, rawPath]` 的 SHA-256 決定，不依陣列位置或狀態。重複通知與重排因此 upsert 同一張卡片，fallback 與 diff 也共用 ID。既有 `item/updated` 相容入口只接受完整且成員不變的 snapshot；正式部分 patch 事件 `item/fileChange/patchUpdated` 不在此路徑處理。升級若改變 snapshot membership，須重新查證生命週期。

**Fallback／diagnostics**：Add、delete、move、CRLF、EOF marker 與不合法 unified patch 逐檔保留原始內容為 Markdown；整檔解析失敗不得只輸出成功的部分 hunk。Code fence 長度超過原文最長 backtick run，保留空白。缺 path／非物件 entry 以 item + index 的異常 namespace 保留原始 JSON；重複 path 合併保留所有 entries；空／非法 changes 顯示明確說明。預期範圍外格式記 debug，畸形資料記 warn，包含遮罩後的 item/path/index/reason，不寫 patch 全文。

**Reason**：多檔 Markdown 會佔據大量畫面，且不受 File Diff 收合設定控制。每 hunk 一卡不能一次收合同檔；串接不連續 hunk 則會假造相鄰內容與錯誤行號。通用多 hunk body 同時滿足每檔收合與資料正確性，無需 renderer 感知 provider。

**Related**：`contracts/agent-wire-protocol`、`agent-server/providers/codex/file-changes.ts`、`src/shared/agent-diff.ts`、`context/testing`。

## agent-providers#55 — Claude Shelf 工具使用專案 MCP SDK 的 schema 轉換  ·  [Decision]

**Decision**：Shelf 工具由專案的 `McpServer.registerTool` 建立，透過 Claude 公開的 `{ type: 'sdk', name, instance }` 介面接入。共用工具定義、main RPC、回傳格式與 provider 內的 server 快取保持原有責任。

**Reason**：Claude Agent SDK 0.3.159 內建的 JSON Schema 轉換器與外部 Zod 4.6.7 的內部表示不相容，tools/list 會遺失字串 minLength/maxLength；同一 schema 經專案 MCP SDK 可完整保留。實際輸入驗證仍會拒絕非法值，但模型看到的規格也必須正確。使用已安裝的 MCP SDK 將修正限於 Claude 工具註冊邊界，避免全專案降級 Zod 或修改套件內部欄位。

**Verification**：smoke 使用產品 factory 與真實 in-memory MCP transport，比對所有工具的 input schema，驗證缺省／空字串／錯誤型別不會送往 main，以及合法輸入的操作映射。跨 adapter 契約測試只 mock Claude query 與 main RPC，Claude／HTTP 工具均透過實際 transport 驗證。這些測試不包含真實模型或 CLI 啟動。

## agent-providers#56 — ACP v1 的 draft 事件使用一致的 SDK 入口  ·  [Decision]

**Decision**：ACP transport、Copilot adapter、相關型別與 in-process mock 統一從 `@agentclientprotocol/sdk/unstable` 匯入。使用的協定仍是 ACP v1；SDK 版本由 dependency 與 ACP_SDK_VERSION 一起釘選。

**Reason**：SDK 2.x 的預設入口只接受 stable schema，會拒絕既有處理分支涵蓋的 `plan_update`／`plan_removed` 通知。只改 TypeScript cast 不能改變 runtime validation；使用完整的 v1 unstable 入口可保留既有通知接收範圍，不需切換 draft v2。

**Do not change casually because**：SDK 的 stable／unstable apps 不可混用於同一條 in-process connection。升版時需核對型別及實際 schema，並以 production connection 的通知接收測試確認；`/unstable` 不保證 draft payload 永遠不變。Transport 接收成功也不代表所有 draft plan 格式已完整映射成 UI。

## agent-providers#57 — Codex 回答的 moderation/display 尚未映射  ·  [Decision]

**Decision**：Shelf 的 Codex provider 維持既有文字串流與回答完成處理，尚未消費 `agentMessage.moderation.display` 或 `turn/moderationMetadata`。不把完整的 Chat 呈現機制列為 Codex 升版前置條件；此限制保留追蹤，不代表顯示處理已完成。既有錯誤、拒絕與工具授權流程仍各自生效。

**Reason**：上游將單則最終回答的 moderation/display 與原文一起傳遞，並用於歷史恢復；version 1 包含 show/hide/block。公開資料未明文要求第三方重建 Chat 的求助資訊與 trusted contacts 介面。官方 Codex TUI 及維護中的 Codex ACP adapter 存在未消費此欄位的文字呈現路徑，可作為範圍取捨參考，但不是忽略限制的正確性保證。

**Known limitation**：目前 translator 直接讀取 delta 與 item.text，未依 display 隱藏、替換或標註回答，也沒有專用診斷或回歸測試。若實際收到相關指示，Shelf 不會按該指示調整呈現。尚未確認模型、登入方式與後端的觸發範圍；一般對話未觀察到欄位不能證明永遠不會收到。整輪 experimental 通知與單則回答欄位是不同路徑，不能以未訂閱前者推論後者不存在。

**Do not change casually because**：這是接受尚未處理資訊的現況，不是上游保證安全忽略、也不是已確認的上游 bug。若實際收到 hide/block、restricted 或無法解讀的 display，應重新評估受影響訊息的處理，不能以其他客戶端也未處理作為繼續忽略的充分理由。需要實作時，驗證須涵蓋串流、完成替換、歷史持久化與重新開啟；不得只修最終畫面而漏掉其他呈現路徑。

**Revisit**：後續 Codex 升版或修改訊息／歷史轉換時回檢；實際收到相關 payload、使用者回報呈現問題，或上游明確第三方責任／改變契約時立即重評。待評估方案由 [改善清單 IMP-3](../improvements.md) 追蹤。

**Sources**：[上游歷史呈現資訊](https://github.com/openai/codex/pull/60172)、[version 1 與無效指示處理](https://github.com/openai/codex/pull/60904)、[整輪通知邊界](https://github.com/openai/codex/pull/25710)、[Codex ACP adapter](https://github.com/agentclientprotocol/codex-acp/blob/ad09e0ead18511a65a0761cac832aa3087219b10/src/CodexEventHandler.ts)。


## agent-providers#58 — Claude 保存失敗屬於 session 診斷 · [Decision]

**Decision**：`system/session_writes_lost` 在 turn router 前處理，以 session-scoped `error` 顯示保存失敗；不改已完成回覆、busy/idle 或成功結果。`serverLog` error 記錄目前 session、error code、lost 類型與 transcript_session_ids；目前 session 不必等於遺失 transcript 的 session，不用這則通知覆寫恢復 ID。

**Reason**：CLI 可在最後 result 之後、成功退出前才回報磁碟滿或配額不足。此時 turn 已關閉，依一般 turn routing 會遺失警告。`transcript` 表示恢復可能缺少對話，`global_config` 只表示 Claude 設定未保存；兩者必須分開描述。未知原因或 lost 類型保留通用保存失敗提示，沒有 UI sink 時仍留下 error log。

**Boundary**：這是保存失敗的通知處理，不保證 CLI 能恢復未寫入資料，也不把收到的回覆視為推論失敗。事件 fixture 與 fake-provider E2E 驗證 adapter 通知路徑，不證明真實磁碟滿或 quota 情境。

## agent-providers#59 — Claude 停止與恢復 ID 的相容邊界 · [Decision]

**Decision**：Claude 持久 streaming-input query 省略 `perTaskStopAffordance`。停止前景時，背景 agent 由 SDK 中斷；背景 shell 仍由其個別 `stopTask` 控制。Shelf 背景面板排除 local_agent/subagent，對話卡片未提供同等停止入口，因此不能宣告所有背景 agent 都可個別停止。若要讓背景 agent 在前景停止後繼續執行，須先補齊該操作入口。

**Resume identity**：恢復使用一般 SDK 訊息的 `session_id`，在前景 result 收尾時保存至 context；明確 `/clear` 先清除保存的舊 ID。`conversation_reset.new_conversation_id` 不直接作為 `options.resume`：SDK 0.3.329 的完整 `/clear` 序列中，它與後續 init/result 的 session_id 不同。Shelf 的顯示歷史與 provider context 各有生命週期，不因此事件自動刪除 IDB 歷史。

**Boundary**：上述停止語意的 runtime 證據涵蓋 general-purpose local_agent（fork subagent 關閉）與 local_bash，使用真實 SDK/native CLI 配本機模擬推論；不代表 workflow、fork subagent、one-shot 或全部平台。完整 `/clear` 的 SDK 序列已觀察，但含模型歷史的恢復、Plan mode clear-context、fresh_session/onboarding 與任意中途退出未完整驗證。後續涉及這些路徑時先取得事件序列，不把 conversation ID 與 resume session ID 視為同義。

<a id="agent-providers60"></a>

## agent-providers#60 — Copilot ACP 的 MCP server 總覽無法驗證個別工具可見性 · [Gotcha]

Copilot CLI 1.0.114 透過 ACP 收到完整的 `/mcp show <server>` 時，只回傳 server 總覽。直接透過 ACP 接上提供已知工具的測試 server，分別送出 `/mcp`、指定該 server 與指定不存在的 server，三次得到相同清單。`connected` 表示 CLI 回報 server 已連線；判斷個別工具是否可用，需要對照 MCP 的 `tools/list`、模型的工具搜尋結果與實際呼叫。這項顯示限制無法解釋對話恢復後工具搜尋為空的原因。

<a id="agent-providers61"></a>

## agent-providers#61 — Antigravity 的 Shelf Autopilot 與 personal OAuth · [Decision]

**Decision**：獨立 `antigravity` provider 共用 ACP connection、session、translation、permission，保有自己的 completion 與額度查詢路徑。Agent View、worktree startup、經 Shelf 授權的 delegation prompt 與既有 Telegram bridge 輸入共用同一 ACP session。Telegram 沿用 chat 與 View 授權、personal OAuth 及共用的精簡純文字回覆要求。Autopilot parent／worker 沿用共用 grant、View 身分、準備狀態、指派與回報。

**MCP**：認證後，adapter 在 new／resume／load（含 `/clear` 建立的替代 session）讀取該 App 的自訂 MCP 投影。Shelf 在 exec 內以宿主環境和當前 Project 的變數解析設定，Project 值優先。無效項目與缺少變數的項目會記錄警告並略過。Stdio 使用 ACP 基本格式。HTTP 需要 CLI 宣告支援，沿用 `--process-per-session`。內建 authenticated bridge 保有 `shelf` 名稱，端點不可用時沿用共用 MCP 降級狀態。Main 依既有 Project 和 Agent View context 處理工具權限與資料範圍，adapter 只接受當前 ACP session 的 permission request。[Antigravity ACP 文件](https://antigravity.google/docs/ide/extensions/acp/)

**Skills**：Shelf 在自己的 Gemini profile 寫 discovery manifest，指向現有 per-app enabled-skill projection。Antigravity ACP v1 公布命令名稱、描述與可選輸入提示，呼叫時只送 slash 命令文字。此介面缺少可驗證的 skill 來源識別，也無法將呼叫綁定至指定來源。Antigravity 的原生搜尋可能選到同名 workspace 或 CLI global／shared skill。Shelf 呈現 ACP 公布的原生命令，停用 App Skill 選單項目，並在 adapter 拒絕來源綁定的 invocation，以免把同名命令誤當成已驗證的 App Skill。[ACP slash commands](https://agentclientprotocol.com/protocol/v1/slash-commands) [Customization discovery](https://antigravity.google/docs/customization-discovery/)。

**Runtime**：支援 local macOS Apple Silicon／Intel，依 Electron 與執行器的程序架構選擇同一版 CLI 的 artifact。沿用 runtime-cache 下載與 atomic write；官方 CLI 1.5.21 archive 的 SHA-512、單一 regular entry 與 binary SHA-256 都須符合 pinned 契約。Binary 放在 `~/.shelf/apps/<appId>/antigravity/runtime/<version>/<target>/agy`，啟動前再驗證；沒有 PATH fallback、installer、shell profile 或既有 App 替換。專用 gemini、app-data、log 路徑由 ACP flags 傳入，環境 allowlist 排除 API／ADC／Cloud 設定。Shelf 只寫自己的 personal 設定與無憑證的登入選擇 marker；官方 CLI 自行管理 credential store，Shelf 不讀取或複製 keyring。

**Pinned runtime updates**：ACP 與 print mode 的子程序都以 `AGY_CLI_DISABLE_AUTO_UPDATE=true` 關閉 CLI 自動更新，避免官方 updater 在校驗後替換 Shelf 管理的 binary。既有 runtime 若有雜湊差異，重新連線時由 runtime cache 校驗並重裝 pinned artifact。[官方 CLI troubleshooting](https://antigravity.google/docs/cli/troubleshooting/)

**遠端與 headless**：SSH／Docker／WSL 的 Agent 部署使用目標端 Linux arch/libc 探測，並在對端啟動 dispatcher／exec。glibc 使用 Shelf 下發的 Node，musl 使用目標端的 Node。此部署路徑要求 POSIX 環境。Antigravity 目前在部署前擋住遠端 Connector。官方 CLI 的 1.5.21 manifest 也提供 Linux glibc／musl 與 Windows 的 x64／ARM64 artifact。Debian ARM64 容器的 CLI 能完成 ACP initialize，但全新 profile 的 stdio `authenticate` 回覆無圖形瀏覽器且未提供授權 URL。相同 CLI 的互動式 `agy acp --login` 會顯示 Google 授權 URL，等待使用者貼回授權碼。遠端開放前需在目標端完成真人 personal 登入，驗證同一 Shelf profile 的憑證儲存、獨立 ACP 程序沿用登入，以及對端 session 和 tool endpoint。憑證由 CLI 在目標端管理。[官方 SSH 登入流程](https://antigravity.google/docs/install?tab=cli)

**Auth lifecycle**：未登入的 initialize 不建 session。第一次由登入頁按 Log in 才送 `authenticate({methodId:'oauth-personal'})`；未宣告此方法、失敗、取消或 timeout 都不選其他方法。成功只授權當前 connection，post-login refresh 保留它。認證後，capability probe 共用 session 初始化，優先恢復已保存的 ID，沒有 ID 才建立 session。完成後以權威設定啟用狀態列和輸入；失敗由初始化錯誤與 Retry 處理。Capability probe 不送工作 prompt。新程序依保存的選擇重新指定 personal 方法，由官方 CLI 決定沿用登入或開啟瀏覽器。恢復失敗保留既有 ID。

**Project env**：`agy` 啟動時，以宿主 allowlist 為基底，合併明確設定的 `Project.envPlain`，保留空值與 PATH 前置合併。Shelf 通用保留字、宿主身分與 home、profile、OAuth／API key／ADC／Cloud 設定及程序載入控制從 project map 排除。執行器按 session 保存 project map，重建 CLI 時重套。新版 Project 設定在 main 建立 agent transport 時讀取。[官方 CLI 認證](https://antigravity.google/docs/cli/install/)

**Preferences**：capability 初始化保存 intent；取得 new／resume／load 的 session snapshot 後，首個 prompt 前驗證全部 saved model／effort／nativeMode，逐項套用並確認完整結果。Config option 依 setter 回傳的權威 snapshot 確認；native mode 必須有匹配的 current_mode_update，空 RPC success 不代表完成。不存在的選項／未支援 preference 明確阻擋 prompt，並提供 saved-pref recovery；失敗時可顯示可用選項，但 confirmedPrefs={} 防止 renderer 把預設值覆寫成使用者意圖。既有狀態列 config control 只在 idle 執行；未確認 mutation 由既有 queue barrier 阻擋。

**Ownership and stop**：backend 綁定單一 appId，拒絕另一 appId 共用 profile。Opening 必須完成 initialize；close 使舊 opening 失效。所有 async auth／session／config 接續與事件處理核對所屬 connection，登入另核對 generation；舊操作的 timeout／cleanup 不能關閉新連線。僅尚未建立 session 的成功 post-login refresh 保留連線；既有 session 的 reconnect 退休舊連線並保留恢復 ID。Prompt 停止須回傳 cancelled，end_turn／refusal／timeout 不能當確認成功。停止後關閉舊連線、隔離遲到輸出，下一回合用同一 ID resume／load；無法恢復就失敗，不改 new。這不證明真實 CLI 的背景工具已全部停止；仍須真人驗證。

成功取消也保留 status bar 設定所需的原對話 ID 和工作目錄。設定控制以同一 app profile 沿用 personal 登入選擇，透過 ACP resume／load 恢復對話後套用編輯與其他已保存偏好。此流程不發 prompt。認證失敗會回到 personal 登入頁。恢復失敗會拒絕設定並保留原 ID。取消尚未確認時由 queue 拒絕設定，取消失敗會顯示停止錯誤。

登入頁顯示 local macOS Apple Silicon／Intel。Model 與 effort 選項由認證後的 ACP session 公布。互動式 Worktree Create 透過所選來源 View 讀取 Shelf 每台 host 的 dispatcher TTL cache。ACP 未提供可驗證的帳號 ID，快取範圍限於該 View 當前已認證的 session，重新登入、換 session 或來源 View 後需使用該範圍的公布資料。Effort 另依公布時的 model 查詢。沒有快取選項時使用 provider default。Create 預覽只讀快取，因此不會觸發登入、建立 session 或切換模型。

Child 以執行任務的 session 驗證 Create 選值或自動 Create 的 Settings 預設值，確認後才保存並放行。選項不支援時走既有初始化錯誤與偏好復原流程。Google 將第三方模型限定在指定 client，Shelf 以當前 session 公布的選項為準。[官方 Models and thinking level](https://antigravity.google/docs/ide/extensions/acp/#models-and-thinking-level)

回合內收到的權威 config/mode 更新同時更新待恢復偏好，避免 renderer 已保存 native command 的新選擇、下一回合卻重套舊值。子程序 exit 的同步 abort 也會在新 connect/query 前退休舊 state，不依賴稍後才執行的 closed callback。

Model 可決定 effort 選項：new／restore 與 configure 共用 model → effort → nativeMode 順序。先驗 model，setter 確認後以其完整 snapshot 驗 effort，再驗 mode；最後檢查整組選項與有效值。不能以舊 model 的 effort 清單預先拒絕目標組合。尚未發 setter 的無效設定可回 rejected；一旦嘗試 mutation，後續不支援或未確認仍是 uncertain，不降級、不放行 prompt。此順序以動態 ACP fixture 驗證，官方帳號的實際選項與依賴仍待真人驗收。

**Evidence boundary**：官方 pinned CLI 的 version/help、isolated initialize 已實測；flags 被接受不等於完整 auth/session profile 隔離。ACP auth 方法成功與實際個人帳號、Pro 資格、overage／扣額是不同證據。協定 fixture 與 renderer E2E 不能證明真人登入或計費來源；真人 authenticate、session、prompt、帳號選擇與計費仍須使用者操作驗證。沒有憑空呈現帳號或剩餘額度，也不宣稱避免誤計費已完成。

**Sources**：[官方 ACP](https://antigravity.google/docs/ide/extensions/acp/)、[安裝及驗證](https://antigravity.google/docs/install/)、[darwin arm64 manifest](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_arm64.json)、[darwin amd64 manifest](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_amd64.json)。Pinned URL／hash 見 `src/shared/antigravity.ts`；更新時重新核對官方 manifest 及 runtime 契約。

**Personal plan quota**：ACP `usage_update` 的 used／size 用於對話 context。已登入的 View 就緒與回合結束時，executor 可用 SHA-256 校驗通過的官方 pinned CLI，在暫存工作目錄以宿主 allowlist 執行 `agy -p /usage --output-format json --print-timeout 15s`。外部程序上限為 18 秒。Print mode 沿用 CLI 的既有登入。ACP 專用的 profile flags 不適用於 print mode，Shelf 目前以每個 dispatcher 上的單一 Antigravity 帳號處理額度，尚未驗證 print 帳號與 ACP profile 一致。Shelf 從 Gemini 兩桶顯示 5h／1w 剩餘百分比與有效的重設倒數，略過 epoch 0。查詢失敗及缺值只記錄摘要，不寫入虛構額度。查詢結果沿用 15 分鐘快取和既有 [跨 View 同步](../architecture/agent-dispatch.md#account-quota-across-views)。ACP 提供原生帳號額度時的回檢條件見 [Upstream Watch](../UPSTREAM_WATCH.md)。

## agent-providers#62 — Antigravity `/clear` 替換 ACP session · [Decision]

**Decision**：adapter 在原本已認證的連線執行 `session/new`，保持 View 歷史與 personal 登入。新 session 依 model → effort → nativeMode 的順序確認偏好後才保存 ID 與顯示成功。

**Reason**：清除對話只需要換掉模型的上下文。保留連線可沿用 personal 登入，新 session 仍經相同的 Shelf MCP 與設定初始化路徑。

**Do not change casually because**：開始替換前先保存空 ID，並在當前 backend 忽略外部攜入的舊 restore ID。已排隊的輸入可能仍持有舊 ID。建立或確認偏好失敗時若重新採用該 ID，後續 prompt 會回到使用者已要求捨棄的對話。

<a id="agent-providers63"></a>

## agent-providers#63 — Antigravity ACP 的 MCP 核准邊界 · [Gotcha]

macOS ARM64 的固定版 agy 1.5.21 以 personal OAuth 和 `--process-per-session` 執行 ACP 時，經隔離 profile 與 `--settings` 提供 `permissions.allow: ["mcp(*)"]`，Shelf progress、final、查詢和獨立 HTTP MCP 工具仍觸發 `session/request_permission`。取消核准後，兩個 MCP 端點均未收到工具呼叫。這項結果適用於該版及 ACP 注入的 HTTP MCP。CLI 文件描述該規則，但 ACP 未提供可回讀的 MCP 有效權限。[Antigravity CLI 權限](https://antigravity.google/docs/cli-permissions)

ACP 的 `name` 是工具識別用的資訊欄位，`kind` 是顯示分類。實測 MCP request 與事前 tool update 只有扁平名稱、`kind: "other"` 和呼叫參數等資訊，缺少 MCP 專屬種類及 server 身分。既有探測也發現不同 server／tool 名稱組合可以產生相同的扁平名稱。Shelf 能確認 request 屬於當前 ACP session，這項檢查無法證明工具類別。自動建立的 worker 沿用現有 ACP 核准橋接，等待上游提供可驗證的 MCP 專用授權。[`session/request_permission` 與工具欄位](https://agentclientprotocol.com/protocol/v1/tool-calls) · [Upstream Watch](../UPSTREAM_WATCH.md)

同一固定版的對照也涵蓋只允許 Shelf progress 與 final 的精確工具規則，以及 `mcp(shelf/*)`。兩者仍要求互動核准。在已認證的 Shelf bridge 手動核准一次後，原 parent 能讀回 progress 和一筆 final。這組探測使用真實 agy 與 delegation service，由 harness 取代 Electron main IPC。全程無人值守的跨 provider 驗收條件見 [Upstream Watch](../UPSTREAM_WATCH.md)。

## agent-providers#64 — Codex 回合結束但沒有回覆文字 · [Gotcha]

2026-10-20 兩次無文字的回合在 Codex rollout 的 `task_complete` 都帶有 HTTP 429。舊版 Shelf 忽略 `turn/completed` 的錯誤並回到 idle。`f2b49243` 已修正失敗事件的傳遞，後續同一 thread 的 429 已在 renderer 收件紀錄中確認。現有額度快照有時缺少 `rateLimitReachedType`，單憑用量百分比無法辨識觸發限制的額度桶。

若新版再出現靜默結束，保留實際 runtime 版本、同一 thread／turn 的 rollout 終止紀錄、Shelf debug log 與結束後畫面。依序比對 provider 的 terminal error、wire error、execution idle 與 renderer 的 agent-rx／DROP；renderer 收到 error 只證明事件已送達，畫面或 DOM 才能核對顯示。2026-12-03 兩筆 workspace routing discovery timeout 也有 renderer 收件紀錄，終止錯誤與前述 429 不同。
