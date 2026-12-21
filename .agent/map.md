---
type: map
title: shelf-terminal — Intent → File Index
---

# Intent → File Index

每列 = 「想做什麼 → 哪個檔 → 這個模組是什麼」。資料流 / 簽名 / 為什麼這樣設計請查 architecture/ contracts/ context/。

## Main Process (src/main/)

| Intent | File | Role |
|--------|------|------|
| 閒置追蹤與登入 URL | `agent/idle-tracker.ts`、`agent/login-url-intent.ts` | 追蹤 tab 閒置期限、路由 provider 登入連結 |
| Runtime 目標與工具稽核 | `agent/runtime-target.ts`、`agent/app-tool-audit.ts` | 判別遠端架構與 libc、記錄工具呼叫 |
| 按需唯讀諮詢 | `agent/consultation.ts`、`agent/consultation-store.ts`、`agent/consultation-ipc.ts` | 管理顧問回合、休眠與喚醒，保存專案紀錄並驗證 IPC 的 tab 歸屬 |
| Worker 偏好與輸入政策 | `agent/worker-prefs.ts`、`agent/provider-input-policy.ts` | 解析 worker 啟動偏好與 provider 可接受的輸入 |
| Worktree 新增 | `worktree/add.ts` | 在專案的 connector 上建立 checkout 並記錄來源分支 |
| 主視窗 IPC 與分頁歸屬 | `ipc/main-frame.ts` | 驗證主視窗 main frame，記錄 Terminal／Agent tab 與專案的歸屬 |
| 主視窗生命週期 | `window-lifecycle.ts` | 決定 macOS activate 時是否需要重建視窗 |
| App lifecycle, IPC wiring | `index.ts` | app/window 啟動、`registerAllIpcHandlers()` 一次註冊、Agent/updater 接線與 quit cleanup 的中樞 |
| Agent history 退出 gate | `app-exit.ts` + `../shared/app-exit.ts` | main 退出 controller、correlated bridge、timeout／Retry／Cancel／Force 與共享 payload |
| 共享 app 狀態 | `app-state.ts` | `mainWindow` / `cachedSettings` 的 getter/setter，index 與 ipc 共用單一來源 |
| IPC handler（按領域分檔） | `ipc/` (`index.ts` + `pty`/`project`/`connector`/`git`/`file-transfer`/`dialog`/`settings`/`logs`/`web`/`notes`/`skills`/`mcp`/`config-backup`/`updater`/`process-memory`/`agent-board`/`external-url-intent`/`find`) | 各檔 export `registerXxxHandlers()`，`ipc/index.ts` 匯總註冊 |
| Search Everywhere runtime | `search-everywhere.ts` | 彙整 canonical projects 與視窗活分頁、近期紀錄、跨窗跳轉確認 |
| Search Everywhere recents | `storage/search-recents-store.ts` | 載入、過濾並原子保存專案近期紀錄，分頁近期紀錄只存在記憶體 |
| Detached project presentation | `detached-project-windows.ts`, `ipc/main-frame.ts` | 頂層 Project window、交接與 sender scope |
| PTY 重播 | `pty-manager.ts`、`pty-replay-buffer.ts` | PTY 呈現視窗、退出補發與行對齊輸出緩衝 |
| Process memory current state + summary clock | `process-memory-manager.ts` | 註冊 App/dispatcher/exec sources、接收 latest reports、計算 freshness rollups、記錄診斷摘要，依顯示設定啟停 renderer 發布 |
| Local performance metrics | `storage/metrics-store.ts`、`agent/performance-metrics.ts`、`process-memory-manager.ts` | 保存回合、生命週期與記憶體樣本，整理篩選後的統計 |
| Performance Metrics 視窗與 IPC | `performance-metrics-window.ts`、`../shared/performance-metrics.ts`、`../renderer/metrics/` | 開啟、聚焦獨立視窗，呈現統計與重設確認 |
| Electron process memory attribution | `app-memory.ts` | 將 app process metrics 映射成 App role rows |
| Named retained channel logs | `channel-log.ts` | 依 channel/day append log 並執行 retention policy cleanup |
| App 層 Agent Skills（CRUD + lock + disable） | `skills-store.ts` | `<userData>/skills/` 下 app 層 skill 的檔案 CRUD + frontmatter 驗證 + `.locked`（agent 編輯鎖）+ `.disabled`（mount 開關）marker |
| Skill MCP 寫入驗證 | `skill-mcp-validation.ts` | Create／Update 的 SKILL.md 驗證與相容性警告 |
| Skill command source metadata | `skill-commands.ts` + `skills-mutation.ts` | 既有 sidecar、從 skill 名稱衍生的 runtime catalog、來源修改序列化 |
| App command menu / submission identity | `agent/skill-command-menu.ts` + `agent/skill-invocations.ts` | Provider-neutral menu、main binding ownership 與 source revalidation |
| Skill payload correctness digest | `../shared/skill-payload.ts` + `../shared/skill-invocation.ts` | Strict per-skill digest、typed selection／invocation／validation control |
| Skills editor coordinated Save | `skills-editor.ts` + `../shared/skill-editor.ts` | Serialized user Save、preflight／readback、partial persistence 與 actual-name result |
| 公開 GitHub 目錄匯入 Skills | `skills-github-import.ts` + `../shared/skill-github-import.ts` | GitHub 預覽、commit 固定、整包下載與確認契約 |
| Skill command schema／解析 | `../shared/skill-commands.ts` | metadata validators、保留路徑與 provider-neutral prefix／lookup |
| Skills 變更後處理（統一 pipeline） | `skills-sync.ts` | `onSkillsChanged()`：任何 skill mutation 後的單一出口（re-project + subscribers + 通知 renderer） |
| App-tool bridge（main 端 dispatcher） | `agent/app-tool.ts` | `handleAppTool(op,args)` 把 agent-server 的 `app_tool` 請求轉成 client-owned 資源動作的純 dispatcher |
| 共用紀錄（Notes／Agent Board／MCP） | `records/root-notes.ts` + `records/root-board.ts` | Root 共用筆記與舊 Board 相容投影 |
| 根專案 Markdown 筆記儲存 | `records/markdown-note-repository.ts` + `records/markdown-note-codec.ts` | YAML 筆記、筆記專用圖片、版本更新與舊紀錄匯入 |
| 舊紀錄升級與 root 歸戶 | `records/legacy-migration.ts`、`records/project-root.ts`、`projects/project-cleanup.ts` | 從可信任 Project 清單解析 root，向注入的儲存層匯入紀錄及附件，提供 child 清理防護 |
| Worktree Agent 委派 | `agent/delegation.ts` + `agent/delegation-runtime.ts` | 共用關係／角色授權、Autopilot 指定 worker 桌面授權與舊結果槽相容 |
| Agent 共通訊息提交 | `agent/message-sender.ts` | queue 接收確認、具型別錯誤、晚到對帳與 projection 策略 |
| Autopilot 任務與授權 | `agent/autopilot.ts`、`agent/autopilot-tasks.ts`、`worktree/autopilot-close.ts` | 綁定、授權與跨重啟保存、背景啟動及已整合 worktree 回收 |
| Autopilot 工作 Note | `../shared/note-assignment.ts`、`agent/autopilot.ts`、`agent/autopilot-tasks.ts` | 工作與參考 Note revision 快照、目前指派、收回與驗收 |
| 委派共享契約 | `../shared/agent-delegation.ts` | 工具／operation／IPC／action 常數與 View、snapshot、receipt 型別 |
| Shelf MCP signing authority | `agent/shelf-mcp-authority.ts` | App runtime 內的 per-Project Ed25519 key ownership 與 per-session／endpoint grant 簽發 |
| Skills 投影（local + hash） | `skills-projection.ts` | `projectSkillsLocal` 發布唯讀投影到 `~/.shelf/apps/<appId>/skills`，並提供遠端同步用的 hash |
| Skills 投影權限與清理 | `src/shared/skill-projection-fs.ts` | 本機發布時移除寫入位元，讓本機同步與 agent-server lease 清理可移除唯讀投影 |
| App 層 MCP config store | `mcp-store.ts` | `<userData>/mcp-servers.json`（keyed object）的同步 CRUD + 驗證（web-grants 風格，opaque 不碰 secret） |
| MCP 變更後處理（sibling pipeline） | `mcp-sync.ts` | `onMcpChanged()`：re-project + subscribers + `MCP_CHANGED`；**不**呼叫 `onSkillsChanged()` |
| Config 備份/複製（App-Level Config Backup & Copy） | `config-backup/` (`binding-store`/`intent-store`/`side-car`/`enumerate`/`validation`/`comparison`/`operation-lock`/`source-revisions`/`backup`/`import`) | backup+copy 非 sync；Backup 以 selected whole-item scope 更新自己的 fetched branch head、未選 remote 不動；Import 將 transient remote 的 fetched commit pin 成 opaque revision，再 isolated export + prepare/swap/rollback 寫 live；兩者共用 side-car operation lock。見 `context/config-backup` |
| MCP 投影（local + hash） | `mcp-projection.ts` | `projectMcpLocal` 寫單一 `mcp-servers.json` 到 `~/.shelf/apps/<appId>/` + touch heartbeat + `hashMcpConfig` |
| MCP 遠端同步 | `mcp-remote.ts` | `syncMcpForConnection`：client-side hash-gate + transport 放到 worker（local no-op） |
| App-instance id | `app-instance-id.ts` | `getAppInstanceId()`：`<userData>/app-instance-id` 的 generate-once 穩定 UUID |
| 自訂 application menu (wiring) | `app-menu.ts` | `buildAppMenu()` 串 electron `Menu.buildFromTemplate`（mac only） |
| Application menu template | `app-menu-template.ts` | macOS 選單資料，含 Edit → Search Everywhere…，由 `index.ts` 路由至作用中 Shelf 視窗 |
| 選單安裝平台判斷 | `menu-platform.ts` | `shouldInstallAppMenu(platform)`（只有 darwin true） |
| Reload shortcut | `reload-guard.ts`、`src/shared/reload-shortcut.ts` | Shelf 確認與普通刷新快捷鍵的按鍵判斷 |
| DevTools key predicate | `devtools-guard.ts` | `isDevToolsKeyEvent(input)`（F12 / Ctrl+Shift+I）的純判斷 |
| PTY lifecycle / initialization | `pty-manager.ts` + `terminal-init-session.ts` | 組合 runner launch、main-owned input/output phase gate、retry、idle notification 與可見輸出轉送 |
| Terminal runner policy | `pty-manager.ts`, `terminal-runner/`, `connector/terminal-executable.ts` | 解析 Project 覆寫、Local Windows 設定或 target default，依選定 shell 建立 launch plan、history namespace 與 bootstrap |
| Terminal shell integration | `terminal-live-state.ts`, `connector/terminal-shell-target.ts`, `src/shared/shell-osc-stream.ts`, `src/shared/terminal-shell-integration.ts` | 觀察 live OSC 133／7，核對 cwd 歸屬，區分真實命令時間與重播 |
| Preload bridge | `preload.ts` | contextBridge 暴露 `window.shelfApi`，純 RPC bridge 到 main |
| Project canonical repository | `projects/projects-repository.ts` + `projects/repository-provider.ts` | ready-only canonical project queries/mutations、main-owned identity、durable publish 與 cleanup retry boundary |
| Project typed mutation application | `projects/project-mutation.ts` | Latest-base intent merge、editor field conflicts、Agent binding/report 與 default-tab append |
| Agent View config allocation | `projects/agent-view-config.ts` | Main-owned stable session allocation與 startup draft materialization |
| Agent View mount validation | `agent/view-binding.ts` | Project／provider／session ownership與 exclusive runtime mount 驗證 |
| Agent history database | `storage/agent-history-store.ts`, `storage/sqlite.ts`, `ipc/agent-history.ts` | Main-owned WAL database, message upsert, migration marker and scoped IPC |
| Versioned file storage | `storage/versioned-file.ts` | 版本封套、唯讀載入、結構化錯誤和原子發布，供 Projects 與 Record 共用 |
| Project config persistence | `projects/project-config-file-io.ts` + `projects/project-config-codec.ts` + `projects/project-config-persistence.ts` | `projects.json` 的 v0–v5 相容載入、v6 寫入及清空前備份 |
| Project delete cleanup | `projects/project-cleanup.ts` | Config commit 後的 session teardown、target history、SQLite Agent history 與 per-project storage cleanup 聚合 |
| 專案 env 解析 | `project-env.ts` | Canonical Project.envPlain 的驗證與共用注入出口 |
| Settings 持久化 | `settings-store.ts` | 讀寫 `settings.json`，merge defaults |
| SSH ControlMaster 管理 | `ssh-control.ts` | 產生 socket 路徑、確認活躍 master、管理 Shelf known_hosts、app quit 時清理 |
| SSH 伺服器列表 | `ssh-server-store.ts` | 儲存已知 SSH server 列表 |
| 檔案上傳 + 清理（paste / drag-drop） | `file-transfer.ts` | 上傳到 `<cwd>/.tmp/shelf/` + session 清理 + 檔名 prefix 解析 |
| 自動更新 wiring | `updater.ts` | electron-updater event 接線、download/install 兩段確認 |
| 自動更新 state machine | `updater-state.ts` | 檢查、下載與可安裝狀態的純 reducer |
| App 啟動 / config 載入 | `bootstrap.ts` | 預先載入 projects/settings，遇錯顯示 blocking dialog |
| userData 路徑隔離 | `user-data-path.ts` | `applyUserDataIsolation()`，依 packaged / switch 加 `-dev` 後綴 |
| Per-project storage 共用層 | `project-storage.ts` | `projectDir`/`ensureProjectDir`/`removeProjectStorage` — per-project 檔案統一在 `<userData>/projects/<id>/` |
| Notes 存取 | `ipc/notes.ts` + `records/root-notes-service.ts` | 筆記操作、root 切換與圖片存檔 |
| Notes MCP 文字搜尋 | `agent/app-tool.ts` + `agent/note-search.ts` | 篩選 Notes 並產生定長的命中行摘要 |
| Notes 指派權限 | `records/note-assignment-access.ts` + `records/root-notes-service.ts` | 指派角色、追加限制、提交 revision 與 root 佇列 |
| Notes 圖片讀取 | `records/markdown-note-repository.ts` | 透過 project、Note ID 和檔名讀取附圖 |
| Root Notes／Trash | `records/markdown-note-repository.ts`、`records/notes-trash-service.ts`、`ipc/notes-trash.ts`、`agent/notes-trash-tools.ts` | 共用 root 佇列、保留期限、使用者確認與 Parent MCP |
| 文字檔匯入 Notes | `ipc/notes-import.ts`、`notes-import.ts`、`notes-import-sources.ts` | 專案與選取驗證、本機和遠端唯讀來源、共用建立服務注入 |
| Web session（cookie jar + agent web.fetch） | `web-session.ts` | `getWebSession()`（`persist:web` 單例）+ `webFetch()`（騎 cookie 回原始回應）+ `listSessions`/`deleteSession` |
| Agent 瀏覽器下載 | `browser-download.ts`、`web-download-grants.ts` | Project 與 Connector 綁定、獨立下載 grants、目的端寫入協調 |
| Web session 純 helper | `web-session-helpers.ts` | `parseHttpOrigin()`：`new URL()` 防偽解析 origin + tldts 取 registrable domain（grant key / 提示顯示） |
| Web.fetch grant 持久化 | `web-grants.ts` | per-`(projectId, origin)` grant CRUD（`projects/<id>/web-grants.json`）+ `listAllGrants` |
| Web Site names 持久化 | `web-origin-labels.ts` | App-wide origin → display name（`<userData>/web-origin-labels.json`） |
| Web.fetch permission channel | `web-permission.ts` | `requestWebPermission()`：app 層全域 popup、使用者回覆與 timeout |
| browser_open gate + 開分頁 | `browser-open.ts` | `requestBrowserOpen()`：Open/Deny popup（不記住、timeout backstop）+ `openWebTab()` 送 `web:open-tab`（agent 開登入分頁的 `web.open` op 用） |
| External URL intent gate | `external-url-intent.ts` + `external-url-intent-gate.ts` | main-owned validation/FIFO lifecycle 與 Copy/Open/Cancel side effects |
| Link Open routing / file preview | `link-open-intent.ts` + `link-file-preview.ts` + `../shared/link-open-intent.ts` | User-click destination validation、original href/source contract 與 local/remote bounded UTF-8 preview |
| Terminal command navigation and cwd | `pty-manager.ts` + `terminal-live-state.ts` + `../renderer/terminal-command-blocks.ts` + `../renderer/terminal-location.ts` | Command boundaries、xterm gutter／ruler、歷史 cwd 預覽及聚焦分頁的 live cwd |
| Terminal command and selection actions | `../renderer/components/TerminalView.tsx` + `../renderer/components/TerminalCommandMenu.tsx` + `../renderer/terminal-command-actions.ts` + `../renderer/project-window-state.ts` | 指令／輸出複製、空 prompt 還原、反白選單、同專案 Agent 草稿預覽與追加 |
| Document Web guest | `local-document-web.ts` + `web-session-harden.ts` | Document session grants, resource serving and guest restrictions |
| Document resource readers | `document-preview-source.ts` | Path validation, source-specific reads and per-session remote read queue |
| Markdown reading width | `markdown-reading-width.ts` | Preview layout and Shelf-owned pointer controls in an isolated guest world |
| Remote preview byte reader | `connector/preview-read.ts` | Source-runtime worker read、bounded bytes/stderr、framing、deadline 與 generation checks |
| External navigation adapters | `external-navigation.ts` | Electron popup/navigation intent 轉成明確 project-tab 或 app-window source |
| Terminal browser launcher deployment | `external-url-launcher.ts` | 選 local platform asset或透過 connector 部署 POSIX launcher並回傳 Shelf-required `BROWSER` path |
| Webview hardening | `web-session-harden.ts` | 強制安全 webPreferences、彈窗/導航/權限/下載鎖定（全在 main） |

## Connector (src/main/connector/)

| Intent | File | Role |
|--------|------|------|
| Runtime factory + 匯出 | `index.ts` | `createConnector(connection)` 取得 generation-scoped runtime、列出 AppOS 支援 connector 並處理 invalidation |
| Persisted connector config | `config.ts` | 只表示 connection method 與參數，不保存 app executable、target OS 或 target shell |
| Runtime / generation boundary | `runtime.ts` + `runtime-owner.ts` | protocol runtime facade、immutable launch-plan API 與 generation lifetime cache |
| App OS composition | `app-os.ts` | 依 Shelf 所在 OS 註冊 connector adapters，將 launch request materialize 成 executable/argv/env |
| Terminal launch plans | `launch-plan.ts` | compatibility / explicit-interpreter immutable plan contract |
| Target facts resolver | `target-facts.ts` | lazy generation-scoped POSIX/PowerShell probe、nonce frame validation與失敗快取 |
| 終端機 executable 日誌欄位 | `executable-log-label.ts` | 常見 executable 的檔名與自訂 executable 的路徑摘要 |
| 介面定義 | `types.ts` | Connector、terminal Shell、pipe process request 與 command result 契約 |
| 部署 / pipe process 共用工具 | `process.ts` | 嚴格 home 驗證、原生傳檔執行、process env / quoting 與 WSL 路徑轉換 |
| SSH 認證 | `ssh/connect.ts` | 執行非互動預檢或一次性密碼嘗試，依 OpenSSH 退出狀態判定結果 |
| SSH 共用連線選項 | `ssh/options.ts` | terminal、exec、傳檔與 pipe process 共用 SSH 連線選項，target tuple 定義在 `src/shared/ssh-target.ts` |
| SSH 密碼認證失敗 | `ssh/connect-failure.ts` | Unix / Windows 共用的 OpenSSH 診斷分類與 host-key fingerprint 擷取 |
| 型別宣告傳輸 | `transport.ts` | `transportPut`（單檔，source = localPath/buffer）+ `transportPutDir`（多檔樹，解析 home 一次）→ `shelfPlacement` → worker `homePath()` → `connector.putFile`（見 `architecture/transport`） |
| PTY wrapper | `wrap-pty.ts` | 將 node-pty 包成 `Shell` 介面 |
| Shell 環境解析 | `shell-env.ts` | macOS/Linux GUI app 的 login shell env 修正 |
| 檔案操作工具 | `file-utils.ts` | 跨 connector 共用的清理/目錄操作 + `buildRemotePutCmd`（generic placement）+ `remoteUploadFile`/`buildGitignoreGuardCmd`（upload 疊在 `putFile` 上）|
| Local (Unix) | `local/unix.ts` | macOS/Linux 本機 connector |
| Local (Win32) | `local/win32.ts` | Windows 本機 connector |
| SSH (Unix) | `ssh/unix.ts` | macOS/Linux SSH connector（ControlMaster） |
| SSH (Win32) | `ssh/win32.ts` | Windows SSH connector |
| 唯讀 Git Review | `git-review.ts` | 目標 Git 狀態、提交與有上限的單檔 diff。由 `src/main/ipc/git-review.ts` 設定 IPC 作用域，`src/renderer/components/GitRightPanel.tsx` 管理查詢與 modal |
| WSL | `wsl.ts` | Windows WSL connector |
| Docker | `docker.ts` | Docker exec connector |
| 單元測試 | `connector.test.ts` | available() / buildSpawnConfig() 等測試 |

## Worktree lifecycle (src/main/)

| Intent | File | Role |
|--------|------|------|
| Worktree scanning and mapping | `worktree/inspect.ts`, `worktree/scan.ts`, `worktree/mapping.ts` | NUL porcelain parser, complete target snapshots and identity-based child matching |
| Reconciliation coordination | `worktree/reconcile.ts` | Deduplicated scans, topology/lifecycle guards, batch repository publication and live Finish source inspection |
| Target worktree probes | `connector/worktree-probe.ts` | Target-side Git/path probes, POSIX/PowerShell quoting and missing versus inaccessible classification |
| Shared worktree state and inheritance | `../shared/worktree.ts`, `../shared/worktree-child-config.ts` | Availability/identity contracts, detached labels and fresh child setup |
| Worktree preference preview | `../shared/worktree-agent-prefs.ts`, `agent/remote.ts`, provider `queryPreferenceOptions` | Model/effort options and bounded provider preparation |
| Direct merge / UI merge coordination | `worktree/merge-service.ts`, `../shared/worktree-merge.ts` | Trusted project merge, lifecycle guard, shared repo lock, target validation and typed MCP receipt |
| Finish merge-back | `worktree/merge-back.ts` | ff-only target advancement, feature/base dirty guards, non-ff rebase guidance |
| Confirmed branch cleanup | `worktree/delete-confirmed-branch.ts` | Verified integration, checked-out branch checks and conditional ref deletion |
| Legacy checkout protection | `worktree/legacy-checkout-files.ts` | 依既有 child 保存的目錄核對 checkout 身分、遞迴檔案與 Git index |
| Branch merged check | `worktree/branch-merged.ts` | Computes merged/ahead state for Abandon branch-delete warning |
| Per-repo finish lock | `worktree/repo-lock.ts` | In-process lock around the atomic “check target → fast-forward” merge-back step |

## Agent View (src/main/agent/)

| Intent | File | Role |
|--------|------|------|
| Session manager + IPC handlers | `index.ts` | `initAgentManager()`：註冊 agent IPC、管理 tab→session、permission bridging |
| Agent 睡眠與喚醒診斷 | `wake-diagnostics.ts` | 比對電源事件前後的回合識別、進度與既有狀態 |
| Agent @filepath | `file-mentions.ts` + `renderer/components/agent/{file-mention,use-file-mentions,FileMentionMenu}` | 依 Agent session 目標列舉檔案，依游標範圍查詢與補全 |
| Agent `!` shell | `shell-command.ts` + `src/agent-server/input-prompt.ts` | 經 Connector 在 session 工作目錄執行，下一則一般 prompt 帶入結果 |
| Remote backend | `remote.ts` | Agent wire lifecycle、依 runtime kind 分派遠端備料、skills mirror 與共用 dispatcher / per-tab fallback 啟動 |
| Provider runtime 升版清單 | `agent-runtime-versions.ts` | 四家 provider、Node、ACP SDK 的 pin 與套件關係，包含遠端 npm package name、manifest 與 tarball URL helper |
| Downloaded runtime cache | `runtime-cache.ts` | 下載、完整性驗證並快取 Node、provider CLI 與 Codex 原生 runtime tree |
| Remote deploy payload layout | `deploy-layout.ts` | 依 target/provider 列出完整 deploy manifest、sentinel 與本機 runtime-cache 路徑 |
| 主機 dispatcher 連線（main 端） | `dispatcher-connection.ts` | `createDispatcherConnection()`：一台 host 一個 dispatcher process 的 main 端擁有者。依 `sid` demux dispatcher stdout 到 per-sid `SessionChannel`（`RemoteProcess` drop-in）、單一 per-host heartbeat/health、`session_down`→`failAllExecutions` fail-loud、`onDown` 驱逐、app_tool reply 路由 |
| Execution dispatcher | `execution-dispatcher.ts` | 純邏輯 event router：content 送 session sink，status/permission 按 executionId 送對應 reader；`failAllExecutions()` 在 session 掛掉時讓所有 in-flight executions fail-loud（error→idle） |
| Type 定義 | `types.ts` | `AgentBackend` / `AgentEvent` / `AgentSessionState` 等系統型別 |
| 連線健康（heartbeat RTT） | `connection-health.ts` | `ConnectionHealthTracker` 純狀態機：心跳 RTT → healthy/slow/unstable/dead |
| 單元測試 | `connection-health.test.ts` | RTT/狀態機 7 case |
| 單元測試 | `remote.test.ts` | Remote backend 介面、lifecycle 測試 |
| Exec 設定初始化測試 | `remote-reconnect-init.test.ts` | dispatcher 同 channel 換 exec 後重讀最新設定的整合測試 |
| Execution dispatcher 單元測試 | `execution-dispatcher.test.ts` | session content routing / executionId control routing / unknown drop / lifecycle / permission isolation / `failAllExecutions` |
| Dispatcher-connection 測試 | `dispatcher-connection.test.ts` | sid demux / 一台 host 一 heartbeat / session_down fail-loud / onDown 驱逐 / openSession 健康 seed + already-open replace |

## Agent Server (src/agent-server/)

| Intent | File | Role |
|--------|------|------|
| Codex 共用 runtime 與登入 | `providers/codex-shared/` | 管理 app-server runtime 與帳號登入 |
| 診斷輸出 | `logger/` | 將 server 診斷事件寫入 wire 或原始輸出 |
| 執行與排隊 | `orchestrator.ts`、`send-queue.ts` | 傳遞 execution ID、恢復 context 與序列化輸入 |
| 停止 CLI | `providers/stop-process.ts` | 等待舊程序退出來確認中止 |
| Role-split entry point | `index.ts` | 薄 entrypoint：讀 `--role`，dynamic-import `./exec`（預設）或 `./dispatcher`。lazy import → dispatcher role 永不載入 provider/SDK（保持 thin） |
| Execution proc（per session） | `exec.ts` | stdin/stdout JSON line protocol、provider dispatch 與 context persistence。在 dispatcher 下以 `--sid` 啟動並標記 outbound 訊息。包含 model-cache client（cache_get/put 側通道） |
| Independent session config control | `session-config-control.ts` + `../shared/agent-config-control.ts` | 控制請求／結果契約、確認 timeout 與不確定結果的安全屏障 |
| 共通輸入 prompt 準備 | `input-prompt.ts` | 指令判讀正規化與每訊息回覆指示轉換，保留原始 Message |
| 主機 dispatcher（per host broker） | `dispatcher.ts` | 薄 per-host broker：`sid` 路由/relay（串流 opaque pass-through，只 peek pong/cache_）、open/close_session、兩層 health 的 inner-ping、supervisor（exec 死→reconnect + backoff）、per-host model cache 側通道。**不 import provider/SDK** |
| Dispatcher/exec memory reporting | `memory-report.ts` | source-owned process snapshot、role attribution、success/error report 與 10 秒初始排程 |
| Model/caps cache（泛型 TTL） | `model-cache.ts` | `createModelCache({ttlMs})`：泛型 TTL 儲存，過期即 evict（cache-aside 的被動 store，見 `context/agent-config-flow`） |
| Session hosting 抽象（兩張 map） | `session-registry.ts` | `createSessionRegistry()`：`sessions: Map<sid, runtimeKey>` + `runtimes: Map<runtimeKey, T>`，`runtimeKeyFor` 決定 isolated（sid）/shared（provider:account）。為 shared 部署預備（isolated milestone 未用） |
| Claude provider | `providers/claude/index.ts` | `@anthropic-ai/claude-agent-sdk` wrapper：持久 streaming-input session、emit 渲染原語、auth 偵測、app skill live plugin／namespace／digest 檢查與原生 dispatch |
| Claude 檔案結果 | `providers/claude/file-result.ts` | 驗證結構化 Write／Edit 結果、操作標題與 patch 轉換，異常交 caller 診斷 |
| Claude 設定套用測試 | `providers/claude/config-apply.test.ts` | live SDK control、effort rebuild／resume、拒絕不回報成功與 init bypass 驗證 |
| Copilot provider (ACP) | `providers/copilot/index.ts` | `createCopilotBackend`：spawn `copilot --acp`、管理 restore/native config/login，並以 session replacement 實作 `/clear` |
| Antigravity ACP provider | `providers/antigravity/{index,runtime}.ts` | pinned `agy acp`、personal auth、session／permission／cancel、Shelf MCP、skills discovery manifest；local macOS Apple Silicon／Intel |
| Antigravity 計畫投影 | `providers/antigravity/plan.ts` | `update_steps` 快照驗證與 checklist 文字轉換，由 ACP driver 合併標準計畫 |
| Antigravity dev 手動登入 | `providers/antigravity/manual-login.ts` | 官方 CLI PTY、同 profile 互斥、一次性 URL 與回填 |
| Antigravity Gemini 帳號額度 | `providers/antigravity/account-quota.ts` | 官方 CLI 額度查詢、Gemini 窗口轉換及刷新快取 |
| 帳號額度顯示 | `providers/quota-segment.ts` | 額度文案、提示與剩餘量警示門檻 |
| Antigravity 協定測試 | `providers/antigravity/{index.test,test-agent}.ts` | 真實 ACP SDK fixture；renderer fixture 不連 CLI／帳號／模型 |
| Copilot completion diagnostics | `providers/copilot/completion-diagnostics.ts` | 最小化 ACP 工具識別摘要，配合 Autopilot gate 診斷，避免記錄命令與結果全文 |
| Copilot shell 結果顯示 | `providers/copilot/command-output.ts` | 依結構化 shellId 與 completed 狀態辨識精確成功尾註，保留其他原始輸出 |
| Copilot app command 驗證 | `providers/copilot/skill-invocation.ts` | native source discovery、session payload snapshot、純文字 native slash dispatch 與 command 附件拒絕（skills#18） |
| Copilot usage 觀測 | `providers/copilot/usage-observation.ts` | 攔截 usage、驗證並摘要標準欄位、記錄 session/prompt 時序診斷 |
| Copilot usage E2E transport fixture | `providers/copilot/test-agent.ts` | 僅於測試替換模式提供實際 Copilot provider + mock ACP transport |
| Codex provider (app-server) | `providers/codex/index.ts` | `createCodexBackend`：直接驅動 pinned `codex app-server` JSON-RPC，封裝 turn/session、auth、config、skills/MCP、quota/context、tool items 與 approval bridge |
| Codex native controls | `providers/codex/native-controls.ts` | 原生選項、有效設定、managed 限制與 settings confirmation；不保存 project Prefs |
| Codex File Changes | `providers/codex/file-changes.ts` | 操作 label、原文／多 hunk diff／摘要、逐檔穩定 ID 與無損 fallback |
| Provider 路徑顯示 | `providers/display-path.ts` | 依來源路徑語法縮短專案內路徑，不修改內文或原始操作資料 |
| File tool 診斷摘要 | `providers/file-tool-diagnostics.ts` | Claude／Copilot 事件 ID、path、結果形狀與長度；排除內容與命令全文 |
| ACP 共用 toolkit | `providers/acp/` | provider-agnostic ACP runtime：connection/initialize、new/resume/load（load replay suppression）、update translation、permission、capabilities、MCP 與測試 mock |
| Provider 停止後恢復 | `providers/conversation-restore.ts` | 共用恢復嘗試，各 provider 負責 native session 身分及設定讀回 |
| Provider session replacement transaction | `providers/acp/session-replacement.ts` | 以 opaque callbacks 編排 capture、invalidate、reset、establish 與 initialize 的 fail-closed helper |
| Provider registry（identity 單一來源） | `src/shared/agent-providers.ts` | provider key → label / visibility / runtime binding，衍生 `AgentProvider` 與 presentation helpers（見 `context/agent-providers` #36） |
| Backend registry | `backend-registry.ts` | requested provider key → cached backend；test mode 只替換 implementation，不改 identity/cache boundary |
| Provider 純 helper（claude） | `providers/claude/helpers.ts` | claude/index 抽出的 side-effect-free 函式 + types（封閉邊界，只被 claude/ 引用） |
| Turn 路由（claude） | `providers/claude/turn-router.ts` | 純 attribution 狀態機，按順序把 message 分 foreground/server/task lane |
| Provider 純 helper（copilot） | `providers/copilot/helpers.ts` | `resolveCopilotBinary` / `resolveCopilotCommand` / `copilotConfigHome`（`$COPILOT_HOME` per-appId）/ `copilotEnv`（token-env 傳遞）— 只被 copilot/ 引用 |
| Copilot account credit | `providers/copilot/credit.ts` | `fetchCopilotCredit`（SDK `account.getQuota`、config-home auth）+ `normalizeCredit` + `refreshCopilotCredit`（per-host cache-aside、15min TTL、fail-quiet）；turn-end 經 `refreshAccountStatus` hook 觸發，見 `context/agent-providers#26` |
| Copilot 互動登入（device flow） | `providers/copilot/login.ts` | `parseLoginPrompt`（stdout 抽 URL+code 純函式）+ `startLogin`（spawn `copilot login`、env 剝 token、cancel）+ `prefillLoginUrl`（見 `context/agent-providers` #10）。移入 copilot/ 保持 provider 目錄隔離 |
| App skill queue validation | `skill-invocation-client.ts` | Correlated control、timeout、stop epoch；不進 message queue |
| App skill target projection | `providers/skill-invocation.ts` | Target-host canonical path 與 digest 檢查 |
| Provider 共用 helper | `providers/shared.ts` | `stripCwd` / `resolveSkillsPluginRoot` / `projectAppSkills`（idempotent + atomic symlink-to-temp+rename 的 skill projection）/ `readUploadedImageAttachments`（uploaded image path → base64）— 跨 provider 共用純函式 |
| MCP config 消費（解析 + ${VAR}） | `providers/mcp-config.ts` | `loadProjectedMcpServers`：讀 projected `mcp-servers.json` → 驗證 → 對 worker env 展開 `${VAR}` → fail-loud（四家 provider 共用） |
| App-tool bridge（agent-server 端） | `app-tool-client.ts` + `app-tool-tools.ts` | Shelf 工具共用契約（名稱／描述／schema／operation）、參數選取與 main RPC |
| Shelf HTTP MCP adapter | `shelf-mcp.ts` | Antigravity／Copilot／Codex 共用的 stateless HTTP host、工具註冊與 MCP result envelope |
| Shelf MCP authentication | `shelf-mcp-auth.ts` | main bootstrap、endpoint-bound signature 驗證與 Bearer headers |
| Shelf MCP startup lifecycle | `shelf-mcp-lifecycle.ts` | lazy 單次啟動、失敗分類、降級與公開狀態回報 |
| Shelf MCP degradation tests | `shelf-mcp-lifecycle.test.ts` + `shelf-mcp-lifecycle.integration.test.ts` + `shelf-mcp-startup.test.ts` | 單次啟動、授權／listener 失敗、新 lifecycle 恢復與非法請求隔離驗證 |
| Shelf MCP bootstrap tests | `shelf-mcp-auth.test.ts` + `shelf-mcp-bootstrap.test.ts` + `app-tool-client.test.ts` | key／token scope、真實 RPC／HTTP 串接、shutdown 與 request correlation 驗證 |
| Shelf 工具契約測試 | `shelf-tool-contract.test.ts` + `shelf-mcp.test.ts` | Claude／HTTP 的 surface snapshots、操作映射、回傳格式與 HTTP limits |
| Claude Shelf MCP factory | `providers/claude/shelf-tools.ts` | 使用專案 MCP SDK 建立 Claude in-process 工具 server |
| Shelf Claude MCP smoke | `shelf-tool-sdk-smoke.test.ts` | 產品 factory 的 tools/list schema、輸入驗證與 in-memory 呼叫 |
| Log proxy → main | `server-logger.ts` | `serverLog(level,tag,msg,...args)`：args 源頭 flatten 後走 wire `log` 訊息回 main（agent-server 無獨立 observability，見 `contracts/agent-wire-protocol`） |
| ~/.shelf 清理（heartbeat-lease） | `cleanup.ts` | `runCleanupSweep()` 啟動時按 `.heartbeat` lease 回收 version/appId 殘留 |
| 正常關閉單一路徑（reap→dispose→exit） | `shutdown.ts` | `performShutdown()`：由 `rl.on('close')` 與 idle watchdog 共用，先收屍再 dispose 再 exit（見 `context/connection-health` #5） |
| Detached 任務集中收屍 | `reaper.ts` | `reapDetachedTasks()`：enumerate `listReapableTasks()` → 對 running shell 任務呼 `stopTask()`，resilient + 不放 provider dispose |
| Crash-net：Linux `/proc` 原語 | `proc-scan.ts` | 讀 `/proc/<pid>/environ`（env-tag 找孤兒）+ `/proc/<pid>/stat` start-time（owner 生死）+ group-kill；非 Linux no-op（見 `context/connection-health` #6） |
| Crash-net：session lease + 啟動 sweep | `session-sweep.ts` | `SHELF_SESSION` lease 讀寫 + `sweepDeadSessions()`：對 owner 已死的 lease 用 tag 找活著的孤兒 → group-kill |
| Context persistence | `context-store.ts` | `loadContext`/`saveContext`/`deleteContext`/`cleanupOldContexts`，atomic write 到 `~/.shelf/agent-context/` |
| Context persistence 測試 | `context-store.test.ts` | round-trip + Claude resume / Copilot chain |
| Provider types | `providers/types.ts` | `ServerBackend` / `SendFn` / `QueryInput` / `OutgoingMessage` / `ProviderCapabilities`；provider 宣告 Shelf/native permission strategy |
| Slash prefix detection | `src/shared/slash-prefix.ts` | `parseSlashPrefix(prompt)` 共用 helper（provider + renderer 同份） |
| Fake provider | `providers/fake/index.ts` | registered internal provider；可顯式選取，也可在 `SHELF_TEST_MODE=1` 作 requested provider 的 substitute；prompt 走 prefix-matched scenario |
| Fake provider 測試 | `providers/fake/fake.test.ts` | 每個 scenario 的 wire-shape 驗證 + stop/abort 行為 |
| Bundle build | `build.mjs` | esbuild → `dist/agent-server/<version>/index.mjs` 單一 ESM bundle（index/exec/dispatcher 同一 bundle，role 由 argv 選） |
| Copilot provider 測試 | `providers/copilot/{copilot,helpers,login,credit,usage-observation,skill-invocation}.test.ts` | ACP backend wire-shape / native config / restore / login / credit cache / validated ctx display 與診斷欄位驗證 |
| ACP toolkit 測試 | `providers/acp/*.test.ts` | connection/client/translate/permission/capabilities/mcp + mock-agent 驅動的 toolkit 驗證 |
| Dispatcher 單元測試 | `dispatcher.test.ts` | open/close_session / raw relay / reconnect + backoff / inner-ping hung / proc-identity guard / cache 側通道 |
| Model-cache 單元測試 | `model-cache.test.ts` | TTL hit/miss/expiry evict |
| Session-registry 單元測試 | `session-registry.test.ts` | open/get/close + runtimeKey 共享/隔離 |

## Renderer (src/renderer/)

| Intent | File | Role |
|--------|------|------|
| Renderer 樣式載入與根元素設定 | `main.tsx`、`renderer-settings.ts`、`styles/tokens.css`、`styles/base.css` | Token、reset、根字體、主題與控制項繼承 |
| Shelf 自繪 modal | `components/ShelfModalSurface.tsx` | 同文件 top layer 與焦點還原 |
| Agent 歷史圖片預覽 | `components/agent/HistoryImage.tsx` | 歷史附件與 Reply 縮圖的整圖及原始尺寸預覽 |
| Agent Reply 圖片 | `components/agent/ReplyImage.tsx`、main `agent/reply-image.ts` | 在可見範圍讀取經 Project 邊界驗證的 PNG／JPEG |
| Worker 授權 | `main/worker-authorization.ts`、`components/WorkerAuthorizationPrompt.tsx` | 授權請求佇列與 Shell 呈現 |
| Workspace 框架與控制項樣式 | `styles/layout.css`、`styles/workspace-controls.css` | Sidebar、TabBar、Terminal、選單、命令選擇器、右側 dock shell、底部工具列、Worktree 對話框 |
| 設定、內容面板與 Agent 樣式 | `styles/settings.css`、`styles/panels.css`、`styles/agent.css` | Folder Picker、Settings、Project Edit、SSH、Notes、Skills、Web、Backup、MCP、Agent 對話與狀態列 |
| App 級浮層與委派樣式 | `styles/overlays.css` | 權限、Worktree 掃描、退出及連結預覽浮層，共用互動動畫與 Autopilot／Delegation |
| Root 元件 / Event handler 中樞 | `App.tsx` | Project mutation/recovery coordinator、集中 event bus side effects 與 split view rendering 中樞 |
| 委派投影與中央副作用 | `delegationStore.ts`、`delegation-events.ts`、`components/agent/AutopilotPanel.tsx` | Parent 共用授權與 child 列、snapshots／picker state 與 App 掛載的 IPC、確認、跨 View 定位協調 |
| Autopilot 右側欄 | `components/AutopilotSidebar.tsx`、`components/agent/AutopilotPanel.tsx`、`delegationStore.ts` | App 層按 parent View 呈現專案名稱、worker、報告及 owner 操作 |
| Worker ↔ Note 導覽 | `work-note-navigation.ts`、`components/WorkNoteLinks.tsx`、`components/NotesView.tsx` | 驗證當前指派、定位既有 Agent View 或 root Note、交接焦點與定位過場 |
| Stop delegation 確認 | `renderer/components/agent/StopDelegationDialog.tsx` | Shell 居中確認 |
| 委派雙端 UI／選擇器 | `components/agent/DelegationPanel.tsx` | main 列表、輸入區上方承接狀態及 worktree View 選擇 |
| Store facade | `store.ts` + `store-core.ts` | `useSyncExternalStore` facade、跨 project/UI slice publish/subscription 核心 |
| Terminal lifecycle state | `store-terminal-lifecycle.ts` | per-tab initialization presentation phase 與 dispose cleanup actions |
| Project reactive state | `store-projects.ts` | Canonical projects + runtime-by-id reconcile 成 flat readonly `ProjectView`，並管理 tabs/selection/health/notices |
| UI/settings state | `store-ui.ts` | Settings 與 renderer panel/overlay visibility state |
| Process memory renderer sync | `process-memory-sync.ts` | 依顯示設定啟停 listener-first hydration，將完整摘要寫入獨立 store |
| Renderer leaf stores | `store-process-memory.ts`, `store-update-status.ts`, `store-connection-health.ts`, `store-terminal-lifecycle.ts` | 分別訂閱記憶體摘要、更新狀態、連線健康與個別 Terminal 初始化狀態，不發布全域 store 版本 |
| Renderer project operation adapter | `projects-repository-client.ts` + `project-mutation-coordinator.ts` | App-private stateless IPC client與 durable mutation→authoritative refresh orchestration |
| Project mutation recovery | `project-mutation-recovery.ts` | Pre-commit Retry 與 post-commit refresh-only Retry/Cancel 分流 |
| Event bus | `events/` (`bus.ts` / `types.ts` / `ipc-agent.ts` / `index.ts`) | pub/sub + 類型化 `agent:*` vocabulary + IPC↔bus 適配層 |
| 快捷鍵系統 | `hooks/useKeybindings.ts` | combo string 對應 action，支援參數化 action |
| Paste/drop 上傳 hook | `hooks/useAttachmentPaste.ts` | paste/drop/upload pipeline + file size check |
| Agent send attachment helper | `utils/agent-send-attachments.ts` | renderer-local image preview data URL 與 provider-bound uploaded `AgentAttachment` payload 分離 |
| Terminal 渲染 | `components/TerminalView.tsx` | xterm.js cache；可見分頁啟用游標閃爍與 WebGL；共用 PTY 訂閱依 tab ID 轉送輸出、退出及初始化事件；paste hook 與 unread badge |
| Agent 初始化設定欄位恢復 | `../shared/agent-init-recovery.ts` + `agent-model-recovery.ts` | 結構化恢復 metadata、保存指定 Prefs 刪除後重試的中央交易 |
| Shelf 工具啟動失敗警告 | `components/agent/ShelfMcpBanner.tsx` | 依 per-tab startup status 顯示不可關閉警告 |
| Agent 對話 UI | `components/AgentView.tsx` + `components/agent/{MessageList,InputZone,StatusBar,DecisionPanel,PlanPanel,AuthPane,ConnectionOverlay}.tsx` + `components/agent/permission-control-view.ts` + `agentTabStore.ts` + `agentTabSubscriptions.ts` + `agent-message-builder.ts` + `tab-teardown.ts` | AgentView 是 layout coordinator；permission UI 只依 capability strategy/descriptor 選 canonical 或 native controls，不依 provider identity；有效設定與 explicit Prefs 分開。domain state 在 per-tab store，真正 teardown 才清 state |
| Agent 唯讀諮詢 UI | `consultationStore.ts`、`components/agent/{ConsultationBar,ConsultationInspectPanel}.tsx` | 依 owner tab 訂閱諮詢列與 transcript，合併歷史與即時事件，並在 Agent 工作區內顯示唯讀檢視 |
| Agent 輸入來源標示 | `components/agent/AgentInputSourceHeader.tsx` | 共用 timeline／pending chip 的歷史 Telegram 標籤與 Agent 發送時名稱 |
| Agent 補全浮層 | `components/agent/{InputZone,FileMentionMenu,SlashMenu}.tsx` + `components/agent/use-completion-menu-scroll.ts` + `styles/agent.css` | Composer 管理補全狀態，@ 與 / 共用歷史區定位及清單內捲動 |
| Web tab（登入、瀏覽與文件預覽） | `components/WebTabView.tsx` | 網址列、Web guest 與遠端專案的本機來源標記 |
| Web.fetch 授權 popup | `components/WebPermissionPrompt.tsx` | app 層全域 popup，防偽 origin 顯示 + allow once/always/deny（由 `src/main/authorization.ts` 管理呈現） |
| browser_open 確認 popup | `components/BrowserOpenPrompt.tsx` | app 層全域 popup，只有 Open/Deny（不記住），由 app 授權 broker 驅動，核准後 `web:open-tab` 送往專案 owner |
| External URL intent popup/state | `components/ExternalUrlIntentPrompt.tsx` + `store-external-url-intent.ts` | app-global FIFO presentation，Copy 預選，回傳 Copy/Open/Cancel 並顯示精確來源/目的地/URL |
| Read-only link preview | `components/LinkPreview.tsx` | 剪貼簿回饋、inert file content、行號與本機文件 Web tab 入口 |
| Copy icon | `components/CopyIcon.tsx` | 連結預覽與 Agent 訊息共用的複製圖示 |
| Web session/grant 管理 | `components/settings/WebSettingsTab.tsx` | Settings → Web 的跨專案登入 session 與各專案 fetch / download 授權管理 |
| Config 備份/複製 UI | `components/BackupView.tsx` + `components/BackupPreview.tsx` + `backup-panel-store.ts` + `events/backup.ts` + `App.tsx` central handlers | Back up 與 Import 共用右側面板，分別管理設定、固定來源、選取、內容比對和唯讀差異。 |
| App 層 MCP server 管理 | `components/McpView.tsx` | BottomBar 插頭開啟 MCP 右側欄。共用標題列放置說明與新增，清單主列開啟編輯，列尾選單提供移除。見 [mcp#15](context/mcp.md#mcp15--mcp-server-list-and-focus) |
| 選擇面板 | `components/SelectionPanel.tsx` | Bottom-anchored 單題 N-way 選單，permission popup + config picker 共用 |
| Picker 面板 | `components/PickerPanel.tsx` | Bottom-anchored 多題互動 form（AskUserQuestion / elicitation 共用） |
| Bottom bar（全寬 app footer） | `components/BottomBar.tsx` | App 層全寬狀態列：connection/cwd、App/Runtime/Agents memory、version 與 app panel toggles |
| 待處理清單 | `attention-queue.ts`、`components/AttentionQueue.tsx`、`src/main/attention.ts`、`src/main/attention-registry.ts` | 本地阻塞投影、全 App 排序與視窗移交、底欄與獨立視窗工具列入口。見 [renderer-shell#6](context/renderer-shell.md#renderer-shell6--待處理清單) |
| Memory rollup formatting | `components/MemoryDisplay.tsx` | footer/per-tab summary selection primitives 與 MiB/GiB display formatting |
| Worktree scan feedback | `components/WorktreeScanWarning.tsx`, `App.tsx`, `store-projects.ts` | Main warning/Rescan, missing-child state page, central scan application and runtime status |
| Sidebar | `components/Sidebar.tsx`、`agentTabStore.ts` | Project 列表、connected-only filter、拖曳排序、右鍵選單、worktree branch、Agent 狀態圓點與連線異常插頭 |
| Tab bar | `components/TabBar.tsx` | 可水平捲動的分頁、色彩、排序、重命名、未讀與 + |
| 選單邊界 | `menu-position.ts` | 側欄與 TabBar 選單共用的視窗座標計算 |
| Agent provider icons | `components/AgentProviderIcon.tsx` + `assets/agent-providers/README.md` | Provider 本地 SVG 映射、fallback、素材來源及授權紀錄 |
| 快速指令選擇器 | `components/CommandPicker.tsx` + `quick-command-target.ts` | ⌘P overlay，過濾 + Terminal-only target resolution/refusal + 執行 per-project 快速指令 |
| 開發工具面板 | `components/DevToolsPanel.tsx` | ⌘D 右側 panel，Base64/JSON/URL/UUID/Timestamp/Hash 工具 |
| 資料夾選擇器 | `components/FolderPicker.tsx` | 空工作區的 Open a project folder、側欄 New project 與開啟專案快捷鍵共用此入口。預設 Local 瀏覽，管理環境切換和對話框生命週期 |
| 資料夾瀏覽器 | `components/FolderBrowser.tsx` | 管理目錄請求、搜尋、breadcrumb 及選取，依 effective target 分流為 reopen-existing 或 add intent |
| SSH 設定與預檢 | `components/folder-picker/SshConnectionForm.tsx` + `ssh-project-connect.ts` | 行內連線結果、recent server 焦點、既有專案共用認證與 host-key 確認 |
| 頁內搜尋 | `components/SearchBar.tsx` | terminal tab 走 xterm SearchAddon；agent/web tab 走 main findInPage（`shelfApi.find`）+ 命中計數 |
| Settings 面板 | `components/SettingsPanel.tsx` | 左側 tab 分頁（General / Appearance / Agent / Worktree / Web / Shortcuts）；Backup 是獨立右側 operation panel，不在 Settings |
| 顯示設定 | `components/settings/AppearanceSettingsTab.tsx`、`components/settings/FontSettings.tsx` | Settings → Appearance 集中管理主題、字型、Terminal 與 Agent Chat 顯示設定 |
| Agent Profiles | `components/settings/AgentSettingsTab.tsx`、`src/shared/agent-profiles.ts` | 共用 Worker 與 Consultant 的設定、名稱驗證、遷移及角色解析 |
| Settings 表單驗證 | `components/settings/validation.ts`、`components/settings/SettingsNumberField.tsx` | 跨分頁欄位驗證與數值輸入 |
| Settings 草稿合併 | `src/shared/settings-draft.ts` | 將草稿欄位變更套到最新設定，Agent Profiles 依穩定 ID 合併 |
| Worktree 建立 | `components/WorktreeDialog.tsx` + `../shared/worktree-child-config.ts` | 顯示 target 與 root Notes、接收 branch/note/agent prefill；共用 startup options、provider/非空驗證，依獨立 Agent/Terminal 選擇建立 fresh sub-project |
| Worktree 關閉 gate | `components/WorktreeCloseGate.tsx` | Finish/Abandon gate：note preflight、Only merge、Abandon note discard confirmation、teardown 與 completion event |
| Project-level notice banner | `components/ProjectNoticeBanner.tsx` + `project-notice.ts` | Project success and warning notices with latest-wins, dismiss, and pauseable expiry |
| Search Everywhere overlay | `components/SearchEverywhere.tsx`、`search-everywhere/` | Provider 註冊、模糊比對、查詢取消、作用中視窗摘要發布與跳轉 |
| Search Everywhere button | `components/SearchEverywhereButton.tsx`、`components/BottomBar.tsx`、`App.tsx` | 主視窗底部與獨立專案視窗工具列共用按鈕，在所在視窗開啟搜尋 |
| Saved SSH project connection | `App.tsx`, `ssh-project-connect.ts`, `components/SshProjectConnectError.tsx` | Sidebar connect, host-key confirmation, and project-scoped password retry |
| 刪除確認 | `components/RemoveConfirmDialog.tsx` | Remove project 確認 modal，可勾選清理 worktree files |
| Notes 面板 | `components/NotesView.tsx` | 右側共用 root Notes 清單、編輯器、篩選、附圖和舊 App 唯讀入口 |
| Notes 文字匯入對話框 | `components/NotesImportDialog.tsx` | 本機多選確認、遠端資料夾瀏覽、部分失敗與圖片提示 |
| Skills 面板 | `components/SkillsView.tsx` | 右側 panel，app 層 Agent Skills 管理（master-detail md 編輯器 + lock toggle + enable/disable mount toggle） |
| Quick Note overlay | `components/QuickNoteOverlay.tsx` | ⌘⇧N floating textarea，送到當下 active project（支援貼圖） |
| Note 圖片縮圖 | `components/NoteImage.tsx` | 共用縮圖元件，讀取筆記範圍的附圖或顯示 Quick Note 暫存 Blob |
| Notes Trash | `components/NotesTrashView.tsx` | Trash 清單、唯讀預覽、還原及永久刪除 |
| Clipboard / drop 解析 | `utils/parse-data-transfer.ts` | 純 parser，`DataTransfer → PastedItem[]`（paste/drop 共用） |
| 右側 panel 共用內容 | `components/PanelContent.tsx`、`styles/panel-content.css` | 空狀態、動作與篩選工具列、清單列與狀態 badge。功能佈局放在各領域樣式表 |
| 右側 panel 共用外框 / resize | `components/RightPanel.tsx`、`components/ResizeSeparator.tsx` | 各右側 panel 共用的 aside shell、width policy、header 與 drag lifecycle，分隔線與 Sidebar 共用鍵盤調寬 |
| 右側面板內頁 | `components/RightPanelDetail.tsx` | 共用捲動內容、收合標題、資訊選單與底部動作列 |
| Notes 預覽文字 | `utils/note-preview.ts` | 解析預覽標題並收起有效的 Markdown frontmatter |
| 右側 sidebar toggle | `store.toggleRightSidebar(feature)` | Autopilot/Notes/Skills/MCP/Backup/DevTools 各 panel 共用的 toggle action |
| Overlay 關閉手勢與 Escape 優先序 | `utils/renderer-overlay.ts` | 判斷可見的全域選單、預覽和對話框，處理 backdrop 與對話框鍵盤事件 |
| 工作區 Tab 焦點規則 | `utils/workspace-tab.ts` | 攔住瀏覽器循序巡覽，提供表單欄位循環 |
| Tooltip 快捷鍵 helper | `utils/format-keybinding.ts` | 純函式 `formatCombo` / `tooltipWithShortcut` |
| Project 編輯面板 | `components/ProjectEditPanel.tsx` + `tab-default-template.ts` | 改名、init script、typed startup tabs、Terminal-only quick commands、runtime tab → default template、Clear uploaded files |
| Agent UI 訊息持久化 | `storage/agent-history.ts`、`storage/agent-history-migration.ts` | SQLite IPC、hydration 與一次性 IndexedDB 遷移 |
| 未引用 Agent View 回收 | `agent-view-cleanup.ts` | Default／runtime 引用保護、等待 teardown 與 history-before-metadata 清理 |
| Canonical Agent message type | `src/shared/types.ts` (`AgentMessage`) | 9-variant 渲染原語 discriminated union（inline + fold_* 卡片類） |
| Agent 訊息預覽溢出量測 | `src/renderer/components/AgentMessage.tsx`、`src/renderer/components/agent-message-resize.ts` | 程式碼、diff 與命令輸出共用 ResizeObserver，同一通知批次內每個量測 callback 只執行一次 |
| Command execution outcome | `src/shared/agent-execution.ts` | 共用 fold_code 狀態、wire 驗證與 terminal 更新保護；provider 正規化、main/builder/store/history 共用 |
| Inline SVG icon | `components/icons.tsx` | 手繪原創 line icon（24x24，`strokeWidth={2}`，`currentColor`），供 footer、面板、對話框與狀態圖示共用 |
| 主題定義 | `themes.ts` | 內建主題的 Terminal、UI 與狀態色。強調色底上的文字用 `--on-accent`，錯誤、警告與成功文字用 `--agent-error`、`--agent-warning`、`--agent-success`。 |
| Window API 型別 | `env.d.ts` | `window.shelfApi` TypeScript 宣告 |
| 清除歷史 | `components/agent/ClearHistoryButton.tsx` | 清除 Agent View 歷史的操作入口 |
| React entry | `main.tsx` | 主視窗 renderer 在初始化文件根樣式後掛載 |

## Shared (src/shared/)

| Intent | File | Role |
|--------|------|------|
| Provider 與 worker 型別 | `antigravity.ts`、`autopilot.ts`、`codex-worker-permission.ts` | Antigravity 平台及通訊契約、工作角色與 Codex worker 權限 |
| Antigravity runtime 與登入碼驗證 | `antigravity-runtime.ts`、`antigravity-login-code.ts` | Main 與 agent-server 共用 macOS artifact pin，AuthPane 可獨立匯入登入碼驗證函式 |
| Agent idle teardown | `agent-idle-teardown.ts` | Main 與 executor 的閒置回收確認 |
| 帳號額度與設定控制 | `account-quota.ts`、`agent-config-control.ts` | 額度傳輸、設定控制與請求對帳訊號 |
| SSH 失敗分類 | `ssh-connect-failure.ts` | 連線失敗分類與提示 |
| 通用型別 | `types.ts` | Connection / AppSettings 與非 project-domain shared payloads |
| File Diff body | `agent-diff.ts` | Legacy 字串／多 hunk 契約與跨 main、renderer 共用的完整 body 驗證 |
| 共通 Agent 輸入 | `agent-input.ts` | Message／source／replyRequirement、factory 與跨 process 純驗證 |
| Skill 檔名與控制標記 | `skill-files.ts` | Skill 主檔名、鎖定與停用標記 |
| Agent 提交結果契約 | `agent-submission.ts` | 可序列化 success／typed error 與 queue projection 常數 |
| Agent queue 取消契約 | `agent-queue-cancel.ts` | 取消 RPC 的 wire 常數、timeout 與權威結果型別 |
| Canonical project contract | `projects.ts` | `Project` / `ProjectCreateInput` / `ProjectDeleteResult` / readonly helper |
| Project mutation contracts and draft comparison | `project-mutations.ts` | Named mutation tags、editable fields、result 與 changed-field structural comparison |
| Agent preference report comparison | `agent-pref-report.ts` | Shelf capability report 與 saved prefs 的純比較，保留 native confirmed-patch 邊界 |
| Project effective target identity | `project-target.ts` | Connection identity + lexical cwd normalization 的純比較 helper |
| IPC channel 常數 | `ipc-channels.ts` | 所有 IPC channel name 常數 |
| Process memory contracts | `process-memory.ts` | wire type、role、timing、source/summary shape 與 connection scope identity |
| Cross-platform process memory adapter | `process-memory-sampler.ts` | host snapshot normalization與 dispatcher/exec process-tree classification |
| Named channel log policy | `channel-log.ts` | retained log channel名稱與天數政策 |
| App 層 MCP 型別 + 驗證 | `mcp.ts` | `McpServerBlock`/`McpServersFile` + 純 validator(main store 與 agent-server loader 共用，不 pull electron） |
| Shelf MCP contract | `shelf-mcp.ts` | endpoint／grant／startup status 型別、跨層常數與 canonical signing payload |
| Shelf 檔案 placement 規則 | `shelf-paths.ts` | `shelfPlacement(type,ctx)` closed allowlist + `ShelfFileType*` 常數(transport 與 agent-server 共用單一路徑規則） |
| 專案 env 純 helper | `project-env.ts` | `EnvMap`、`SHELF_RESERVED_ENV`、`isReservedEnvKey`/`validateEnvKey`、`applyEnvMap`（本機 merge、PATH-merge）、`buildEnvExportPrefix`（遠端 export 前綴）；main + renderer 共用 |
| External URL intent contract | `external-url-intent.ts` | source/decision/destination types、allowlist/length limits與不回顯 URL 的純 validation |
| External URL terminal protocol | `external-url-osc.ts` | external-url route 的 bounded payload encoder/decoder 與相容常數 |
| Shelf OSC router | `shelf-osc.ts` | OSC 6973 的 bounded chunk-safe shared router，按 route 保留/攔截原始 PTY bytes |
| Terminal initialization protocol | `terminal-init-osc.ts` | nonce/phase/result payload、opaque runner tokens 與 OSC encode/decode validation |
| Logger | `logger.ts` | 統一 log 模組，支援 file writer / log level / env override |
| Agent tab log id | `tab-id.ts` | `formatTabLogId()` 保留完整 renderer tab id，讓跨 main/renderer log 可精確 grep 對帳 |
| 預設值 | `defaults.ts` | DEFAULT_SETTINGS, DEFAULT_KEYBINDINGS |
| Slash prefix parser | `slash-prefix.ts` | `parseSlashPrefix(prompt)`，provider + renderer 同份 |
| Permission control contract | `permission-controls.ts` | Shelf/native strategy、native mode/permission/approval descriptor 與 config-edit key 的單一來源 |
| Web session 常數/型別 | `web-session.ts` | `WEB_SESSION_PARTITION`、`WEB_FETCH_TOOL`/`isWebFetchTool`、`BROWSER_OPEN_TOOL`/`isBrowserOpenTool`、`WebFetchRequest/Result`、`WebPermissionMeta`、`BrowserOpenMeta`/`BrowserOpenDecision` |
| 單元測試 | `slash-prefix.test.ts` | `parseSlashPrefix` 邊界 case 覆蓋 |

## Config / CI

| Intent | File | Role |
|--------|------|------|
| Path alias 定義 | `aliases.ts` | `@shared` alias 的單一來源，vite/vitest 共用 |
| Build 設定 | `vite.config.ts` | Vite + electron plugin、manualChunks、node-pty external |
| External URL launcher assets | `resources/external-url-launcher/` | bundled POSIX、PowerShell 與 Windows command-wrapper launchers |
| 單元測試設定 | `vitest.config.ts` | 獨立 vitest config（不繼承 vite.config.ts） |
| 套件 / 打包設定 | `package.json` | electron-builder config、scripts、dependencies |
| Git 提交訊息 | [commit-msg](../.githooks/commit-msg)、[驗證模組](../scripts/validate-commit-msg.mjs) | npm `prepare` 設定 repo 的 `core.hooksPath` 為 `.githooks`，提交時檢查標題、空行與內文 |
| CI/CD | `.github/workflows/build.yml` | Tag push → 三平台 build → GitHub Release |

### npm scripts

| Script | 用途 |
|--------|------|
| `dev` | 開發模式（NODE_ENV=development，userData 加 `-dev` 後綴隔離） |
| `build` | Vite build + agent-server esbuild bundle，產出 `dist/` |
| `postinstall` | 重建 Electron 原生模組並準備 PTY helper |
| `lint` / `check` | ESLint；check 另執行型別檢查 |
| `test:remote-preview` | 遠端預覽 Playwright 專案 |
| `test:agent-deploy` / `test:agent-deploy-ssh` / `test:agent-deploy-wsl` | Docker、SSH 與 WSL 的 agent 部署驗證 |
| `typecheck` | `tsc --noEmit` 型別檢查 |
| `test` | 依序執行 check（lint、typecheck）、unit、e2e、docker、ssh。其他專用入口需個別執行 |
| `test:unit` | vitest 單元測試 |
| `test:memory-host` | 真實 host process-memory adapter integration（macOS/Linux ps；Windows PowerShell/CIM） |
| `test:e2e` | Playwright E2E 測試（自動 build，NODE_ENV=test 隔離 userData；解除繼承的 `ELECTRON_RUN_AS_NODE`，見 `deployment#6`） |
| `test:docker` | Docker connector E2E 測試 |
| `test:ssh` | SSH connector E2E 測試 |
| `test:wsl` | WSL connector E2E 測試（Windows-host-only；起 `wsl` project，需 wsl.exe） |
| `pack` | build + `electron-builder --dir`，產出 unpackaged app |
| `dist` | build + `electron-builder`，產出 packaged installer |
| `dist:mac` | 同 `dist`，限 macOS |
| `dist:win` | 同 `dist`，限 Windows |
| `dist:linux` | 同 `dist`，限 Linux |

### Tests

| Intent | File | Role |
|--------|------|------|
| E2E helpers | `e2e/helpers.ts` | Playwright fixture、per-worker tempdir userData 隔離、agent helper（預設 `SHELF_TEST_MODE=1`） |
| Electron E2E 啟動 | `e2e/launch-electron.ts` | 共用 fixture、獨立啟動及 connector fixture 的 launcher，於 macOS 預載 `e2e/macos-accessory.cjs` |
| 手動 Agent probe 輸入 adapter | `scripts/agent-input.mjs` | 以 esbuild 載入正式 factory，為 bundle smoke／spike 建立共通 Message |
| E2E 測試 | `e2e/agent-picker.spec.ts` | Picker_request 全鏈（single/multi/cancel/free-text），fake provider |
| E2E 測試 | `e2e/agent-flows.spec.ts` | permission / stream / fold 卡片 / auth_required / 互動 device-flow 登入（button→code→cancel）/ error / Esc stop，fake provider |
| E2E 測試 | `e2e/app-startup.spec.ts` | App 啟動、sidebar 驗證 |
| E2E 測試 | `e2e/project-creation.spec.ts` | 建立/reopen project、connect、tab、terminal output與 legacy duplicate first-match |
| E2E 測試 | `e2e/features.spec.ts` | Search、settings、project edit、dev tools、快捷鍵 |
| E2E 測試 | `e2e/config-bootstrap.spec.ts` | Config 損毀 bootstrap dialog（quit / backup & continue） |
| Agent history 退出驗證 | `e2e/app-exit.spec.ts` | Quit／關窗重啟恢復、partial 中斷、保存失敗取消／重試與無回應明確退出 |
| E2E 測試 | `e2e/config-backup.spec.ts` | Backup operation panel 的 config gating、tab/session state、Backup checklist 與 Import source/selection/apply flow |
| E2E 測試 | `e2e/init-script.spec.ts` | Init script 不重複顯示 |
| Connector 測試 | `e2e/connector/ssh.spec.ts` | SSH connect/multiplex/file upload + clearUploads |
| Connector 測試 | `e2e/connector/docker.spec.ts` | Docker exec spawn / file upload / clearUploads |
| Connector 測試 | `e2e/connector/wsl.spec.ts` | WSL file upload + clearUploads（Windows-only `wsl` project，`test.skip` 非 win32）|
| Connector 測試 | `e2e/local-upload.spec.ts` | Local connector upload：落地 `.tmp/shelf` + non-clobber `.gitignore`（預設 `e2e` project，到處跑）|
| 單元測試 | `src/main/updater-state.test.ts` | Updater reducer 21 個 transition 測試 |
| 單元測試 | `src/main/file-transfer.test.ts` | 純函式 + local fs 行為 |
| 單元測試 | `src/main/user-data-path.test.ts` | `applyUserDataIsolation()` 五個分支 |
| Project repository/persistence 單元測試 | `src/main/projects/*.test.ts` | Codec、File I/O、persistence、repository、cleanup 與 provider lifecycle matrix |
| Project editor consistency E2E | `e2e/project-edit-consistency.spec.ts` | Runtime draft preservation、background field isolation、conflict 與 save/refresh recovery |
