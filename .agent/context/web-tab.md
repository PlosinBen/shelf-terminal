---
type: context
title: Web Tab
related:
  - contracts/app-tool-bridge
  - contracts/ipc-channels
  - context/agent-providers
---

# Web Tab

> Web tab（登入 surface）+ agent `web.fetch`：讓 agent 用**使用者已登入的瀏覽器 session** 打公司內網 SSO 服務（Kibana/ArgoCD）。cookie 留在 main，agent 不碰。
> 渲染原語/provider 無感原則見 `agent-providers`；app_tool registry 見 `contracts/app-tool-bridge`。

## web-tab#1 — 網路身分跟 connection 走，不跟 renderer · [Decision]

**Background**：shelf 心智模型 = renderer 是顯示器，每個 tab 是「某 connection」的視圖（terminal=remote pty、agent=remote agent）。新增 web tab 時要決定它的網路出口屬誰。

**Decision**：
- **terminal / agent / web 都是同一 connection 的不同視圖**，共享該 connection 的網路出口。web tab egress 不該因為「畫面在本機渲染」就變成本機網路（否則同一視窗 terminal `curl kibana` 走 remote、web tab 走本機，破壞「terminal 連得到的 web 也連得到」的一致性）。
- **無法消除的拆分**：互動渲染 + 登入一定在本機 Chromium（remote headless 渲染不了 Azure 登入 + MFA）。但使用者感知的「網路」是可達性 + 身分,不是封包從哪張網卡出 → render 本機、egress 看工具邊界,不破壞體感。
- **兩工具 = 兩維度**（agent 怎麼選網路位置）：
  - **MCP `web.fetch`** = egress 永遠本機（main 執行）+ 帶登入 cookie 身分。
  - **bash/curl（agent 原生 tool）** = egress 在 agent-server 所在地（local→本機、remote→遠端）+ 裸的無 session。
  - agent 要哪一側 = 挑哪個工具,無需切換機制。tool description 就是路由邏輯（`WEB_FETCH_DESC`）：暴露**能力語意**（「這條帶你的登入身分」），不是機制（cookie/partition）。

**Do not change casually because**：別把 web tab egress 改成 renderer 本機網路——那會讓「網路」對同視窗不同 tab 意思不同。

**Related**：`src/main/web-session.ts`、`src/agent-server/app-tool-tools.ts`（`WEB_FETCH_DESC`）。

## web-tab#2 — web.fetch gate 在 main `handleAppTool`，不在 `canUseTool` · [Decision]

**Problem**：web.fetch 要 per-origin 授權。第一版把 gate 放在 main 的 agent permission callback（`canUseTool`），重用 `AGENT_PERMISSION_REQUEST` + `DecisionPanel`，但這違反 `agent-execution` 的「wire 只帶渲染原語、renderer 不得 if-this-tool 分支」（DecisionPanel 出現 `if web` 變體、permission payload 帶 web meta），且把 gate 綁進 provider-specific 的 permission 形狀 → Claude（per-tool name）與 Copilot（per-kind）行為分歧。

**Decision**：gate 放在 **`handleAppTool('web.fetch')`**（`src/main/agent/app-tool.ts`）——兩 provider 都經 `callMain('web.fetch')` 匯流到這個**單一 provider-agnostic 窄口**。
- Main 的 Web 授權 broker 保存 `web.fetch` 請求，由請求專案的 owner 經 `shelfApi.authorization.current` 取得指派給自己的確認內容。核准沿用 `WEB_PERMISSION_RESOLVE`。Agent 工具權限由各自的 DecisionPanel 處理。
- **`browser_fetch` 要跳過 provider 層提示**避免雙重提示。**claude**（SDK）`canUseTool` 對 `isWebFetchTool(toolName)` 直接 allow。**copilot 走 ACP 後**：shelf-bridge 工具（含 `browser_fetch`）由 L1 in-process HTTP MCP 暴露、經**通用 ACP permission bridge**（`src/agent-server/providers/acp/permission.ts`），**無 per-tool skip flag**（原 native SDK 的 `defineTool({skipPermission:true})` 已刪）→ ACP 路徑的雙重提示是否需抑制、如何抑制 = **待 field-test 驗證的 open item**。工具命名為 `browser_fetch` 而非 `web_fetch`:Claude SDK 內建了同名 `web_fetch`,外部工具撞名會直接報錯;且語意不同（內建 `web`=匿名抓公網、本工具 `browser`=帶你瀏覽器分頁的登入 session）。
- **連帶解掉三件事**：① Claude/Copilot 一致（gate 不依賴 provider permission 形狀,copilot 也拿到 origin 防偽 popup + grant）;② **bypass 模式自動 gate**（bypass 只讓 provider 跳過 tool 提示,但 tool 仍執行到 handleAppTool → gate 照常,不需 provider 特例）;③ renderer 無 tool 語意分支。
- **projectId 串接**（grant key 要）：`AgentView` opts → `AGENT_INIT` → `createRemoteBackend` → `spawnAgentServer` → `wrapProcess` → app_tool ctx `{projectId}`。**不放 agent SessionInstance**。

**Do not change casually because**：別把 web.fetch 的授權搬回 `canUseTool` / `AGENT_PERMISSION_REQUEST`——那是 provider-specific 且會讓 renderer 重新依工具語意分支。資源層授權就放資源層窄口。

**Related**：`web-tab#3`、`src/main/agent/{app-tool,index,remote}.ts`、`src/main/web-permission.ts`、`src/renderer/components/WebPermissionPrompt.tsx`、`src/agent-server/providers/{claude,copilot}/index.ts`。

## web-tab#3 — per-origin grant 安全模型 · [Decision]

**Problem**：`persist:web` 是**單一共用 cookie jar**(login once、跨 project),又選了**完整可瀏覽 web tab**(會登入各種站)。若 agent `web.fetch` 能無條件騎 jar 打任意 URL,被 prompt injection 後 = 拿著使用者全套 web 身分的代理人(以你身分讀/POST/打 admin)。

**Decision**：
- **預設 deny + 每 origin 提示**；`allow once`（不留記錄）/ `allow always`（寫進 grant whitelist,until revoked）。`deny` 丟錯給 agent。
- **grant key = `(projectId, origin)`**，**per-project**（least privilege）。session/cookie 是全域（網路身分,你登一次）、grant 是 per-project（把身分**逐一委派**給某 project 的 agent）——這個不對稱是對的：被注入的 agent 只能濫用**自己 project 授權過的** origin。grant 存 `projects/<id>/web-grants.json`（`src/main/web-grants.ts`）。
- **origin 防偽（最易漏）**：grant key 與提示顯示都用 **`new URL()` 權威解析的完整 origin `scheme://host[:port]`**（`parseHttpOrigin`,`src/main/web-session-helpers.ts`）——它剝掉 userinfo（`https://kibana.corp@evil.com`→`evil.com`）、IDN 轉 punycode。**永遠不顯示 agent 給的原字串**；grant key 用完整 host 不用 registrable domain（後者會讓 `kibana.corp.com` 連帶放行 `argocd.corp.com`）。tldts 的 registrable domain **僅供顯示** highlight。
- **session 清單 / grant whitelist UI** 在 Settings → Web（`WebSettingsTab.tsx`）:列已登入站(可刪/登出)、grant 按 project 分組(可 revoke)。session 清單是 hygiene **不是** access control——access 邊界是上面的 permission gate。
- 刪除站點的 cookie 前會確認共用 session 的登出範圍。撤銷 grant 立即停止該專案對該 origin 的持久授權，下次請求仍可透過既有提示重新授權。兩項操作皆立即生效，Settings 的 Save 與 Cancel 只處理設定草稿。
- **不做過期啟發式**：`web.fetch` 回**原始 `{status, headers, body}`**,不解讀「是否過期/未登入」（沒登入在 wire 上無可靠訊號:401/400/302/200+登入頁各家不同,硬猜會誤判）。結果交 agent/使用者判斷（`WEB_FETCH_DESC` 引導 LLM 看回應判斷）。`redirect:'manual'` 不跟隨**保留**（安全:granted origin 不把 cookie 帶去 redirect 目標;3xx 原樣回 status+Location）。

**Do not change casually because**：
- 別把 grant key 放寬成 registrable domain 或全域跨 project（破壞 least privilege / 防偽）。
- 別在 renderer 重建「事前 allowlist」取代 permission gate——session 清單只能事後刪,擋不住 agent 在你刪之前已用過。
- 別加回過期啟發式 / 自動開登入頁——不可靠判斷觸發 UI 副作用是過度設計。

**Related**：`web-tab#2`、`web-tab#4`、`src/main/web-{grants,session,session-helpers}.ts`、`src/renderer/components/settings/WebSettingsTab.tsx`。

## web-tab#4 — webview hardening（全在 main） · [Decision]

**Problem**：web tab 嵌入**不受信任的任意網頁**且共用敏感 cookie jar → 當敵意沙箱頁處理。renderer 不能被信任去 harden 自己。

**Decision**（`src/main/web-session-harden.ts`,startup 經 `app.on('web-contents-created')` 單一全域 hook,涵蓋所有視窗含 macOS reactivate）：
- **強制安全 webPreferences**（`will-attach-webview`）：刪 `preload`、`nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`——即使 `<webview>` 屬性被誤設也覆寫。web 內容絕不能拿到 `shelfApi` preload 或 Node。
- **彈窗/新視窗全 deny**（`setWindowOpenHandler`）。popup-OAuth 之後要再對已知 IdP origin 加白名單;v1 全擋。
- **一般 Web guest 導航限 HTTP(S)**（`will-navigate`/`will-redirect` + `parseHttpOrigin`）。首次掛載另接受 `about:blank`。文件另依 `web-tab#12` 核發 session。
- **裝置權限全 deny**（`setPermissionRequestHandler` + `setPermissionCheckHandler`）、**下載全擋**（`will-download`）。
- **不削弱既有防線**：憑證保持預設拒絕無效（**不加** `certificate-error` handler）、`webSecurity` on。

**Do not change casually because**：hardening 是輔助;主防線是 `web-tab#3` 的 permission gate。但別在 webview 開 nodeIntegration / 設 preload / 盲信憑證。

**Related**：`src/main/{web-session-harden,index}.ts`（`webviewTag:true` + wiring）、`WebTabView.tsx`。

## web-tab#5 — web-permission 的本機授權與逾時 · [Decision]

`web.fetch` 等待使用者核准。主程序自建立請求起算五分鐘，並在逾時、來源 tab 關閉、停止或 transport 換代時拒絕待處理請求。Renderer 訂閱快照更新，逾時後浮層與清單同步移除。

**Related**：`src/main/web-permission.ts`、`WebPermissionPrompt.tsx`。

## web-tab#6 — cookie jar：必 `useSessionCookies`，但不主動延長 session 壽命 · [Decision + Gotcha]

**Gotcha（必修）**：`browser_fetch`（main `webFetch`，`src/main/web-session.ts`）的 `net.request` **一定要 `useSessionCookies: true`**。Electron 的 `net.request` 預設**不送 session cookie**——少了它,即使使用者在 web 分頁登入了,每個 authed request 仍回 401（实测 Kibana `/api/spaces/space` 401→200 就差這個）。這就是 `browser_fetch`（騎登入身分）相對內建 `web_fetch`（匿名）的全部意義。

**持久化現況**：`persist:web` 是持久化 partition，**有 `Max-Age`/`Expires` 的 cookie 會自動跨 app 重啟存活**（Chromium 還原），完全免 code。**但 session cookie（無 expiry，如 Kibana 的 `sid`）Chromium 啟動時不載回** → 那類服務的登入態不跨重啟,使用者要重新登入。

**Decision（刻意不做）**：**不**實作「跨重啟還原 session cookie」。服務把 cookie 設成 session（關閉即失效）是它**刻意的安全意圖**;我們主動把它撐過重啟 = 替使用者延長別人設計的短命 session = 越權。尊重來源服務的生命週期,讓使用者重新登入即可。用 persistent cookie 的服務本來就跨重啟存活,不受影響。

**Do not change casually because**：別為了「方便」加回 session-cookie 還原機制——那是越權延長敏感 session,不是 bug。`useSessionCookies` 則相反,是必要的、不可拿掉。

## web-tab#7 — default tab 可指定 web kind（連線時自動開 web 分頁） · [Decision]

**Background**：`defaultTabs`（project config）原本只開 terminal。要讓 project 連線時自動帶起常用的 web 分頁（如 Kibana）。

**Decision**：專案的啟動 tab 可以是 Terminal、Agent 或 Web。舊資料沒有 kind 時使用 Terminal；Web 的 url 可省略。
- **持久化形狀刻意 disjoint**：terminal template 帶 `cmd`、**不寫 `kind`**（與既有 config byte-identical，零 migration）；web template 帶 `kind:'web'` + optional `url`、**永不帶 `cmd`**（`ProjectEditPanel.handleSave` 正規化）。
- **連線開 tab**：依 defaultTabs 順序開啟，Agent 由 provider 與保存的 sessionId 識別，Web 使用該列的 URL。
- **分頁標題**：未命名的 Web 分頁在完整導航時先顯示 URL 的 host，無 host 時顯示 `Web`。一般網頁透過 `page-title-updated` 提供標題，去除首尾空白後採用，略過空字串及 `about:blank`。`did-navigate-in-page` 只更新 URL，因為 fragment 或 SPA 導航可能沿用同一標題而不再發出標題事件。
- **label pin**：具名啟動分頁、手動重新命名的分頁及獨立文件預覽透過 `labelPinned` 保留名稱。文件 guest 沿用檔名，標題事件只在一般 Web guest 訂閱。
- **UI**：ProjectEditPanel 提供 Add Terminal、Add Agent、Add Web；各列分別設定 command、provider 或 URL。

**Do not change casually because**：別給 terminal template 補寫 `kind:'terminal'`（會讓所有舊 config 無謂 churn）；kind 缺省即 terminal 是刻意的 back-compat 契約。

**Related**：`src/shared/types.ts`（`TabTemplate`）、`src/renderer/store.ts`（`addTab` url/labelPinned）、`src/renderer/App.tsx`（連線分流）、`src/renderer/components/ProjectEditPanel.tsx`。

## web-tab#8 — `browser_open`：agent 開登入分頁，每次確認、絕不記住 · [Decision]

**Problem**：`browser_fetch` 騎 `persist:web` cookie jar，但目標服務沒登入時只能回登入頁/401。原本 agent 只能用文字叫使用者「自己開 web 分頁貼上 URL 登入」——手動 copy-paste 摩擦。

**Decision**：新增 shelf 內建 MCP 工具 **`browser_open`**（`mcp__shelf__browser_open`，`browser_fetch` 的姊妹，同一 in-process `shelf` server；bridge op `web.open`）。agent 撞登入牆時 call `browser_open(url)` → 彈確認 → 核可後開一個**可見 web 分頁**導到 `url` 讓使用者當場登入 → 使用者登入完，agent retry `browser_fetch`。cookie 共用（`persist:web`）本來就是自動的，這工具**只補「agent 主動開分頁」這一步**。
- **權限 = 每次確認、阻塞、絕不記住**（使用者硬需求「每次都問、不可能背景開 N 個窗」）：**不**重用既有兩個 prompt——tool-perm 有「Allow for session」、web-perm 有「Always allow this origin」+ 寫 `web-grants.json`，兩者都讓「核可一次」之後能**背景**開。所以 `browser_open` 有**自己的 popup（`BrowserOpenPrompt.tsx`），只有 Open / Deny**，無記住選項、無持久化 grant。阻塞 + 每次要人點 → agent 到不了第 2 個 `browser_open` 直到第 1 個 resolve → 「一次爆開 N 窗」結構上不可能，不需額外 rate-limit。
- **沿用 `browser_fetch` 的自帶 gate 模式**（web-tab#2）：claude `canUseTool` 對 `isBrowserOpenTool` 直接 allow 跳過 tool 提示；copilot（ACP）的 `browser_open` 由 L1 HTTP MCP 暴露、走通用 ACP permission bridge（無 per-tool skip flag，原 native SDK `skipPermission:true` 已刪），ACP 路徑是否雙重提示待 field-test。真 gate 在 main `handleAppTool('web.open')` → `requestBrowserOpen`（`src/main/browser-open.ts`，由 app 授權 broker 管理，回覆走 `web:browser-open-resolve`）。bypass 模式照樣 gate（tool 仍執行到 handleAppTool）。
- **optional `reason` 顯示在 popup**：popup **蓋住 agent view**，agent 在 chat 裡解釋「為什麼要開這頁」使用者當下看不到 → 在資訊缺失下做決定。所以 `browser_open(url, reason?)` 把 agent 的說明帶進 popup 顯示（引號標示是 agent 的話）。`reason` 是**非權威**字串（跟 raw URL 一樣，main 端 trim + 截 300 字），只當 context，**不取代**防偽解析的 origin 顯示。
- **deny 要 fail-loud**：tool 回錯（`browser_open denied by user for <origin>`），agent 才知道別 retry。
- **開在 agent 的 project**（`ctx.projectId`，跟 web.fetch grant key 同源）：核可後 main 送 `web:open-tab` → `App.tsx` 用 `projectId` 解出 projectIndex → `addTab('web', url)`（`addTab` 自動 activate，登入頁直接在眼前）。
- **不做**：登入完成偵測（agent 只叫使用者登入、等下一則訊息再 retry）、複用既有 web 分頁（每次核可開新分頁，反正有人為 gate 擋著）、通用瀏覽器控制。都是 YAGNI，等真痛點再說。

**Do not change casually because**：別給 `browser_open` 加「記住/always」選項或複用 web-perm/tool-perm 的 prompt——那正是使用者要避免的「核可一次就能背景開」。登入者須在本機視窗完成互動。

**Related**：`web-tab#2`、`src/main/browser-open.ts`、`src/main/agent/app-tool.ts`（`web.open`）、`src/renderer/components/BrowserOpenPrompt.tsx`、`src/renderer/App.tsx`（`onOpenTab`）、`src/agent-server/{app-tool-tools.ts,providers/{claude,copilot,fake}/index.ts}`、`contracts/app-tool-bridge`（`web.open`）。

## web-tab#9 — webview `src` 在 mount 凍結，navigation 由 webview 自持（不回授） · [Gotcha]

**Gotcha（會壞 SSO）**：`<webview src>` **只能綁 mount 當下的初始 URL**，**不可**綁到會變動的 `tab.url`。`WebTabView` 的 `did-navigate` 會把當前 URL 寫回 store（`setWebTabUrl` → `tab.url`），而 `App.tsx` 又把 `tab.url` 當 `initialUrl` 傳回 → 若 `src` 綁 `initialUrl`，就形成**回授迴圈**：每次導航 → 改 `tab.url` → React 重寫 `src` 屬性 → webview 以**全新 top-level GET 重導**，打斷正在進行的 redirect（畫面看到 `ERR_ABORTED (-3)` loop），並在 SAML **POST binding** 時把參數在 body 的請求降級成裸 GET → Azure 回 `AADSTS750054`（Redirect binding 缺 `SAMLRequest` query param）。一般瀏覽器沒有這條「網址列寫回 → 重新導航」迴圈，所以只在本 app 重現（ArgoCD/Azure SSO 實測）。

**現況**：`src={initialSrc}`（`useRef(initialUrl || 'about:blank').current`，mount 凍結）。webview 之後**自持導航** —— server redirect 由 webview 內部跟隨、使用者輸入走 `go()` 的 `loadURL()`。`tab.url` 純粹是**顯示（網址列 / tab label）+ 持久化（跨重啟還原起始頁）**，**不回饋**成導航來源。`browser_open` 開登入頁是 `addTab('web', url)` 開**新分頁**（mount 帶 initialUrl），不靠改既有 `tab.url` 導航，故不受影響。

**Do not change casually because**：別把 `src` 改回綁 `initialUrl` / `tab.url`「讓外部能導航既有分頁」——那正是回授迴圈的成因，會打斷所有 redirect 鏈（SSO 首當其衝）。要程式化導航既有 webview 就呼叫 `loadURL()`，不要動 `src`。

**Related**：`src/renderer/components/WebTabView.tsx`、`src/renderer/App.tsx`（`initialUrl={tab.url}`）、`src/renderer/store.ts`（`setWebTabUrl`）、`e2e/webview-src-freeze.spec.ts`。

## web-tab#10 — `+` menu 用「本專案已授權 origin」當快速重登入捷徑 · [Decision]

**Problem**：內網服務的 session cookie 不跨重啟（web-tab#6），使用者常要重新登入 —— 現在得自己找 domain → 複製 → `+ Web`（空白分頁）→ 貼上 → Enter。摩擦在「重開一個已知內網服務去登入」。

**Decision**：`+` tab menu 的 Web 區塊，在空白「Web」下方列出**本專案 `web.fetch` 已授權的 origin**（`web-grants.json`）。每項會開啟導向該 origin 的 Web 分頁。選單直接顯示 Site name，未命名時顯示 `Web (https://…)`，hover 顯示完整 origin。
- **來源 = grants，不是 default web tabs / sessions**：grants 剛好就是「這 project 在用的內網服務」且**零設定**（agent 用過就有）、**不 auto-open**（正好符合「要用才開」的重登入情境）。default web tabs 會在連線時強制 auto-open、sessions 會混入 google/github 雜訊且 session expire 時正好不在清單裡（重登入當下最沒用）。
- **嚴格 per-project**：讀 `listGrants()`（`WEB_LIST_GRANTS`，回 `WebGrantsByProject`）後**只取 `[activeProjectId]`**，**絕不**攤平成跨 app 全域清單 —— 對齊 grant 的 per-project least-privilege（web-tab#3），A 專案授權的 origin 不出現在 B 專案的選單。
- **開選單時即時抓 grants 與 Site names**。Settings → Web 列出所有專案授權 origin 及已儲存名稱的聯集；同一 origin 的名稱共用，Agent web access 中每個專案列同時顯示名稱與完整 origin。名稱只用於 Settings → Web 和 `+` 選單。Web 分頁標題仍由既有的分頁流程決定。
- **read-only 複用**：只是把 grant 清單當**便利捷徑**顯示，**不改動存取控制語意** —— 不新增/移除 grant、不放寬 gate。grant 仍是 access control 的 source of truth（web-tab#3），這裡只多一個唯讀 consumer。

**Do not change casually because**：別把來源改成 `listAllGrants()` 全域攤平（會跨專案洩漏授權清單、破壞 per-project 界線）；別因為「順便」就在這裡加開/改 grant（存取控制只在 permission gate 動）。

**Related**：`web-tab#3`、`web-tab#6`、`src/renderer/components/TabBar.tsx`（`openAddMenu` + web-origin 捷徑）、`src/renderer/App.tsx`（`NEW_WEB_TAB` 帶 url）、`src/main/web-grants.ts`（`listGrants`）、`e2e/web-quicklinks.spec.ts`。

## web-tab#11 — Browser gate 先 focus 來源 project，再顯示 attribution · [Decision]

Web 授權攜帶可信的來源專案與 runtime tab。Main 核對實際聚焦視窗與來源 pane。前景請求交原視窗呈現。背景請求進待處理清單，保留使用者正在輸入的內容和焦點。來源不明時由使用者主動展開。展開前重驗請求、期限與 owner。確認內容顯示 Sidebar 的專案或 worktree 標籤。

`browser_open` 核准後，`WEB_OPEN_TAB` 經專案所有權路徑送往目前的 renderer，移交期間依 READY 規則緩衝。App 授權摘要與選項的範圍見 [IPC Channels](../contracts/ipc-channels.md#app-authorization-shelfapiauthorization)。

兩種 popup 都以 request ID 區分同一佇列中的選擇面板。換筆後，WebPermission 反白 Allow once，BrowserOpen 反白 Open。鍵盤確認需要一次新的 Enter 按鍵，避免持續按住 Enter 時送出下一筆。

**Do not change casually because**：Deny/Cancel 後刻意停在來源 project，不維護「返回先前 project」stack；自動還原會在並行 request 與手動切換間製造 navigation race。不要在來源未知時靜默沿用 active project。

**Related**：`web-tab#2`、`web-tab#8`、`contracts/ipc-channels` 的 web request metadata。

## web-tab#12 — 文件使用獨立 session · [Decision]

HTML 需要執行自己的 JavaScript，也需要保留相對資源的位置。Main 以一次性 partition grant 掛載文件 guest，並只在該 session 登記文件協定。文件 guest 關閉時撤銷協定與清理 storage，未掛載的 grant 在 30 秒後失效。遠端資源維持與主文件相同的來源 connector，每個文件 session 最多同時讀取四筆，以保留 SSH channel 容量。

文件協定的 handler 負責限制資源讀取範圍。`file:` 會跳過這個 handler，`persist:web` 則是帶有本機瀏覽器登入態的 session。將文件協定限定在隔離 session，可避免將專案檔案的讀取能力暴露給登入中的網站。

Shelf 產生的 Markdown 預覽在文件根元素設定白底與深色文字，讓透明 guest 的左右留白與短文下方也有白底。HTML 沿用原始文件的樣式。

Markdown 閱讀把手由 main 在文件 guest 的 Markdown DOM 就緒後，於隔離執行環境安裝。把手只操作文件的排版，Markdown CSP 維持 `script-src 'none'`。寬度僅存在目前文件的 DOM，隱藏分頁時保留，導航、重新載入或關閉分頁時重設。

**Related**：`src/main/local-document-web.ts`、[Link Open contract](../contracts/external-url-intent.md#open-a-document-in-a-web-tab)。

## web-tab#13 — 普通刷新依按鍵焦點路由 · [Decision]

macOS Cmd+R 與 Windows/Linux Ctrl+R 在 guest 的 `before-input-event` 由收到按鍵的 webContents 消費並執行普通 reload。網址列收到同一快捷鍵時，使用該 Web tab 的工具列 Reload 路徑重新整理已載入的頁面。

Shelf host 將普通刷新交給 DOM 派送。Preload 在 capture 階段讀取按鍵目標，讓網址列自行處理，並為其他目標請求原生確認。這樣焦點切換與按鍵共用同一份 DOM 狀態。F5 與帶額外修飾鍵的 Shelf 刷新沿用 main 的 guard。

App menu 不定義 reload 或 forceReload accelerator，讓上述事件路徑負責刷新與確認。

**Related**：`src/main/index.ts`、`src/main/preload.ts`、`src/renderer/components/WebTabView.tsx`、[Reload confirmation IPC](../contracts/ipc-channels.md#reload-confirmation)。

## web-tab#14 — 遠端專案的本機 Web 分頁顯示 Local · [Decision]

專案的 View 預設與專案同環境。一般 HTTP(S) 分頁與 `browser_fetch` 使用 Shelf 主機網路和 `persist:web` 登入態。從遠端專案開啟一般網頁時，網址列旁顯示 `Local` 並說明本機網路與登入態。遠端專案內若承載本機文件分頁，`Local` 的提示文字說明文件存於本機。同環境的 Web 分頁與純文字浮層省略來源標記。


## web-tab#15 — Browser download

下載屬於用戶的瀏覽器身分與 Agent 環境之間的資料傳送。沿用 `persist:web`、`WebPermissionPrompt` 與五分鐘授權期限。下載確認顯示發起專案、canonical origin 與儲存環境。Allow once 僅授權當次。Always allow 綁定專案、origin、連線及工作目錄，與既有網頁讀寫授權分開保存。Settings → Web 的 Agent web access 可撤銷單筆下載授權。一般 Web 分頁的 `will-download` 仍封鎖 Chromium 下載。

Main 從 Agent transport 取得 runtime 和 cwd，並和即時 Project 設定核對。Worker 使用自己工作樹的 cwd。下載寫入使用原本核准的 Connector。Docker 綁定 container ID，本機核對實際目錄身分。關閉 Agent、停止執行或切換目的地會取消待確認的要求或中止接收。HTTP 回應完成後再檢查目的地與持久授權，使用附件命名和清理，先暫存完整內容再由目的端發布。固定的暫存目錄拒絕符號連結，發布拒絕覆寫同名目的檔。

HTTP 只跟一個直接 GET，收到 3xx 即失敗。Main 依實際讀入的 bytes 限制 25 MiB。服務若以 HTTP 200 回傳登入頁，下載結果仍是該次 HTTP 回應的檔案。Agent 可依 MIME type 和預期格式判斷是否需要請使用者先登入。
