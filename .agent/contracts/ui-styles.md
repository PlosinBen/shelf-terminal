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

[base.css](../../src/renderer/styles/base.css) 在 `html, body, #root` 設定 `font-size: var(--text-base)`，作為主視窗內專案與對話框的字級基準。清單主標、commit 標題、表單與面板內文用 `--text-base`。同列的描述、路徑、時間與狀態用 `--text-sm`。

UI chrome 使用 [tokens.css](../../src/renderer/styles/tokens.css) 的常規字級與下表的指定特例。同字級內以 `font-weight`（`400` / `500` / `600`）與顏色（`--text` / `--text-muted`）拉開層次。

| Token | 適用 UI 角色 |
|---|---|
| `--text-sm` | 輔助列與高密度資訊：StatusBar、BottomBar、badge、chip、`kbd`、表單提示（hint）、工具列次要標籤 |
| `--text-worktree` | Project 側欄 worktree 子列標籤（13px） |
| `--text-base` | 全站主力 UI：專案名、Tab 標題、清單項、表單輸入與標籤、一般按鈕、面板內文；搭配 `font-weight: 600` 作為區塊／面板小標 |
| `--text-lg` | Modal 主標題、RightPanel 頂層標題、空狀態標題 |
| `--text-display` | 單一特例：裝置登入驗證碼（`.agent-auth-code`）等需清晰抄寫的大字碼 |

- **例外範圍**：Terminal（xterm）與 Agent 對話區的內容字級由使用者設定獨立控制，不套用上述 UI chrome 字級表。
- **Lint**：`npm run lint` 和 `npm run check` 會檢查 `src/renderer/**/*.css` 的 `font-size` 與 `font` 簡寫。字級直接使用 `px` 會報錯，即使數值等於 token。允許使用 token 或 `inherit`，也允許 `font: var(--text-base)/21px sans-serif` 的像素行高和 `tokens.css` 的 token 定義。
- **等寬數字**：Memory、cost、turns、context %、倒數計時等動態數值須加上 `font-variant-numeric: tabular-nums` 避免跳動。

Settings 分頁共用 `.settings-section-title`（`--text-base`、600、`--text`，保留原文大小寫）。欄位標籤使用 `--text-base`、400、`--text-muted`。提示共用 `.settings-hint` 的 `--text-sm` 與 `--text-muted`。

Settings → Agent 的 Agent Profiles 使用可整列點擊的摘要列，顯示 provider 圖示、等寬名稱、模型與 effort、角色標籤及選用描述。摘要列 hover 使用 `--surface`。展開表單佔滿可用寬度，Remove 在左下並使用 `--danger`，Done 在右下。Worker Permissions 獨立呈現，Codex sandbox 沿用 140px 標籤欄。

Project Edit 維持單頁，區段沿用 `.settings-section-title`、`.settings-divider` 與 `.settings-hint`。垂直欄位的間距沿用 Settings 的 12px，標題或核取方塊與緊接的提示相距 4px。Allowed Agent Providers 的核取方塊橫向排列，空間不足時換列，並以共用分隔線與角色開關分開。角色開關的標籤佔滿可用寬度，文字可隨容器換行。水平 `.settings-group` 的標籤欄預設為 140px。環境變數、Tabs on Connect 與 Quick Commands 的表格列使用 Compact 欄位。Clear uploaded files 與 Settings 的 Clear Logs 使用相同的次要按鈕邊框。

## Project 側欄

Project 清單的 worktree 子列（含 Autopilot worker）高 28px，標籤使用 `--text-worktree`。淡樹線沿左側，hover 與選取底色由樹線右側起內縮並保留右側間距，整列可點。Lock 置中於樹線轉角，遮住鎖頭後方的線段並取代該列橫線。列尾的藍色 Pin 與 Agent 狀態點各自對齊，無 Agent 時保留狀態點的位置。Parent 與獨立 Project 列高 40px，沿用左側 Agent 狀態條及計數。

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
- **Agent 和 Markdown**：狀態列的權限以正文、中黃、紅三階文字表達風險，hover 保留風險色。工具標題把正文色混入 30%，Agent 與共用 Notes 預覽的 Markdown 連結混入 40% 正文色並加底線。表頭與連結中的行內程式碼採正文色，hover 和鍵盤焦點加粗底線。
- **Theme 選單**：Config 的 Theme 使用 Chromium 可樣式化的原生 select。收合值和每個選項皆以主題定義的背景色與強調色繪製 22×16px 雙色色票。共用圓角及半透明邊框包覆漸層，漸層只繪製在 padding box。選色更新設定草稿。
- **Search Everywhere 與 Command Picker**：選取列以 `--surface` 搭配左側 2px `--accent` 指示條，標題與 Search Everywhere 的選取圖示用 `--text`。Search Everywhere 未選取列移入使用 `--surface-hover`，選取分頁用正文色及強調色底線，命中字用正文色、700 字重和 9% 強調色底。次要文字使用完整不透明度的 `--text-muted`。Attention Queue 自行定義選取標題色。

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

[共用 renderer 設定初始化](../../src/renderer/renderer-settings.ts)在主視窗 renderer 掛載前讀取目前設定，將 `--font-interface`、`--font-mono` 和 `buildThemeVars()` 寫入文件根元素。設定儲存後，Main 通知主視窗更新 store 和文件根樣式。共用 base 樣式讓介面文字和表單控制項繼承文件字體，元件仍可局部覆寫。對話框的遮罩由同一份文件繪製，背景工作區維持可見。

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

## 原生表單控制項

[base.css](../../src/renderer/styles/base.css) 為文字類、數字、文字區與選單提供 Standard 外觀，共用 `--bg-secondary`、`--border`、`--radius-control`、`--text-base` 和八像素內距。`field-compact` 僅縮減上下內距。一般設定、連線、Backup、MCP 和兩個 Target Branch 入口使用 Standard。可重複增刪的表格列、Web 網址列、Folder Picker 篩選與行內名稱編輯使用 Compact。功能 CSS 保留欄寬、排列、等寬字及 resize。

Agent composer、Notes、Skills Editor、Quick Note、Search Everywhere、Command Picker、工作區搜尋、Tab Rename 和 Performance Metrics 篩選以 `data-field-independent` 保留各自的輸入外觀。xterm 管理其輸入區。檔案選擇器維持原生行為。Checkbox 與 radio 使用原生勾選狀態及主題強調色。

一般欄位以一像素邊框顯示狀態。預設用 `--border`，未聚焦的無效欄位用 `--agent-error`，滑鼠或鍵盤聚焦皆用 `--accent`。以 `aria-invalid` 和 `aria-describedby` 將無效欄位連到獨立可見的錯誤。聚焦與仍無效的輸入期間保留錯誤，直到該欄位驗證通過。唯讀欄位可聚焦、選取和複製。停用控制項顯示半透明與預設游標。

[panel-content.css](../../src/renderer/styles/panel-content.css) 共用表單按鈕及 PanelButton 外觀。Standard 高 34px、左右各 16px。Compact 高 26px、左右各 8px。兩者共用字級及控制項圓角。Primary 用強調底色，Secondary 用細邊框，Ghost 用透明底與透明邊框。危險入口用危險文字色，危險確認使用危險底色。純圖示按鈕為方形並提供操作名稱與提示。

原生元素共用連結、按鍵、fieldset、summary 及分隔線樣式。表單提示和錯誤色集中在 base。`truncate` 提供單行省略，功能頁決定可用寬度。Agent 與 Notes 的行內 Markdown code 共用樣式，區塊程式碼保留各自排版。置中遮罩用 `modal-centered`，各入口管理自身的層級、焦點與取消。

## 右側面板共用內容

[PanelContent](../../src/renderer/components/PanelContent.tsx) 提供 Notes、Skills、Git、MCP、Backup 與 Autopilot 使用的內容元件。樣式由 [panel-content.css](../../src/renderer/styles/panel-content.css) 統一維護，優先使用 `--space-1` 到 `--space-4`。

- `PanelEmptyState` 提供 14px 主文和次要文字色。
- `PanelActionBar` 排列動作。原生 `PanelButton` 預設使用 Compact，提供 default（Ghost）、primary、secondary、danger、icon、selection 樣式，接受原生按鈕屬性與 ref。表單底列指定 Standard。
- `PanelFilterBar` 提供篩選列的間距與分隔線。Git、Notes、Backup 分頁與 Git／Backup 的 Unified／Split 使用 `selection`。選取時以 `--text` 和底部 2px 指示條呈現。Hover 疊加 `--surface-hover` 並保留指示條，選取鈕的鍵盤焦點環外移 1px，使兩個提示同時可見。Backup 預覽在 `--surface` 上使用 80% Accent 與 20% 正文色混合的指示條。Notes 已套用的篩選使用 `--surface` 和 `--text`。
- `PanelList` 提供原生清單。每個 `li` 內的 `PanelListRow` 共用內距、hover 與焦點樣式，主標為 14px，副標和元資料為 12px。可操作的列用原生按鈕，有獨立動作時讓主按鈕與動作按鈕並列。
- `StatusBadge` 使用 12px 正文色、等寬數字與次背景色。語意色呈現為 6px 色點。Git 短代碼使用 neutral 標籤。Backup 的 Modified 動作共用色點與文字，讓按鈕呈現自身的 hover 與焦點。

使用 `className` 保留功能 selector 或套用領域佈局。空狀態、清單列與工具列的共用規則集中在原語樣式表。功能樣式表負責表單、編輯器、截斷與分區等領域需求。

Notes 編輯器與 Skills 的 Markdown Preview 透過 `markdown-preview-tables` 共用 [Agent Reply 的表格樣式](../../src/renderer/styles/agent.css)，包含主題邊框、表頭底色、字級與儲存格內距。面板內寬表由 [panels.css](../../src/renderer/styles/panels.css) 限制在預覽寬度內，並可在表格內橫向捲動。

Notes、Skills、Git commit 與 MCP server 內頁使用 [RightPanelDetail](../../src/renderer/components/RightPanelDetail.tsx)。完整標題在可獨立捲動的內容中，完全捲出視區後才在原 43px 標頭顯示可點回頂的單行識別資訊。Git 用短 hash。次要資訊由原生 popover 延伸標頭，最大寬度依圖示按鈕的對齊邊及面板左緣的可用空間計算。面板自行選擇可公開的欄位。MCP 僅顯示作用範圍與傳輸類型。內頁供應的動作固定排列於底部，唯讀 commit 無底欄。清單與其他右側面板仍使用原本的入口。

## Git diff

Git diff overlay 的標頭和關閉鈕沿用 Remove Project 對話框的 `settings-header` 和 `settings-close`，關閉圖示使用共用 `CloseIcon`。Unified／Split 沿用 Git 面板 Changes／Commits 的分頁樣式。對話框外框、標頭與工具列分隔線及 Split 欄線使用 `--border`。Patch 保留等寬字型，metadata 行使用次要文字與次背景，未變更行的行號使用次要文字。新增與刪除行的行號使用各自的 diff 前景色，與同一行的內容一致。

## 通用元件與無障礙慣例

### Shelf 自繪 modal 入口

主視窗的 Shelf 對話框使用同一 React 樹內的 `ShelfModalSurface`。`showModal()` 將 `<dialog>` 放入 Chromium top layer，使背景失去鍵鼠互動，並在關閉時回焦。Surface 另保留純 DOM 文字欄位的選取範圍。各表單維持原有 Escape、背景點擊與提交行為。

Settings 使用 draft merge。Edit Project 的欄位變更與 Link Preview 的文件開啟走既有操作。Quick Note 綁定發起時的 Project，New Project 的選擇直接交給工作區建立或啟用。Remove Project 在確認後重新讀取專案並重驗畫面列出的 Project、子專案與 worktree 清理目標。

New Worktree、Finish 及 Abandon 的表單由主視窗 React 控制器持有。Autopilot worker 授權和全域請求等候已開啟的 Shelf 對話框，並保留各自的排隊與決策入口。Main 持有 worker 授權候選與撤回。Stop delegation 在 React 中確認後，以原本選取的 worker 走既有 release 流程。web.fetch、browser_open 與 External URL intent 保留原始來源、授權與逾時契約。

- **圖示**：結構與狀態圖示一律使用 [icons.tsx](../../src/renderer/components/icons.tsx) 的 24×24、`strokeWidth={2}`、`currentColor` 手繪 SVG（內含 `aria-hidden="true"`），禁止以 emoji 或 Unicode 符號取代；icon-only 按鈕須提供 `aria-label` 或 `.sr-only` 名稱，切換型按鈕須提供 `aria-pressed`。
- **對話框與彈窗**：Modal／Prompt 一律標記 `role="dialog"`、`aria-modal="true"` 與 accessible name，透過 `ShelfModalSurface` 或既有的 `useDialogFocus` 與 `dismissOnEscape` 管理焦點與取消（[renderer-overlay.ts](../../src/renderer/utils/renderer-overlay.ts)）。
- **語意互動元素**：可點擊項目一律使用 `<button>`（或完整鍵盤語意），禁止裸 `<div onClick>`；可拖曳調寬分隔線共用 `ResizeSeparator`（支援方向鍵調整）。
- **鍵盤焦點與終端機**：按鈕、連結、核取方塊和分隔線共用 `:focus-visible`。表單容器標記 `tabFieldScope` 配合 `handleWorkspaceTab`（[workspace-tab.ts](../../src/renderer/utils/workspace-tab.ts)）。工具列與狀態列維持 `tabIndex={-1}`，保留 xterm 的 Tab 輸入及既有工作區快捷鍵。
- **滑鼠按鈕焦點**：[main.tsx](../../src/renderer/main.tsx) 取消一般按鈕在滑鼠主鍵按下時的原生焦點轉移，保留 click、鍵盤啟用和當前選取。可拖曳區域保留原生滑鼠事件。分頁列在拖曳結束或點擊已啟用的分頁時，若焦點仍在本次按下的分頁按鈕上，就還給原操作區。點擊其他分頁可觸發行內改名的失焦儲存。需要原生滑鼠焦點的按鈕可標記 `data-mouse-focus`。開啟對話框、切換工作區或進入編輯模式的元件明確轉移焦點。取消對話框時由 surface 還原開啟前的操作位置。關閉面板後的 Terminal 回焦只在焦點落到文件 body 時執行，保留接著開啟的鍵盤選單。
- **Autopilot 展開列**的 Worker 名稱用正文色，移入時由整列底色及手形游標提示。工作 Note 入口使用 60% Accent 與 40% 正文色，移入改正文色並保留 ↗。這個入口跳過 Tab 與 Shift+Tab，沿用共用滑鼠焦點行為，點擊可開啟 Note。Accept 與 Send 使用正文色和中性細框，Reclaim 使用 Ghost，回報摘要使用次要文字。
- **停用按鈕**：原生 `disabled` 與 `aria-disabled="true"` 的按鈕共用半透明與預設游標。動作的 hover／active 外觀限於可操作的按鈕，提示及鍵盤可見焦點仍依元件契約處理。使用 ARIA 的呼叫端負責阻止啟用。選項列維持其選單樣式及語意。
- **Autopilot Tooltip**：滑鼠指向同面板動作時，該動作的提示優先，包含等待期間。已聚焦的控制項保留焦點與焦點樣式，移開滑鼠後恢復其鍵盤提示。
- **右側面板**使用 `RightPanel` 外框與寬度／清理契約（見 `renderer-shell#1`–`#3`）。標題、精簡標頭動作與返回控制以 [Notes](../../src/renderer/components/NotesView.tsx) 和 [Skills](../../src/renderer/components/SkillsView.tsx) 為參考。分頁見 [NotesList](../../src/renderer/components/NotesList.tsx)，緊湊工具列動作、標題與次要資訊的層級及空狀態見 [Agent Board](../../src/renderer/components/AgentBoard.tsx)。使用上節的共用內容元件，在同一渲染環境核對同角色控制項的字級、顏色、背景、間距及選取狀態，驗收入口見 [Git RightPanel](../verification.md#git-rightpanel)。
- **RightPanel 最頂列**高 43px。既有動作及返回統一使用 `RightPanelIconButton`，16px 線條圖示置於 26px 按鈕。返回箭頭在標題左側，CloseIcon 固定最右並保留面板專屬的 accessible name。按鈕以 `--text-muted` 顯示，hover 使用 `--text` 和 `--surface`，持續選取狀態使用 `--accent`。Tooltip 使用與 aria-label 相同的文字，於 hover 或鍵盤 focus-visible 時出現在按鈕下方。滑鼠指向同列另一按鈕時優先顯示該按鈕的提示。
  Git Commits 清單沿用 Skills 列的上下 10px、左右 16px 內距。標題與提交資訊間隔 2px。每列底部（含末列）都有 1px 的 `--border` 全寬分隔線。
