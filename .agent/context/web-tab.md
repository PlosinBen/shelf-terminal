---
type: context
title: Web Tab
related:
  - contracts/app-tool-bridge
  - contracts/ipc-channels
  - context/agent-providers
  - context/pm-agent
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

**Related**：`src/main/web-session.ts`、`agent-server/app-tool-tools.ts`（`WEB_FETCH_DESC`）。

## web-tab#2 — web.fetch gate 在 main `handleAppTool`，不在 `canUseTool` · [Decision]

**Problem**：web.fetch 要 per-origin 授權。第一版把 gate 放在 main 的 agent permission callback（`canUseTool`），重用 `AGENT_PERMISSION_REQUEST` + `DecisionPanel`，但這違反 `agent-execution` 的「wire 只帶渲染原語、renderer 不得 if-this-tool 分支」（DecisionPanel 出現 `if web` 變體、permission payload 帶 web meta），且把 gate 綁進 provider-specific 的 permission 形狀 → Claude（per-tool name）與 Copilot（per-kind）行為分歧。

**Decision**：gate 放在 **`handleAppTool('web.fetch')`**（`src/main/agent/app-tool.ts`）——兩 provider 都經 `callMain('web.fetch')` 匯流到這個**單一 provider-agnostic 窄口**。
- permission 走**自有的 web-permission channel**（`src/main/web-permission.ts`：`requestWebPermission(meta)` → `WEB_PERMISSION_REQUEST` IPC → renderer app 層全域 popup `WebPermissionPrompt.tsx` → `WEB_PERMISSION_RESOLVE`）。跟 agent timeline / DecisionPanel **完全脫鉤**（重用 `SelectionPanel` 純元件,但不走 agent permission plumbing）。
- **`browser_fetch` 要跳過 provider 層提示**避免雙重提示。**claude**（SDK）`canUseTool` 對 `isWebFetchTool(toolName)` 直接 allow。**copilot 走 ACP 後**：shelf-bridge 工具（含 `browser_fetch`）由 L1 in-process HTTP MCP 暴露、經**通用 ACP permission bridge**（`agent-server/providers/acp/permission.ts`），**無 per-tool skip flag**（原 native SDK 的 `defineTool({skipPermission:true})` 已刪）→ ACP 路徑的雙重提示是否需抑制、如何抑制 = **待 field-test 驗證的 open item**。工具命名為 `browser_fetch` 而非 `web_fetch`:Claude SDK 內建了同名 `web_fetch`,外部工具撞名會直接報錯;且語意不同（內建 `web`=匿名抓公網、本工具 `browser`=帶你瀏覽器分頁的登入 session）。
- **連帶解掉三件事**：① Claude/Copilot 一致（gate 不依賴 provider permission 形狀,copilot 也拿到 origin 防偽 popup + grant）;② **bypass 模式自動 gate**（bypass 只讓 provider 跳過 tool 提示,但 tool 仍執行到 handleAppTool → gate 照常,不需 provider 特例）;③ renderer 無 tool 語意分支。
- **projectId 串接**（grant key 要）：`AgentView` opts → `AGENT_INIT` → `createRemoteBackend` → `spawnAgentServer` → `wrapProcess` → app_tool ctx `{projectId}`。**不放 agent SessionInstance**。

**Do not change casually because**：別把 web.fetch 的授權搬回 `canUseTool` / `AGENT_PERMISSION_REQUEST`——那是 provider-specific 且會讓 renderer 重新依工具語意分支。資源層授權就放資源層窄口。

**Related**：`web-tab#3`、`src/main/agent/{app-tool,index,remote}.ts`、`src/main/web-permission.ts`、`src/renderer/components/WebPermissionPrompt.tsx`、`agent-server/providers/{claude,copilot}/index.ts`。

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

## web-tab#5 — web-permission 的 away 路由 + timeout backstop · [Decision]

**Problem**：`web.fetch` 的 permission popup 是阻塞的（bridge tool await）。使用者不在時若無人答 → agent turn 永久 hang。原則:所有 popup 在 away 都該轉 Telegram。

**Decision**（`src/main/web-permission.ts`）：delivery 是 **pending request 的屬性,不是出生時 one-shot**。
- 永遠開桌面 popup;**Away 時同時送 Telegram inline button**;**Away 中途開啟也補送**（訂閱 `onAwayModeChange`,`src/main/pm/away-mode.ts`）。
- **single resolver, first-answer-wins**：任一 channel 先答即贏,另一邊撤回（桌面發 `WEB_PERMISSION_CLOSE` 關 popup、Telegram editMessageReplyMarkup 清空）。
- **timeout backstop**：5 分鐘無人答 → fail-closed deny（loud log），不永久 wedge。
- Telegram 端用**通用 `sendInteractivePrompt(text, options, onAnswer)` + `cancelInteractivePrompt`**（`src/main/pm/telegram.ts`,callback_data `ip:<promptId>:<value>`）——非 web 專屬,為未來 agent permission/picker 共用同一 transport 鋪路。

**Open**：完整共用 prompt 路由層（把既有 agent permission/picker 也接上 `sendInteractivePrompt`）尚未做——目前只 web-permission 用,agent permission 仍是 telegram notify-only fallback（見 `pm-agent`）。transport 已備妥,只差接過去。

**Related**：`src/main/{web-permission,pm/telegram,pm/away-mode}.ts`、`WebPermissionPrompt.tsx`。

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
- **label pin**：`addTab` 對**有具名的 web tab** 設 `labelPinned`（使用者在 default tab 取的名字不被導航的 host 蓋掉）；手動 `+ Web`（無名）仍跟 host 走。
- **UI**：ProjectEditPanel 提供 Add Terminal、Add Agent、Add Web；各列分別設定 command、provider 或 URL。

**Do not change casually because**：別給 terminal template 補寫 `kind:'terminal'`（會讓所有舊 config 無謂 churn）；kind 缺省即 terminal 是刻意的 back-compat 契約。

**Related**：`src/shared/types.ts`（`TabTemplate`）、`src/renderer/store.ts`（`addTab` url/labelPinned）、`src/renderer/App.tsx`（連線分流）、`src/renderer/components/ProjectEditPanel.tsx`。

## web-tab#8 — `browser_open`：agent 開登入分頁，每次確認、絕不記住 · [Decision]

**Problem**：`browser_fetch` 騎 `persist:web` cookie jar，但目標服務沒登入時只能回登入頁/401。原本 agent 只能用文字叫使用者「自己開 web 分頁貼上 URL 登入」——手動 copy-paste 摩擦。

**Decision**：新增 shelf 內建 MCP 工具 **`browser_open`**（`mcp__shelf__browser_open`，`browser_fetch` 的姊妹，同一 in-process `shelf` server；bridge op `web.open`）。agent 撞登入牆時 call `browser_open(url)` → 彈確認 → 核可後開一個**可見 web 分頁**導到 `url` 讓使用者當場登入 → 使用者登入完，agent retry `browser_fetch`。cookie 共用（`persist:web`）本來就是自動的，這工具**只補「agent 主動開分頁」這一步**。
- **權限 = 每次確認、阻塞、絕不記住**（使用者硬需求「每次都問、不可能背景開 N 個窗」）：**不**重用既有兩個 prompt——tool-perm 有「Allow for session」、web-perm 有「Always allow this origin」+ 寫 `web-grants.json`，兩者都讓「核可一次」之後能**背景**開。所以 `browser_open` 有**自己的 popup（`BrowserOpenPrompt.tsx`），只有 Open / Deny**，無記住選項、無持久化 grant。阻塞 + 每次要人點 → agent 到不了第 2 個 `browser_open` 直到第 1 個 resolve → 「一次爆開 N 窗」結構上不可能，不需額外 rate-limit。
- **沿用 `browser_fetch` 的自帶 gate 模式**（web-tab#2）：claude `canUseTool` 對 `isBrowserOpenTool` 直接 allow 跳過 tool 提示；copilot（ACP）的 `browser_open` 由 L1 HTTP MCP 暴露、走通用 ACP permission bridge（無 per-tool skip flag，原 native SDK `skipPermission:true` 已刪），ACP 路徑是否雙重提示待 field-test。真 gate 在 main `handleAppTool('web.open')` → `requestBrowserOpen`（`src/main/browser-open.ts`，自有 `web:browser-open-request/-resolve/-close` IPC，跟 agent timeline 脫鉤）。bypass 模式照樣 gate（tool 仍執行到 handleAppTool）。
- **無 Telegram / away 路由**（跟 web-permission 的 web-tab#5 不同）：登入必須人在鍵盤前，away 使用者無法登入。桌面 popup only + 5 分鐘 timeout → fail-closed deny（backstop）。
- **optional `reason` 顯示在 popup**：popup **蓋住 agent view**，agent 在 chat 裡解釋「為什麼要開這頁」使用者當下看不到 → 在資訊缺失下做決定。所以 `browser_open(url, reason?)` 把 agent 的說明帶進 popup 顯示（引號標示是 agent 的話）。`reason` 是**非權威**字串（跟 raw URL 一樣，main 端 trim + 截 300 字），只當 context，**不取代**防偽解析的 origin 顯示。
- **deny 要 fail-loud**：tool 回錯（`browser_open denied by user for <origin>`），agent 才知道別 retry。
- **開在 agent 的 project**（`ctx.projectId`，跟 web.fetch grant key 同源）：核可後 main 送 `web:open-tab` → `App.tsx` 用 `projectId` 解出 projectIndex → `addTab('web', url)`（`addTab` 自動 activate，登入頁直接在眼前）。
- **不做**：登入完成偵測（agent 只叫使用者登入、等下一則訊息再 retry）、複用既有 web 分頁（每次核可開新分頁，反正有人為 gate 擋著）、通用瀏覽器控制。都是 YAGNI，等真痛點再說。

**Do not change casually because**：別給 `browser_open` 加「記住/always」選項或複用 web-perm/tool-perm 的 prompt——那正是使用者要避免的「核可一次就能背景開」。別加 Telegram 路由（登入本質要人在場）。

**Related**：`web-tab#2`、`src/main/browser-open.ts`、`src/main/agent/app-tool.ts`（`web.open`）、`src/renderer/components/BrowserOpenPrompt.tsx`、`src/renderer/App.tsx`（`onOpenTab`）、`agent-server/{app-tool-tools.ts,providers/{claude,copilot,fake}/index.ts}`、`contracts/app-tool-bridge`（`web.open`）。

## web-tab#9 — webview `src` 在 mount 凍結，navigation 由 webview 自持（不回授） · [Gotcha]

**Gotcha（會壞 SSO）**：`<webview src>` **只能綁 mount 當下的初始 URL**，**不可**綁到會變動的 `tab.url`。`WebTabView` 的 `did-navigate` 會把當前 URL 寫回 store（`setWebTabUrl` → `tab.url`），而 `App.tsx` 又把 `tab.url` 當 `initialUrl` 傳回 → 若 `src` 綁 `initialUrl`，就形成**回授迴圈**：每次導航 → 改 `tab.url` → React 重寫 `src` 屬性 → webview 以**全新 top-level GET 重導**，打斷正在進行的 redirect（畫面看到 `ERR_ABORTED (-3)` loop），並在 SAML **POST binding** 時把參數在 body 的請求降級成裸 GET → Azure 回 `AADSTS750054`（Redirect binding 缺 `SAMLRequest` query param）。一般瀏覽器沒有這條「網址列寫回 → 重新導航」迴圈，所以只在本 app 重現（ArgoCD/Azure SSO 實測）。

**現況**：`src={initialSrc}`（`useRef(initialUrl || 'about:blank').current`，mount 凍結）。webview 之後**自持導航** —— server redirect 由 webview 內部跟隨、使用者輸入走 `go()` 的 `loadURL()`。`tab.url` 純粹是**顯示（網址列 / tab label）+ 持久化（跨重啟還原起始頁）**，**不回饋**成導航來源。`browser_open` 開登入頁是 `addTab('web', url)` 開**新分頁**（mount 帶 initialUrl），不靠改既有 `tab.url` 導航，故不受影響。

**Do not change casually because**：別把 `src` 改回綁 `initialUrl` / `tab.url`「讓外部能導航既有分頁」——那正是回授迴圈的成因，會打斷所有 redirect 鏈（SSO 首當其衝）。要程式化導航既有 webview 就呼叫 `loadURL()`，不要動 `src`。

**Related**：`src/renderer/components/WebTabView.tsx`、`src/renderer/App.tsx`（`initialUrl={tab.url}`）、`src/renderer/store.ts`（`setWebTabUrl`）、`e2e/webview-src-freeze.spec.ts`。

## web-tab#10 — `+` menu 用「本專案已授權 origin」當快速重登入捷徑 · [Decision]

**Problem**：內網服務的 session cookie 不跨重啟（web-tab#6），使用者常要重新登入 —— 現在得自己找 domain → 複製 → `+ Web`（空白分頁）→ 貼上 → Enter。摩擦在「重開一個已知內網服務去登入」。

**Decision**：`+` tab menu 的 Web 區塊，在空白「Web」下方列出**本專案 `web.fetch` 已授權的 origin**（`web-grants.json`），每個 = 一鍵開一個導到該 origin 的 web 分頁（`Web (https://…)`）。
- **來源 = grants，不是 default web tabs / sessions**：grants 剛好就是「這 project 在用的內網服務」且**零設定**（agent 用過就有）、**不 auto-open**（正好符合「要用才開」的重登入情境）。default web tabs 會在連線時強制 auto-open、sessions 會混入 google/github 雜訊且 session expire 時正好不在清單裡（重登入當下最沒用）。
- **嚴格 per-project**：讀 `listGrants()`（`WEB_LIST_GRANTS`，回 `WebGrantsByProject`）後**只取 `[activeProjectId]`**，**絕不**攤平成跨 app 全域清單 —— 對齊 grant 的 per-project least-privilege（web-tab#3），A 專案授權的 origin 不出現在 B 專案的選單。
- **開選單時即時抓**（grants 會因使用者核可 web.fetch 而 out-of-band 變動），不快取。
- **read-only 複用**：只是把 grant 清單當**便利捷徑**顯示，**不改動存取控制語意** —— 不新增/移除 grant、不放寬 gate。grant 仍是 access control 的 source of truth（web-tab#3），這裡只多一個唯讀 consumer。

**Do not change casually because**：別把來源改成 `listAllGrants()` 全域攤平（會跨專案洩漏授權清單、破壞 per-project 界線）；別因為「順便」就在這裡加開/改 grant（存取控制只在 permission gate 動）。

**Related**：`web-tab#3`、`web-tab#6`、`src/renderer/components/TabBar.tsx`（`openAddMenu` + web-origin 捷徑）、`src/renderer/App.tsx`（`NEW_WEB_TAB` 帶 url）、`src/main/web-grants.ts`（`listGrants`）、`e2e/web-quicklinks.spec.ts`。

## web-tab#11 — Browser gate 先 focus 來源 project，再顯示 attribution · [Decision]

**Decision**：`browser_fetch` permission 與 `browser_open` request 都攜帶必要的來源 `projectId`。renderer 收到後先確認 project 存在、同步切換 active project，再把 request 排入 app-global popup；popup 顯示 `Requested by: <project label>`。一般 project 的 label 是名稱，worktree child 則使用 Sidebar 的 branch label。找不到來源時記錄 anomaly 並立即 deny，不 fallback 到當下 project。

**Reason**：背景 project B 的 agent 可能在使用者觀看 A 時觸發 gate。只顯示 popup 會讓 A 畫面承接 B 的請求；只寫 attribution 則核准後的 Web tab 仍可能開在不可見的 B。先 focus 再 render 能讓 gate、後續 action 與來源 project 保持同一個 UI context。

兩種 popup 都以 request ID 區分同一佇列中的選擇面板。換筆後，WebPermission 反白 Allow once，BrowserOpen 反白 Open。鍵盤確認需要一次新的 Enter 按鍵，避免持續按住 Enter 時送出下一筆。

**Do not change casually because**：Deny/Cancel 後刻意停在來源 project，不維護「返回先前 project」stack；自動還原會在並行 request 與手動切換間製造 navigation race。不要在來源未知時靜默沿用 active project。

**Related**：`web-tab#2`、`web-tab#8`、`contracts/ipc-channels` 的 web request metadata。

## web-tab#12 — 文件使用獨立 session · [Decision]

HTML 需要執行自己的 JavaScript，也需要保留相對資源的位置。Main 以一次性 partition grant 掛載文件 guest，並只在該 session 登記文件協定。文件 guest 關閉時撤銷協定與清理 storage，未掛載的 grant 在 30 秒後失效。遠端資源維持與主文件相同的來源 connector，每個文件 session 最多同時讀取四筆，以保留 SSH channel 容量。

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
