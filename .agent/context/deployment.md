---
type: context
title: Deployment
related:
  - context/skills
  - context/connection-health
  - architecture/connection-lifecycle
---

# Deployment

> `~/.shelf/` 部署 taxonomy（東西放哪）+ source→server 投影模型（client/server m:n）；agent-server 打包成單一 bundle 推到遠端。

## deployment#1 — `~/.shelf/` 部署 taxonomy + cp-to-remote 投影模型（client/server m:n）  ·  [Decision]

> 一部分是現行實作（agent-server / context），一部分是**規則**（per-app 投影、TTL 清理）。本條是「`~/.shelf/` 要放什麼、怎麼 cp 到 remote」的長期參照規則，新增任何 `~/.shelf/` 內容前先過這條。

**Mental model（既有架構，非比喻）**：app = **client**（本機唯一，持有使用者真相 = `<userData>`）；`~/.shelf/` = **每台機器上的 server data**（agent-server 跑哪、`~/.shelf` 就在哪 —— local 在本機、SSH/Docker/WSL 在遠端）。`remote.ts` 對**每個 connection** spawn 一個 agent-server → **1 client : N servers**；且同一台 server 可被多個 client 連 → 實為 **m:n**。`~/.shelf/` 內容**一律用 `os.homedir()` 定址**（agent-server 拿不到 Electron userData）。

**Taxonomy（決定新東西放哪的唯一準則）= 「跨 app 該不該共享」**：

| identity | 跨 app | 路徑 | 例 |
|---|---|---|---|
| **version**（內容 = 位元組，同版相同）| **該共享**（dedup 大 payload）| `~/.shelf/agent-server/<version>/` | bundle / node / 215MB CLI binary（`deployment#2`）|
| **app**（內容因 app 而異）| **絕不共享**（會互蓋）| `~/.shelf/apps/<appId>/…` | skills 投影、未來 per-app 投影物 |
| server 原生、已被自身 key 隔離 | 不共享 | 暫留原位（可選歸 `apps/`）| agent-context `by sessionId`（`agent-core#4`/`background-tasks#1`）|

- **`<appId>` = `appInstanceId`**：存 `<userData>` 的 UUID、generate-once（同 sessionId 模式）。dev/test/prod 因 userData 隔離而各自獨立 → 共享 server 上不互蓋。

**cp-to-remote 投影模型（source → server data 的統一規則）**：
- **source of truth 永遠在 client `<userData>/…`**（UI 編輯、唯一一份）；server 端是**投影副本**（衍生、可丟、可重建）。
- **消費路徑對 local/remote 一致** = `os.homedir()/.shelf/apps/<appId>/…`；agent-server **零 local/remote 分支**，main 只送 `appId`。**local = 本機 fs cp、remote = scp/docker cp/wsl**（同一機制、不同 transport，複用 `deploySelfContained` 管線）。
- **增量 gate**：頻繁變動的使用者內容（如 skills）用 **content-hash sentinel**（client hash != 遠端 `.synced` 才 re-sync）；不可變的版本化 payload（bundle）用版本目錄 + `.deployed` sentinel（`deployment#2`）。
- **mirror 語意**：投影 = **整包替換**（砍掉重推）→ 自然涵蓋刪除 / rename。投影物可丟，免 migration。
- **Docker 短暫性**：container 重建即丟 → 下次連線 sentinel 不在 → 全量推，self-healing。

**清理一律走 heartbeat-lease sweep，不 eager 互刪**（`agent-server/cleanup.ts`，見 `connection-health#1`）：
- **為何不能 eager 互刪（反例）**：「刪掉除當前版本外所有版本」這種 eager 清理**隱含「一台 server 一個 app」**，在 m:n 下會壞：共享 server 上 app A(v2) 部署會刪掉 app B(v1) 在用的 v1 → B 下次 spawn 重部署 v1 又刪 v2 → **互刪 + 反覆重傳 215MB（thrash）**。
- **正解 = 改清理策略**（非改 key）：live agent-server 每拍心跳 touch `.heartbeat`（version dir + `apps/<appId>` dir）；agent-server **啟動時** `runCleanupSweep` 掃自己機器，回收非 floor、`.heartbeat` 停 >1 天的 version、及無 fresh lease 的 appId。同時保住 **dedup + m:n 安全 + 自清**。詳細參數/觸發/race 修正見 `connection-health#1`/`connection-health#3`。

**Do not change casually because**：
- 不要把 agent-server 改成 appId-keyed —— 殺掉大 binary 的跨 app dedup，且 version 仍得內嵌、沒真的消失（兩個 key 都還在）。
- 不要把 per-app 投影物（skills 等）改成 version-keyed —— 內容因 app 而異，會 m:n 互蓋。
- 不要用 machine-id / `~/.shelf/client-id` 當 `<appId>` —— dev/prod 會共用 id → 互蓋；用 userData UUID 才各自獨立。
- 不要讓 client 直接讀寫遠端 fs —— 投影一律由 client→server 走既有 deploy transport 推（憑證不跨界）；讀遠端僅限自己 deploy 的小 sentinel。
- 不要為 local 開特例直接指 `<userData>` —— 統一投影到 `~/.shelf/apps/<appId>` 才能 local/remote 零分支（agent-server 同一份 code 只能 `os.homedir()` 自解）。

**Related**：`deployment#2`（agent-server bundle deploy + `.deployed`）、`agent-core#4`/`background-tasks#1`（context 持久化 / `os.homedir()` 定址）、`agent-providers#1`（provider 差異封裝）、`skills#1`（App 層 skills + heartbeat：此規則的第一個 per-app 投影實例）、`connection-health#1`（heartbeat-lease sweep）、`src/main/agent/{remote,deploy-layout}.ts`、`agent-server/{cleanup,context-store}.ts`。

## deployment#2 — Agent Server esbuild 單一 bundle + deploy 到遠端  ·  [Decision]

**Decision**：agent-server 打包成單一 ESM bundle，依 app version 部署到 target home 下的 `.shelf/agent-server/<version>/index.mjs`。Main 的 deploy 編排選 runtime／provider manifest，透過 connector 的 target exec 與 native file-path copy 搬運，再透過 connector pipe process 啟動。

**Reason**：遠端不需安裝 app 的 node_modules，且 bundle、Node 與 provider runtime 的選擇由 Shelf 控制；transport authentication 不應由 deploy 重做。

**Do not change casually because**：不要在遠端跑 npm install。每個 target write／copy 必須 await；completion sentinel 最後寫入，transfer 失敗不得標記完成。Runtime version 的共享與 heartbeat lease 清理見 deployment#1。

**Related**：`contracts/connector-interface`、`src/main/agent/remote.ts`。

## deployment#3 — SSH deploy 的 port flag：scp 用 `-P`（大寫），不是 `-p`  ·  [Gotcha]

**Symptom**：非預設 port 的 ssh host 上，agent deploy 壞掉（bundle 傳不過去）。

**Root cause**：ssh 與 scp 的 port flag **不同**：`ssh -p <port>` 指定 port，但 `scp` 的 port flag 是**大寫 `-P`**；`scp -p` 意思是 **preserve-times**。曾共用同一組 opts 字串把 `-p <port>` 同時餵給 ssh 與 scp → `scp -p 2222` 把 `-p` 當 preserve-times、把 `2222` 當**來源檔**（source operand）吞掉 → deploy 到非預設 port 的 ssh host 直接爛。長期沒被抓到是因為**沒有 ssh-agent-deploy 的自動化覆蓋**（connector `ssh.spec` 只測 terminal）。

**Fix**：connector 的 `sshConnectionOptions` 共用連線 policy，但依 SSH／SCP 選擇 `-p`／`-P`。`connector/process.test.ts` 對實際 `copyFile` 與 `spawnProcess` argv 保留迴歸覆蓋。

**Do not change casually because**：共用 connection options 時仍須保留工具各自的 port flag；不可將完整 SSH argv 直接套給 SCP。

**Related**：`deployment#2`、`src/main/connector/ssh/options.ts`、`src/main/connector/process.test.ts`。

## deployment#4 — 各執行環境的 Node runtime 來源：local=Electron 內嵌、glibc remote=Shelf pin 的官方 node、musl remote=遠端自備  ·  [Decision]

**Decision**：agent-server(esbuild bundle)要一個 Node 直譯,各連線型別的 Node 來源不同:

- **local**：跑 **Electron 自帶的 Node** —— `spawn(process.execPath, [index.mjs], { env: { ELECTRON_RUN_AS_NODE: '1' } })`(純函式 `localNodeExec()`)。**不吃系統 node**，Node 版本隨 Electron 發行版決定。
- **glibc remote(ssh/docker/wsl)**：`ensureNodeCached` 從 nodejs.org 下載 **pin 死的官方 node(`NODE_VERSION`，現 `v24.22.3`)**、sha256 驗證後 ship 過去。**不吃遠端 node**。遠端部署目錄以 app version 分隔；相同 app version 已完成的部署不因修改 runtime pin 自動重送，正式配送依新 app version 建立部署。
- **musl remote(Alpine 等)**：nodejs.org **沒有官方 musl build 可下載**，故使用**遠端自備的 node**。`REMOTE_NODE_RANGE` 為 `^20.19.0 || >=22.12.0`，只接受完整穩定版版本字串；缺少、無法解析或不符範圍時 fail-loud throw，錯誤包含所需範圍。這是 Copilot SDK engines 條件，不能只以 esbuild 的 node20 語法 target 或 major 判斷；版本 gate 通過也不保證 provider native binary 在該平台可運作。

**Reason**：
- local 用 Electron node 讓一般使用者(尤其 Windows)**零安裝**、且版本由我們控制(避免賭使用者系統 node 版本)。`ELECTRON_RUN_AS_NODE` 讓 app binary 退化成純 Node,**stdio JSON-line 契約完全不變**,是最低風險 drop-in(不改 `wrapProcess`)。agent-server bundle 是純 JS(esbuild external 只有 node builtins,不含 node-pty 等 native module),故拿 Electron node 跑**無 native ABI 衝突**。
- glibc「送我們 pin 的 node」本就是要 remote 版本無關;musl 是官方 build 缺席下的**已知妥協**,非 bug。

**不涵蓋(仍可能碰系統 node)**：使用者自訂 MCP server(`npx`/`node …`)。Claude 與 Copilot 都 spawn 各平台 **standalone binary**(claude SDK optionalDeps / copilot 平台套件 `@github/copilot-<plat>-<arch>`),**不需系統 node**(copilot cutover 後改走 standalone binary + `--acp`，見 `agent-providers#9`)。

**Do not change casually because**：
- local 分支別改回 `nodeBin: 'node'` —— 那會重新引入系統 node 依賴(Windows 沒裝 node 就起不來,且錯誤被吞成通用「Failed to start agent-server」)。有迴歸 `localNodeExec`。
- musl 別為了「一致」硬塞非官方 musl node;維持現狀(遠端自備 + version gate),Alpine 使用者較少且較技術。

**Related**：`deployment#2`(bundle deploy)、`agent-providers#1`(provider 差異封裝)、`src/main/agent/remote.ts`（localNodeExec、deployAgentServer、spawnAgentServer）、同目錄的 `runtime-cache.ts` 與 `agent-runtime-versions.ts`。

## deployment#5 — bundle 路徑帶版本號 → stale package 版號打架要 pre-flight fail-loud，不能等 spawn 才 MODULE_NOT_FOUND  ·  [Gotcha]

**Symptom**：packaged app 開 agent tab 報籠統「Failed to start agent-server」,logger 裡才看到 node `MODULE_NOT_FOUND: …/agent-server/<version>/index.mjs`。

**Root cause**：`getLocalBundlePath()` 用 `getAppVersion()`(app 內 `package.json`)組出 `agent-server/<version>/index.mjs`。**版號 bump 了但 app 沒重打包**時,baked 版本指向一個磁碟上不存在的版本目錄 → bundle 找不到。remote 部署路徑(`deploySelfContained`)本來就有 `fs.existsSync` 預檢,但 **local 分支沒有** → 缺檔不在 deploy 期被抓,拖到 node spawn 才丟 `MODULE_NOT_FOUND`。而且 `ensureProcReady` 的 `.catch` 把任何 init 錯誤壓成 null → UI 只剩通用字串,真因埋在 log。

**Fix**：① `deployAgentServer` 的 **local 分支也 pre-flight `fs.existsSync(indexPath)`**,缺檔丟 `agentBundleMissingMessage()`(帶版本 + 解析路徑 + 「重裝/`npm run dist`」或 dev 的 `node agent-server/build.mjs`),與 remote 分支共用同一 helper。② `ensureProcReady` 記 `lastInitError`,query/getCapabilities 的錯誤用它取代通用「Failed to start agent-server」→ **所有** init 失敗的真因都上得了 UI,不必看 logger。**別**把 local 分支的預檢拿掉(這正是 stale-package 版號打架的唯一早期攔截點)。迴歸測試在 `remote.test.ts`。

**Related**：`deployment#4`(local 用 Electron node 那條也提到「錯誤被吞成通用訊息」)、`RELEASE_FLOW`(版號一致性)、`src/main/agent/remote.ts`(`agentBundleMissingMessage`/`ensureProcReady`)。

## deployment#6 — Electron Node-mode 只限 agent-server bootstrap；E2E 必須解除繼承  ·  [Gotcha]

**Symptom**：從 local agent 的 Bash tool 執行 Playwright Electron E2E 時，Electron 以 Node mode 啟動並拒絕 Chromium 的 `--remote-debugging-port=0`。

**Root cause**：local agent-server 刻意以 `ELECTRON_RUN_AS_NODE=1` 啟動，讓 Electron 的 `process.execPath` 作為內嵌 Node runtime（`deployment#4`）。這個環境會繼承給 provider 的 Bash tool；Playwright 後續啟動另一個 Electron GUI 時仍帶著該變數，就不再接受 Chromium 啟動旗標。`ELECTRON_RUN_AS_NODE=0` 也會啟用 Node mode，不能作為解除方式。

**Fix / note**：保留 local agent-server 與 dispatcher bootstrap 的 `ELECTRON_RUN_AS_NODE=1`。`test:e2e` 與 `test:agent-deploy` 都在 build 與 Playwright 兩個子行程前用 `env -u ELECTRON_RUN_AS_NODE`，只解除各自 E2E command tree，不改 agent session 或其他 provider tools 的環境。不要把這個變數全域移除，也不要改成 `=0`。

**Related**：`deployment#4`（為何 local bootstrap 必須帶旗標）、`package.json`（`test:e2e`）、`src/main/agent/remote.ts`（local spawn boundary）。

## deployment#7 — Codex remote 是完整、驗證過的 target runtime tree；只支援 glibc  ·  [Decision]

**Decision**：Codex remote deploy 一律攜帶 Shelf 釘選的 Node、agent-server、Codex JavaScript launcher，以及目標 CPU 的完整原生 Codex package tree。Production 不攜帶 ACP adapter。這個 payload 只在 glibc target 上建立；musl target 在開始傳檔或 spawn 前明確失敗，不可退回 Claude、遠端既有 Codex 或部分檔案。

**Reason**：Codex launcher 除了原生 `codex` executable，還會解析同一個 package tree 裡的 code-mode host、ripgrep、sandbox 與 shell resources；只複製主 binary 會在啟動後失敗。npm 的平台 package 是 `@openai/codex` 的 alias：可靠來源是 canonical version manifest，其 `dist.tarball` 與 `dist.integrity`，不是以 alias package name 拼出的 URL。完整性驗證後保留 tar entry 的 executable mode，才可讓 target 上的 launcher 正常執行。

**Do not change casually because**：不要把 payload 縮回單一 binary、猜測平台 alias 的 registry path，或把 native package 內帶有 musl triple 的檔名誤解成 Shelf 支援 musl。後者只是 upstream package 的編譯 target 命名，Shelf 的支援邊界仍是 glibc。Codex CLI 與 target native package 是同一組精確版本的相容單位；升級必須同步更新 pins 並由 drift test 擋住 range drift。

**Related**：`deployment#1`（version-keyed runtime payload）、`deployment#4`（Node target policy）、`deployment#6`（agent-deploy E2E environment）、`agent-providers#33`（Codex app-server）、`src/main/agent/{agent-runtime-versions,runtime-cache,deploy-layout,remote}.ts`。

## deployment#8 — Provider runtime binding 可為 null；remote 仍部署完整 base runtime  ·  [Decision]

**Decision：** Runtime binding 表示 provider 所需的額外遠端 payload。對支援遠端連線且 binding 為 `null` 的 provider（例如 fake），glibc target 部署 pinned Node 與 bundle，musl target 使用遠端合格 Node 與部署 bundle。Antigravity 的 binding 同為 `null`，平台檢查會在遠端備料前拒絕 SSH、Docker 與 WSL，只允許本機 macOS arm64／x64。

**Reason：** 完整 provider 未必有獨立 CLI runtime。把「可呼叫性」與「額外 binary 是否存在」分開，可讓 internal fake 等 provider 使用同一條 deploy contract，而不必偽造 binary 或另開特殊 remote 路徑。

**Do not change casually because：** 不要把 null binding 當作跳過整個 deploy、禁止 remote，或 fallback 到其他 provider runtime；base runtime 與 completion sentinel 仍必須照常驗證和落地。

**Related：** `agent-providers#36`、`deployment#4`、`deployment#7`、`src/main/agent/{deploy-layout,remote}.ts`。

## deployment#9 — Codex deploy manifest follows the pinned native package contents  ·  [Gotcha]

**Symptom：** Codex remote deployment 在檔案檢查階段失敗，即使 CLI、code-mode host、ripgrep 與 sandbox resources 都已備妥。

**Root cause：** 部署清單若要求 pinned native package 未提供的 resource，deploy 會在 provider 啟動前失敗。目前釘選的 Codex 0.177.4 Linux x64 與 arm64 native packages 均不含 `codex-resources/zsh/bin/zsh`，因此不能把它列為必需檔。

**Fix / note：** 清單仍要求 package 實際提供的 CLI、code-mode host、ripgrep 與 sandbox resources，移除不存在的 zsh 路徑。升級 Codex pin 時，先檢查各 target 的 npm tarball 內容及 executable mode，再同步調整 manifest；deploy layout regression test 檢查兩者一致。

**Local packaging：** Codex 0.177.4 將語音資源放在 native package 的 `vendor/<target>/codex-resources/voice/`。Electron `codex-cli` 的 `extraResources` filter 排除該目錄，並收錄 `bin/codex`、`bin/codex-code-mode-host`、`codex-package.json`、`codex-path/rg`、Linux 的 `codex-resources/bwrap` 與 native package 的 `package.json`。

**Related：** `deployment#7`、`src/main/agent/deploy-layout.ts`、`src/main/agent/deploy-layout.test.ts`。

## deployment#10 — Provider runtime 升版清單與備料分派 · [Decision]

Main 以 [agent-runtime-versions.ts](../../src/main/agent/agent-runtime-versions.ts) 彙整產品 provider 與共用 Node、ACP SDK 的 pin 和套件關係。[agent-providers.ts](../../src/shared/agent-providers.ts) 定義 provider 身分、可見性與 runtime binding。Main 依 binding 從 [remote.ts](../../src/main/agent/remote.ts) 的分派表備料，[deploy-layout.ts](../../src/main/agent/deploy-layout.ts) 決定 target 應部署的檔案和執行權限。

Antigravity 的 macOS release、artifact 及 hash 由 [shared 葉模組](../../src/shared/antigravity-runtime.ts) 定義，main 下載時與 agent-server 啟動前共用這份資料。Renderer 的登入碼驗證獨立於下載資料。

Claude、Copilot 和 Codex 的 npm 下載在 manifest 提供 `dist.integrity` 時驗證 SRI。Node 下載必須通過官方 SHASUMS256 檢查。Antigravity 下載必須通過 archive SHA-512 與 binary SHA-256 檢查。升版檢查與打包宣告測試見 [Verification](../verification.md#provider-runtime-升版與部署)。
