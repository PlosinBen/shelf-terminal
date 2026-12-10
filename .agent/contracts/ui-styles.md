---
type: contract
title: Renderer UI Styles & Design Tokens
related:
  - context/renderer-shell
  - context/keybindings-shell
  - context/agent-ui
---

# Renderer UI Styles & Design Tokens

定義 Renderer UI 的字級、主題語意色、空間／圓角／陰影／層級、動態回饋、樣式表歸屬與共用互動慣例。實際數值以定義檔為單一來源，本文件不重複抄寫色碼與像素值：

- 靜態系統 token、共用 `:focus-visible` 與 `prefers-reduced-motion`：[tokens.css](../../src/renderer/styles/tokens.css)
- 動態主題色與可序列化 token 映射：[themes.ts](../../src/renderer/themes.ts)（`SEMANTIC_TOKENS`、`buildThemeVars()`）
- 樣式表載入順序：[main.tsx](../../src/renderer/main.tsx)
- 手繪 SVG 圖示：[icons.tsx](../../src/renderer/components/icons.tsx)
- Overlay 焦點與鍵盤關閉：[renderer-overlay.ts](../../src/renderer/utils/renderer-overlay.ts)
- 終端機 Tab 焦點保護：[workspace-tab.ts](../../src/renderer/utils/workspace-tab.ts)

## 字級階層（Type Scale）

[base.css](../../src/renderer/styles/base.css) 在 `html, body, #root` 設定 `font-size: var(--text-base)`，作為 Shell、Project 與使用共用根樣式的 modal 字級基準。清單主標、commit 標題、表單與面板內文用 `--text-base`。同列的描述、路徑、時間與狀態用 `--text-sm`。

UI chrome 一律使用 [tokens.css](../../src/renderer/styles/tokens.css) 的 3 階常規字級（≥2px 級距）與 1 個顯示特例；同字級內以 `font-weight`（`400` / `500` / `600`）與顏色（`--text` / `--text-muted`）拉開層次，禁止新增 `8–11px` 或 `13px` / `15px` 等離散字級：

| Token | 適用 UI 角色 |
|---|---|
| `--text-sm` | 輔助列與高密度資訊：StatusBar、BottomBar、Sidebar branch、badge、chip、`kbd`、表單提示（hint）、工具列次要標籤 |
| `--text-base` | 全站主力 UI：專案名、Tab 標題、清單項、表單輸入與標籤、一般按鈕、面板內文；搭配 `font-weight: 600` 作為區塊／面板小標 |
| `--text-lg` | Modal 主標題、RightPanel 頂層標題、空狀態標題 |
| `--text-display` | 單一特例：裝置登入驗證碼（`.agent-auth-code`）等需清晰抄寫的大字碼 |

- **例外範圍**：Terminal（xterm）與 Agent 對話區的內容字級由使用者設定獨立控制，不套用上述 UI chrome 字級表。
- **Lint**：`npm run lint` 和 `npm run check` 會檢查 `src/renderer/**/*.css` 的 `font-size` 與 `font` 簡寫。字級直接使用 `px` 會報錯，即使數值等於 token。允許使用 token 或 `inherit`，也允許 `font: var(--text-base)/21px sans-serif` 的像素行高和 `tokens.css` 的 token 定義。
- **等寬數字**：Memory、cost、turns、context %、倒數計時等動態數值須加上 `font-variant-numeric: tabular-nums` 避免跳動。

## 主題色與語意色（Theme & Semantic Colors）

所有色彩透過 [themes.ts](../../src/renderer/themes.ts) 的 `buildThemeVars()` 注入為平鋪 CSS 變數（保留純可序列化契約供未來 host 共用）。禁止在樣式表寫死獨立 hex 或只適用於深色主題的 `rgb/rgba`：

| 類別 | Token | 用途 |
|---|---|---|
| 基礎介面 | `--bg`、`--bg-secondary`、`--surface`、`--border` | 主區背景、側欄／次背景、卡片／選取面、分隔線 |
| 文字與強調 | `--text`、`--text-muted`、`--project-disconnected-text`、`--accent`、`--on-accent` | 正文、次要文字、未連線專案、主強調色與其前景 |
| 互動狀態層 | `--surface-hover`、`--surface-active`、`--focus-ring`、`--scrim` | 通用 hover／active 底色、鍵盤焦點環、Modal 遮罩 |
| 破壞性操作 | `--danger`、`--on-danger`、`--danger-hover` | 刪除／重置／危險確認按鈕與警告強調 |
| Diff 顯示 | `--diff-add-fg`、`--diff-add-bg`、`--diff-del-fg`、`--diff-del-bg` | Diff 新增與刪除的前景、背景與同組行號前景 |
| 委派與 Agent | `--delegation-accent`、`--agent-error`、`--agent-success`、`--agent-warning`、`--agent-info`、`--agent-fold-label`、`--agent-user-bubble` | 委派標題強調、Agent 狀態／錯誤／成功／折疊卡片／使用者氣泡 |
| 連線健康度 | `--status-healthy`、`--status-slow`、`--status-unstable`、`--status-dead` | 側欄連線狀態插頭與列提示（須搭配文字或圖示，不可僅靠顏色） |

- **對比度門檻**：新增或調整主題語意色時，必須同步擴充 [themes.test.ts](../../src/renderer/themes.test.ts)，驗證所有內建主題（含 Catppuccin Latte / Saffron 等淺色主題）均符合 WCAG AA（一般文字／按鈕 ≥ 4.5:1，非文字／大字 ≥ 3:1）。

## 間距、圓角與陰影（Spacing, Radius, Elevation）

| 類別 | Token | 使用原則 |
|---|---|---|
| 間距 | `--space-1`、`--space-2`、`--space-3`、`--space-4` | 以 4px 遞增階梯統一 padding、margin 與 gap |
| 圓角 | `--radius-detail`、`--radius-control`、`--radius-panel`、`--radius-pill` | 微標／highlight 用 detail；按鈕／輸入框／小卡片用 control；Modal／面板用 panel；膠囊 badge 用 pill |
| 陰影與邊框強調 | `--elevation-focus`、`--elevation-selection`、`--elevation-popup`、`--elevation-dialog` | 內嵌選取高亮用 focus／selection；選單與 popover 用 popup；Modal 對話框用 dialog |

Renderer 樣式表的 `padding*`、`margin*` 和 `*gap` 使用這四階 token。較大的容器留白可用 `calc()` 組合 token。允許 `0`、`±1px`、`±2px` 微調及非 px 值。[間距檢查](../../scripts/lint-renderer-spacing.mjs) 由 `npm run lint` 和 `npm run check` 執行，會檢查 `src/renderer/styles/*.css` 宣告值內的裸 px，包含 `calc()` 及 `var()` fallback。CSS 註解與 custom property 定義不在檢查範圍。

## 疊層順序（Z-Index）

禁止手寫魔法數字，所有 `z-index` 一律引用 [tokens.css](../../src/renderer/styles/tokens.css) 定義的具名層級：

- **面板／工作區內局部層（低→高）**：`--z-local` → `--z-raised` → `--z-pane-control` → `--z-pane-hint` → `--z-pane-overlay` → `--z-pane-blocking` → `--z-workspace-notice` → `--z-workspace-resize` → `--z-workspace-popover`
- **全視窗覆蓋層（低→高）**：`--z-context-menu` → `--z-modal` → `--z-permission` → `--z-link-preview` → `--z-app-exit`

## 動態回饋與 Reduced Motion

- **短互動**：hover、active、按壓狀態的色彩／透明度過渡使用 `--motion-fast`。
- **浮層進場**：浮層與選擇面板掛載淡入使用 `--motion-normal`；關閉沿用既有卸載與焦點歸還時機（見 `renderer-shell#5`）。
- **效能與無障礙**：禁止對 `width` / `height` / `top` / `left` 等觸發 layout reflow 的屬性做 transition；不得覆寫 [tokens.css](../../src/renderer/styles/tokens.css) 全域 `@media (prefers-reduced-motion: reduce)` 的停用規則。

## 樣式表歸屬與載入順序

[共用 renderer 設定初始化](../../src/renderer/renderer-settings.ts)在 Shell、Project 和獨立 modal renderer 掛載前讀取目前設定，將 `--font-interface`、`--font-mono` 和 `buildThemeVars()` 寫入文件根元素。設定更新沿用來源 Shell 的 store 及 main 傳給 Project 與開啟中 modal renderer 的設定通知。共用 base 樣式讓介面文字和表單控制項繼承文件字體，元件仍可局部覆寫。獨立 modal 文件保留透明背景，讓對話框遮罩下的工作區可見。

[main.tsx](../../src/renderer/main.tsx) 依固定順序載入 9 支樣式表以維持既有 cascade，新增樣式請放入對應領域檔案，不要重排載入順序：

1. `styles/tokens.css` — 靜態設計 token、共用焦點樣式、`prefers-reduced-motion`
2. `styles/base.css` — reset、全域捲軸、根字型與基底元素樣式
3. `styles/layout.css` — App shell、Sidebar、TabBar、BottomBar、RightPanel 外框
4. `styles/settings.css` — Folder Picker、Settings、Project Edit、SSH 連線表單
5. `styles/workspace-controls.css` — SearchBar、CommandPicker、QuickNote、Worktree 對話框與右側面板控制項
6. `styles/agent.css` — AgentView、MessageList、InputZone、StatusBar、Decision／Picker／Plan
7. `styles/panel-content.css` — 面板共用內容元件的字級、間距、色彩與互動狀態
8. `styles/panels.css` — Notes、Skills、Git、MCP、Backup、DevTools、WebTab 的領域佈局與樣式
9. `styles/overlays.css` — 權限／外部連結／退出／Worktree 掃描／連結預覽浮層、共用動畫與 Autopilot／Delegation

## 右側面板共用內容

[PanelContent](../../src/renderer/components/PanelContent.tsx) 提供 Notes、Skills、Git、MCP、Backup 與 Autopilot 使用的內容元件。樣式由 [panel-content.css](../../src/renderer/styles/panel-content.css) 統一維護，優先使用 `--space-1` 到 `--space-4`。

- `PanelEmptyState` 提供 14px 主文和次要文字色。
- `PanelActionBar` 排列動作。原生 `PanelButton` 提供 12px 字級及 default、primary、danger、icon 四種樣式，接受原生按鈕屬性與 ref。
- `PanelFilterBar` 提供篩選列的間距與分隔線。呼叫端為 `PanelButton` 設定 `aria-pressed` 或 `aria-selected`，同時控制選取樣式。
- `PanelList` 提供原生清單。每個 `li` 內的 `PanelListRow` 共用內距、hover 與焦點樣式，主標為 14px，副標和元資料為 12px。可操作的列用原生按鈕，有獨立動作時讓主按鈕與動作按鈕並列。
- `StatusBadge` 提供 12px、等寬數字與 neutral、accent、warning、danger、success 語意色。

使用 `className` 保留功能 selector 或套用領域佈局。空狀態、清單列與工具列的共用規則集中在原語樣式表。功能樣式表負責表單、編輯器、截斷與分區等領域需求。

## Git diff

Git diff overlay 的標頭和關閉鈕沿用 Remove Project 對話框的 `settings-header` 和 `settings-close`，關閉圖示使用共用 `CloseIcon`。Unified／Split 沿用 Git 面板 Changes／Commits 的分頁樣式。對話框外框、標頭與工具列分隔線及 Split 欄線使用 `--border`。鍵盤焦點沿用共用 `:focus-visible` 的內縮外框。Patch 保留等寬字型，metadata 行使用次要文字與次背景，未變更行的行號使用次要文字。新增與刪除行的行號使用各自的 diff 前景色，與同一行的內容一致。

## 通用元件與無障礙慣例

### Shelf 自繪 modal 入口

`openShelfModal()` 與 `presentShelfModal()` 處理 New Project、Quick Note、Settings、Edit Project、Command Picker、Link Preview 與 Agent Clear History。跨原生圖層時，main 將全視窗透明 `WebContentsView` 放到發起操作的原生視窗最上層。背景 view 保留 bounds 與可見性，由 modal scrim 變暗。Main 阻擋同一 owner 內的背景 WebContents 和 Web guest 的鍵鼠輸入，並在 owner 仍有焦點時將焦點還給開啟前的 contents 或發起 contents。

沒有內嵌 Project 的 Shell 使用同文件 `ShelfModalSurface` top layer。Project 的 Command Picker、Link Preview 與 Clear History 也使用原文件的 top layer，讓指令、連結和訊息快照繼續由發起的 View 管理。內嵌 Project 開啟這些 modal 時，Shell 自己畫 scrim，且 main 阻擋該 owner 的背景輸入。分離 Project 只遮蔽自身視窗。

Modal renderer 透過共用入口載入根樣式，完成初始聚焦後通知 main 顯示。元件維持各自的 Esc、背景點擊和提交行為。Quick Note 綁定發起時的 Project。New Project 的選擇交回 Shell 原有建立或啟用流程。獨立 Settings 使用現有 draft merge，Edit Project 的欄位變更和 Shell Link Preview 的文件開啟由原 renderer 執行，modal 顯示回傳的錯誤並保留草稿。入口只接受 Shell 或 Project 的主 frame，modal context、ready、action 與 close 只接受該 modal 主 frame。原生提示和局部非 modal 仍有各自的入口。

Remove Project、Autopilot worker 授權與 Stop delegation 使用 Shell owner 的獨立 modal renderer。Remove Project 由來源 Shell 執行，並重驗確認畫面列出的 Project、子專案與 worktree 清理目標。授權候選和撤回由 main 管理，Stop 同意後由既有 release 流程重驗。

New Worktree、Finish 與 Abandon 的表單及生命週期繼續由 Shell 的 React 控制器持有。跨原生圖層時，Shell 使用 React portal 將表單掛入同來源的空白文件，main 將該文件的原生 view 放在發起視窗上方。Project Agent 的提案以該 Project 的視窗為 owner，Sidebar 操作以 Shell 為 owner。Shell 沒有內嵌 Project 時，Sidebar 操作使用同文件對話框。開啟期間由共用 host 阻擋背景鍵鼠，表單的工作區快捷鍵交回 Shell。

web.fetch、browser_open 與 External URL intent 使用相同的 Shell portal 呈現。Shell 保留每類請求的佇列和既有決策入口。Project 請求可在分離視窗呈現，Shell 發起的請求留在 Shell。External URL intent 的原始來源用於歸屬與顯示，main 另外提供可信的視窗歸屬供呈現使用。Busy owner 延後呈現，逾時與外部結案仍由原請求處理。

- **圖示**：結構與狀態圖示一律使用 [icons.tsx](../../src/renderer/components/icons.tsx) 的 24×24、`strokeWidth={2}`、`currentColor` 手繪 SVG（內含 `aria-hidden="true"`），禁止以 emoji 或 Unicode 符號取代；icon-only 按鈕須提供 `aria-label` 或 `.sr-only` 名稱，切換型按鈕須提供 `aria-pressed`。
- **對話框與彈窗**：Modal／Prompt 一律標記 `role="dialog"`、`aria-modal="true"` 與 accessible name，透過 `ShelfModalSurface` 或既有的 `useDialogFocus` 與 `dismissOnEscape` 管理焦點與取消（[renderer-overlay.ts](../../src/renderer/utils/renderer-overlay.ts)）。
- **語意互動元素**：可點擊項目一律使用 `<button>`（或完整鍵盤語意），禁止裸 `<div onClick>`；可拖曳調寬分隔線共用 `ResizeSeparator`（支援方向鍵調整）。
- **鍵盤焦點與終端機**：`tokens.css` 為按鈕、連結、下拉選單、核取方塊、分隔線以及依賴外框提示焦點的表單欄位提供共用焦點環。表單容器標記 `tabFieldScope` 配合 `handleWorkspaceTab`（[workspace-tab.ts](../../src/renderer/utils/workspace-tab.ts)），工具列與狀態列維持 `tabIndex={-1}`，避免搶走 xterm 的 `Tab` 焦點（見 `keybindings-shell#14`）。
- **文字欄位焦點**：`textarea` 預設以游標提示焦點。`tokens.css` 明確關閉 Chromium 的原生外框，所以新增正文編輯器可直接沿用此行為。MCP 等需要焦點環的表單可在容器加上 `focus-ring-fields`，讓其中的 `textarea` 套用共用環。一般 `input` 和 `select` 保有共用環。提供局部焦點提示的欄位樣式可設 `--control-focus-outline: none`，例如 Settings 文字欄位與 Projects 搜尋的焦點邊框，以及 Command Picker 的文字游標。分頁重新命名以選取反白和游標提示編輯狀態，並用 1px 透明邊框維持輸入框尺寸。Terminal 搜尋與 Settings 下拉選單保有焦點環。專案連線提示的焦點樣式由 `layout.css` 管理，選單候選項反白由各選單管理。
- **右側面板**使用 `RightPanel` 外框與寬度／清理契約（見 `renderer-shell#1`–`#3`）。標題、精簡標頭動作與返回控制以 [Notes](../../src/renderer/components/NotesView.tsx) 和 [Skills](../../src/renderer/components/SkillsView.tsx) 為參考。分頁見 [NotesList](../../src/renderer/components/NotesList.tsx)，緊湊工具列動作、標題與次要資訊的層級及空狀態見 [Agent Board](../../src/renderer/components/AgentBoard.tsx)。使用上節的共用內容元件，在同一渲染環境核對同角色控制項的字級、顏色、背景、間距及選取狀態，驗收入口見 [Git RightPanel](../verification.md#git-rightpanel)。
  Git Commits 清單沿用 Skills 列的上下 10px、左右 16px 內距。標題與提交資訊間隔 2px。每列底部（含末列）都有 1px 的 `--border` 全寬分隔線。
