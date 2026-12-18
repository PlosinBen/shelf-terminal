# Shelf Terminal

> English: [README.md](./README.md)

跨平台、以專案為單位的終端機管理工具，以 Electron 打造——從 tmux 替代方案成長而成的 Agent 工作台。

![Shelf Terminal 工作區總覽](docs/images/hero-workspace.png)

## Shelf 是什麼

Shelf 是一個以專案為核心的終端機管理工具，圍繞單一心智模型設計：每個專案綁定一個目錄與執行環境（Local、SSH、Docker 或 WSL），並在同一個空間內管理該專案的所有終端機、CLI Agent 對話、筆記與變更檢視。

專案級終端機管理仍是核心底座——讓 10+ 個跨專案終端機井然有序，不需手動整理視窗與 session。建立在同一套專案模型之上，Shelf 進一步整合了專用的 Agent 工作台（Claude Code、Copilot CLI、Codex、Antigravity）、Git worktree 委派、唯讀顧問審查與輕量開發小工具，讓日常 CLI 工作流集中在同一介面完成。

## 為什麼會有 Shelf

Shelf 起因於長期在 macOS、Windows（WSL）、SSH 主機與 Docker 容器間重度使用 tmux 的經驗。雖然 tmux 搭配外掛已能補齊大部分的 session 保存需求，但在多台機器與不同作業系統之間維持一致的快捷鍵、外掛與操作習慣，仍會隨時間逐漸漂移。當開發工作流轉向以 CLI 為主、同時並行多個專案並搭配 AI coding agent 時，終端機層的操作順手度成為核心瓶頸。

CLI agent 也帶來另一層摩擦：在終端機內雖然強大，但多行 prompt 編輯、回頭修改前段文字與檢視長篇輸出，體驗仍與一般編輯器落差明顯。隨著 agent 在日常工作中的比重越來越高，Shelf 從終端機管理工具自然演進為 Agent 工作台，並內建 Notes 與 DevTools 以減少切換外部小工具的成本——同時守住一條明確邊界：**Shelf 不是 IDE**。

## 設計原則：保存狀態，而非程序（Persists State, Not Processes）

Shelf 刻意將**工作區狀態**與**作業系統活程序**分開處理：

- **Shelf 保存的內容**：專案定義、環境設定、預設分頁範本、Quick Commands、Agent 對話歷史（SQLite）、尚未移除的唯讀顧問與對話紀錄、Notes、App 層 Skills／MCP 設定，以及 Search Everywhere 最近專案紀錄。
- **Shelf 不保存的內容**：在結束 App 或連線中斷時維持前景執行中的 shell 程序。

唯讀顧問的休眠機制正是這條原則的直接示範：顧問完成一輪回覆並閒置五分鐘後，Shelf 會釋放背後的 CLI 程序並將該筆諮詢標示為 **Sleeping**，但本機仍完整保留對話紀錄，即使關閉分頁、中斷專案連線或重啟 Shelf 都不會遺失；需要追問時再按需喚醒程序接續原對話。

## 適合誰用

Shelf 針對的不是特定職務（前端／後端／SRE 皆適用），而是一種**工作流型態**：

**適合的工作流**：
- **多專案並行**：日常同時推進多個 repo、Git worktree 與執行環境，頻繁切換上下文
- **CLI 為主**：以終端機與 CLI agent 作為主要工作面，IDE／Editor 退居程式碼閱讀與輔助角色
- **重度 Agent 協作**：常駐使用 Claude Code、Copilot CLI、Codex 或 Antigravity 進行開發與審查
- **跨環境日常開發**：在 macOS 與 Windows（WSL）桌面上工作，將 Local、SSH、Docker、WSL 視為同等一等公民

**不適合的情境**：
- **尋找整合式 IDE**：如果你期待單一視窗內建 file tree、LSP、debugger、重構工具與完整圖形化 Git 介面，VS Code 或 JetBrains 才是合適的選擇。Shelf 專注在編輯器之外的終端機與 Agent 層。
- **需要伺服器端 Detachable Session**：如果你的工作流要求遠端長時執行程序在網路斷線或用戶端關閉後仍於多工器層存活，應繼續使用 `tmux`（或在 Shelf 的終端機分頁內執行 `tmux`）。

## 典型工作流

常見配置會在側欄掛載 10+ 個專案，只連線當下正在處理的幾個。工作節奏以**高頻切換**為主——當一個專案或 worktree 的 agent 正在執行時，透過 Search Everywhere（`Cmd/Ctrl+Shift+F`）或快捷鍵跳到另一個專案繼續處理，完成後再切回檢視結果。

| 介面 | 定位 |
|------|------|
| Terminal | 跨 Local、SSH、Docker、WSL 的核心終端機操作面 |
| Agent View | 專用多行輸入框、串流歷史、工具授權與 session 控制 |
| Notes | 根專案與各 worktree 共用 Markdown 筆記與附圖，可記錄決策、追蹤進度與交接工作 |
| DevTools | 內建 Base64 / JSON / URL / UUID / Timestamp / Hash 常用工具 |

## 核心優勢

1. **極低摩擦的工作區切換** — 透過 Search Everywhere（`Cmd/Ctrl+Shift+F`）、側欄或快捷鍵，跨專案、Git worktree 與獨立視窗的活分頁即時跳轉，不需手動維護多工器視窗清單。

   ![Search Everywhere 跨專案與分頁快速跳轉](docs/images/search-everywhere.png)

2. **貼近編輯器的 CLI Agent 輸入體驗** — 支援多行草稿編輯、回頭修改前段文字、貼上檔案／圖片、`@` 檔案路徑補全、`!` shell 指令與訊息排隊。

   ![Agent View 多行輸入框與檔案補全](docs/images/agent-workbench.png)

3. **直接在專案所屬環境中執行** — Terminal 指令與 Agent 皆在專案連線指定的環境（本機、SSH 遠端主機、Docker 容器或選定的 WSL 發行版）中執行，直接操作該環境的檔案與工具鏈。

## 安全邊界

Shelf 以精簡且可審查的安全邊界為設計前提，適合受管環境進行程式碼與架構檢視：

- 工作區所有連線與操作僅透過環境既有的本機 pipe、SSH、Docker 或 WSL 通道進行，完整沿用既有身分認證、網路隔離與權限控管。
- Shelf 不開設對外網路監聽 port，亦不引入外部遠端中繼（relay／tunnel）服務來操控工作環境。
- **僅使用原生 Provider 認證**：所有 Agent 登入皆完全依賴各 provider 官方 CLI／SDK 的原生認證流程，Shelf 不擷取、不代存、不轉發任何 OAuth token 或 API key。Copilot 與 Codex 在 per-app 獨立設定目錄中執行，與獨立 CLI 憑證分開；Claude Code 與 Antigravity 直接使用官方 CLI／SDK 原生認證（Antigravity 的 Shelf 設定與對話資料另存於 per-app 隔離目錄）。
- 新增能力上線前均審視資料流、授權範圍與連線機制。

註：目前發布的安裝檔**尚未進行程式碼簽章**（詳見 [macOS — 未簽名 App](#macos--未簽名-app)），亦未宣稱任何第三方企業合規認證。

## 功能列表

- **Project-based** — 每個 project 綁定一個資料夾，可開多個 terminal tab
- **Lazy connect** — project 載入時不自動連線；點擊或按 Enter 才開 terminal
- **Terminal tabs** — per-project tab，底層是真實 pty process（node-pty + xterm.js）
- **Agent tabs** — 在獨立分頁跑 Claude Code、Copilot CLI、Codex 或 Antigravity。輸入框支援多行編輯、貼上長 prompt、`@` 檔案路徑補全與 `!` shell 指令。
- **Autopilot** — 讓 agent 把任務委派給另一個 agent（worker）。每個 worker 在獨立的 Git worktree 工作，你可以在 Autopilot 側欄集中查看進度與回報。
- **唯讀顧問** — 請另一個 agent 在同一個專案審查設計或尚未提交的變更，直接在原對話查看顧問的意見。
- **Search Everywhere** — `Cmd/Ctrl+Shift+F`（或點擊底部工具列／獨立視窗搜尋鈕、macOS `Edit → Search Everywhere…`），支援 fuzzy 與多詞複合查詢，跨專案、Git worktree 與各視窗活分頁快速跳轉，並持久化最近專案紀錄
- **Web tabs** — 在分頁裡開網頁與 terminal 並列（在遠端專案顯示 `Local` 標記以區分本機網路與瀏覽器登入態），並支援於隔離分頁預覽本機與遠端的 Markdown、HTML 與圖片
- **Git 變更檢視面板** — 唯讀右側面板，跨本機、SSH、Docker 與 WSL 查看未提交變更、近期 commit 與按需單檔 diff
- **專案獨立視窗** — 可將一個專案的整組分頁移到獨立視窗，方便在不同螢幕並排工作。移出或收回主視窗時，終端機工作與 Agent 對話都能接續。
- **Split pane** — project 內可左右分割
- **SSH / Docker / WSL** — 透過 SSH 連遠端（ControlMaster multiplex、密碼驗證）、Docker 容器或 WSL（distro 下拉選單）
- **主題** — 8 個內建主題（Catppuccin Mocha/Latte、Dracula、Nord、Tokyo Night、Fern、Saffron、Orchid）
- **Terminal 搜尋** — 搜尋 scrollback buffer
- **Tab 管理** — 雙擊重命名、拖拉排序
- **Tab badge** — 背景 tab 有新輸出時顯示未讀指示
- **Project 管理** — 拖拉排序、右鍵選單（Edit、Connect/Disconnect、Close）
- **Init script** — 每個 project 啟動指令（例如 `conda activate`、`source .venv/bin/activate`）
- **環境變數** — 為各專案的 Terminal 和 Agent 設定環境變數，支援本機、SSH、WSL 和 Docker。
- **預設 tabs** — 每個 project 可定義啟動時自動開的 tab，各自有啟動指令
- **自訂快捷鍵** — 可在 Settings → Shortcuts 調整應用程式快捷鍵
- **檔案 paste / drag-drop** — 拖放或貼上任何檔案到 terminal；Shelf 上傳到 `<projectCwd>/.tmp/shelf/` 並輸入路徑（支援 local、SSH、WSL、Docker）
- **背景通知** — 長時間指令在 Shelf 失焦時跑完，跳系統通知
- **Settings** — 字型、主題、scrollback、快捷鍵、log level，持久化到 `settings.json`
- **設定備份與複製（Config backup & copy）** — 透過 Git 備份與跨機器複製選定的 App 層設定、Skills 與 MCP server 設定
- **Logging** — 日期分檔的 log，可設定 level（off/error/info/debug），可用 `LOG_LEVEL` env 覆寫
- **自動更新** — 檢查 GitHub Releases，使用者確認後下載
- **Skills** — app-level skills 供 agent 使用，可在 app 內編輯，並投射給本機、SSH、Docker 與 WSL agent

## 技術 Stack

| 用途 | 技術 |
| --- | --- |
| 桌面應用程式 | Electron |
| 終端機 | node-pty + @xterm/xterm |
| 使用者介面 | React + TypeScript |
| 建置 | Vite + vite-plugin-electron |
| 打包 | electron-builder |
| 測試 | Vitest（單元測試）、Playwright（Electron E2E） |

## 使用前需要安裝哪些工具？

Agent View 是 Shelf 內建的功能。選擇 provider 後，依畫面提示完成帳號授權即可開始對話。

無論是在 Terminal 分頁輸入指令，或請 Agent 執行，專案所在的環境都需要裝有對應工具，例如 `git`、`docker` 或 `conda`。例如，Docker 專案使用的是容器內的 Git。

## 使用方式

### Init Script

每個 project 在 terminal 連線時自動執行的指令。在 project 右鍵 → Edit 設定。

範例：`conda activate myenv`

對於「每次開 terminal 都要打的環境設定」很實用。

### Default Tabs

預先定義 project 連線後自動打開的 tab，每個 tab 有自己的指令。在 project 右鍵 → Edit 設定。

範例：一個 `dev` tab 跑 `npm run dev`、一個 `test` tab 跑 `npm run test:watch`、一個普通 `shell` tab 不帶指令。

### 環境變數

在專案上按右鍵並選擇 **Edit**，即可設定 `NODE_ENV=development` 等環境變數，供新啟動的 Terminal 和 Agent 使用。專案環境變數以明文儲存在 `projects.json`。Shelf 不代管專案的 Secret。請透過既有的憑證管理方式提供 token、密碼或 API key。

Shelf 會將專案設定的 `PATH` 路徑加在原有路徑前面。`SHELF_*` 和 `ELECTRON_RUN_AS_NODE` 是保留名稱。

### SSH 共用連線

到同一個 SSH host 的多個 tab 共用一個 TCP 連線（ControlMaster）。開 5 個 tab — 只需驗證一次。

### 檔案 Paste & Drag-Drop

貼上或拖放任何檔案（image、PDF、archive、log 等）到 terminal。Shelf 上傳到 `<projectCwd>/.tmp/shelf/<prefix>-<filename>` 並把 shell-quoted 路徑輸入到 terminal。

- 支援 **local、SSH、Docker、WSL** project 統一路徑。SSH / Docker / WSL 透過 `sh -c "cat > …"` 串流（不依賴 scp / docker-cp）
- 目標路徑在 project 目錄內，受 sandboxed agent CLI（Claude Code、Gemini、Codex 等）權限限制的工具也讀得到
- 多檔拖放並行上傳，產生的路徑會在同一行以空白分隔插入
- 超過 Settings 中 **Max Upload Size (MB)**（預設 50）的檔案會跳過並彈窗通知，其餘正常上傳
- 第一次上傳時會自動建 `.tmp/.gitignore`（內容 `*`），避免污染 git
- **自動清理**：project 第一個 tab 開啟後幾秒，會在背景刪除前次 Shelf session 留下的 upload 檔。當下 session 建立的檔案不會被動到（cutoff 從檔名的 timestamp prefix 解出來）。可在 **Edit Project → Clear uploaded files** 手動清理 — remote 未連線時按鈕會 disabled 並顯示提示

### 唯讀顧問

在 **Edit Project → Read-only consultation** 勾選這個專案可使用的顧問 provider。新專案預設都未勾選。接著就可以在 Agent View 說：「請 Codex 看一下我還沒提交的變更，有哪些測試漏了？」顧問會唯讀檢視目前的工作目錄，所以提交前就能請它審查。

在 **Consultations** 清單點選 **View**，即可在原對話旁查看顧問的對話紀錄。顧問提交的結論會保存在原對話歷史的 **Consult** 區塊。Shelf 會在本機保存尚未移除的諮詢及其對話紀錄。顧問處理完一輪並閒置五分鐘後，Shelf 會釋放顧問程序，並將諮詢顯示為 **Sleeping**。

關閉 Agent View、中斷專案連線或結束 Shelf 都會保留這些紀錄。重新連線後，從新增分頁選單重開同一個 Agent View（例如 **Reopen Claude**），即可查看保存的對話紀錄。請原本的 agent 針對該次諮詢追問，就會喚醒顧問並接續原有對話。**Dismiss consultation** 會移除保存的諮詢及其對話紀錄。已提交的結論仍保留在 **Consult**。

![唯讀顧問並排對話檢視](docs/images/read-only-consultation.png)

### Shelf Notes

從根專案或任一 worktree 開啟 **Notes**，都能找到同一份筆記接續工作。關閉 worktree 後，筆記和附件仍保留在根專案。

要匯入既有的 Markdown 或文字檔，選擇 **New → Import local files**。遠端專案也可選擇 **Import remote files**。Shelf 會保留原檔。匯入後請檢查相對路徑的圖片連結，將需要的圖片附到筆記中。

### Autopilot

在 Agent View 討論新功能時，如果有另一個互不影響的 bug 要修，可以把預期行為寫進一份 Active 工作 Note，請 agent 用這份 Note 派工。Worker 會在自己的 worktree 實作與測試，並更新筆記。你可以從 Autopilot 側欄查看進度，後續修正也能沿用同一份 Note。

負責派工的 agent 可依你授予的權限合併已驗證的變更、驗收工作並回收 worktree。驗收後，工作 Note 會標記為 Done 並解除指派。

![Autopilot worktree 委派側欄](docs/images/autopilot-worktree.png)

#### Antigravity Auto 模式的自動核准

在 Antigravity 原生 Auto 模式下（含 Autopilot worker），Shelf 會針對有效回合內的 ACP 權限請求（包含 Shelf MCP 回報進度／提交結果、外部 MCP 呼叫與其他要求核准的操作）自動選擇單次核准（`allow_once`）。非 Auto 模式或缺少單次核准選項時仍會由 UI 詢問，且 Shelf 自身的獨立確認閘門（例如 Web 權限與 Worktree 建立／完成確認）照常維持。

### 背景通知

當指令跑超過 5 秒、結束時 Shelf 處於非 focus 狀態，系統會跳通知。只有在使用者鍵盤輸入過之後才會觸發 — 純 agent CLI 背景輸出不會 spam 通知。

## 下載與安裝

從 [GitHub Releases](https://github.com/PlosinBen/shelf-terminal/releases) 下載適合你平台的安裝檔，安裝後即可開啟 Shelf。安裝檔已包含執行 Shelf 所需的環境。

macOS 下載版僅支援搭載 Apple Silicon（`arm64`）的 Mac。

## 從原始碼執行

需要 **Node.js 22+**。發版 workflow 使用 **Node.js 24.24.0**。執行 `nvm use` 可選用 [.nvmrc](.nvmrc) 鎖定的相同版本。

```bash
# 安裝相依（包含 electron-rebuild for node-pty）
npm install

# 開發模式
npm run dev

# 修改程式碼後，執行 lint 與 TypeScript 型別檢查
npm run check

# Production build
npm run build

# 打包
npm run dist:mac    # macOS (.dmg, .zip)
npm run dist:win    # Windows (.exe, .zip)
npm run dist:linux  # Linux (.AppImage, .deb)
```

## 快捷鍵

`mod` = Cmd (macOS) / Ctrl (Windows/Linux)。下表列出常用預設值。可自訂的應用程式快捷鍵請見 **Settings → Shortcuts**。

| 動作 | 預設 |
|--------|---------|
| Search Everywhere | `Cmd/Ctrl+Shift+F` |
| 顯示／隱藏專案列表 | `mod+Shift+B` |
| 新 project | `mod+O` |
| 移除專案（需確認） | `mod+W` |
| 新 tab | `mod+T` |
| 切換 tab | `mod+1~9` |
| 上一個 / 下一個 tab | `mod+Shift+[/]` |
| 切換 project | `mod+Up/Down` |
| 切換「只看已連線專案」 | `mod+\` |
| 左右分割窗格 | `mod+Shift+\` |
| 搜尋 | `mod+F` |
| Settings | `mod+,` |
| Agent 輸入框：開啟 `@` 或 `/` 候選選單時確認所選項目，選單關閉時送出草稿或排入佇列 | `Enter` |

## 專案結構

```
src/
  main/           # Electron main process、pty 管理、IPC handler
  renderer/       # React UI、xterm.js、store、theme、event bus
  shared/         # Type 定義、IPC channel、defaults
e2e/              # Playwright E2E 測試
```

## 測試

```bash
npm run check      # Lint 與 TypeScript 型別檢查
npm run test:unit  # 單元測試
npm run test:e2e   # 建置並執行一般 Electron E2E 測試
```

啟動 Docker 後，可用 `npm run test:docker` 或 `npm run test:ssh` 分別執行 Docker 或 SSH 連線的整合測試。

## macOS — 未簽名 App

App 沒有 code-signing。首次啟動 macOS 會擋下來，要開啟的話：

1. 對 `Shelf.app` 右鍵 → Open（或 System Settings → Privacy & Security → Open Anyway）
2. 或執行：`xattr -cr /Applications/Shelf.app`

## 設定檔位置

Shelf 將應用程式設定儲存在 `settings.json`，專案清單儲存在 `projects.json`。兩個檔案都在同一個目錄。

| 平台 | 預設目錄 |
|---|---|
| macOS | `~/Library/Application Support/shelf-terminal/` |
| Windows | `%APPDATA%\shelf-terminal\` |
| Linux | `$XDG_CONFIG_HOME/shelf-terminal/`，未設定時為 `~/.config/shelf-terminal/` |

## 維護與貢獻

Shelf 是一個獨立維護的開源專案，圍繞真實的日常 CLI 與 Agent 工作流演進，不提供正式 SLA。歡迎回報問題、提交聚焦的 PR 與討論使用情境；若有特定環境的客製化需求，也鼓勵直接 fork 調整。

## License

MIT
