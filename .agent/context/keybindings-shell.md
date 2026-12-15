---
type: context
title: Keybindings & Shell
related:
  - architecture/terminal-io
  - context/terminal-pty
  - context/settings-config
---

# Keybindings & Shell

> App 快捷鍵如何在 capture phase 贏過 xterm，以及 window/menu shell 行為（外部連結、DevTools 入口、IME composition）。

## keybindings-shell#1 — App 快捷鍵在 Capture Phase 攔截 + stopPropagation  ·  [Decision]

**Decision**：`useKeybindings` 在 window capture phase 監聽 keydown。匹配到已註冊的快捷鍵後執行 action 並 `preventDefault` + `stopPropagation`，事件不會到達 xterm。

帶參數的快捷鍵 action 採 `action_param` 命名，例如 `switchTab_3`。

Web 分頁內的網頁使用獨立 WebContents。焦點在網頁內時，main 從 guest 的 `before-input-event` 接收 macOS 的 Cmd+1～9 或 Windows/Linux 的 Ctrl+1～9，經 `IPC.WEB_SWITCH_TAB` 將分頁編號送回主視窗，由 `useKeybindings` 依目前專案的分頁順序切換。

**Reason**：xterm 會攔截大部分鍵盤事件（包括 Ctrl+D、Ctrl+T 等）。用 capture phase + stopPropagation 確保 app 快捷鍵優先於 xterm。新增快捷鍵只需在 types + defaults + useKeybindings 註冊，不需要改 TerminalView。

**Do not change casually because**：如果讓 xterm 先收到事件再判斷要不要放行，每新增一個快捷鍵都要同步改 TerminalView 的 `attachCustomKeyEventHandler`。

**Exception**：Windows/Linux 的 Ctrl+V（paste）和 Ctrl+C（copy when selected）不是 app 快捷鍵，是瀏覽器原生行為。這兩個在 TerminalView 的 `attachCustomKeyEventHandler` 裡 return false 讓瀏覽器處理（見 `keybindings-shell#3`）。

## keybindings-shell#2 — App 快捷鍵 Capture Phase + stopPropagation  ·  [Gotcha]

**Symptom**：快捷鍵（如 ⌘D、Ctrl+D）在 terminal 有 focus 時沒反應，或同時觸發 terminal 行為。

**Root cause**：xterm.js 在自己的 keydown handler 裡處理鍵盤事件，比 bubble phase 更早。

**Fix**：`useKeybindings` 在 window capture phase 攔截，匹配到 app 快捷鍵後 `stopPropagation`，xterm 完全收不到。新增快捷鍵只需在 types + defaults + useKeybindings 註冊。見 `keybindings-shell#1`。

## keybindings-shell#3 — Windows Ctrl+V/C 需要 Custom Key Event Handler  ·  [Gotcha]

**Symptom**：Windows/Linux 上 Ctrl+V 貼上、Ctrl+C 複製無效。

**Root cause**：xterm.js 預設把 Ctrl+V 當作 `\x16`、Ctrl+C 當作 `\x03` 送進 pty。這兩個不是 app 快捷鍵（不在 useKeybindings 裡），所以 capture phase 不會攔截它們。macOS 用 Cmd+V/C 不受影響。

**Fix**：在 TerminalView 用 `term.attachCustomKeyEventHandler()` 對非 Mac 平台攔截 Ctrl+V 和 Ctrl+C（有選取時），return `false` 讓瀏覽器處理。

## keybindings-shell#4 — Renderer 外部連結保留來源並交給 app-level intent gate  ·  [Gotcha]

**Symptom**：在 renderer 放 `<a href="https://...">` 沒加 `target="_blank"`，點下去整個 app window 跳到那個網址，terminal state 全失。

**Root cause**：Electron 預設沒有區分內部/外部連結；而 main 的 `setWindowOpenHandler` / `will-navigate` defense path 無法可靠推回 renderer 當下的 project/tab。只在 main 依 active project 猜來源會在 tab switch race 下歸錯 owner。

**Rule**：
- renderer capture listener 保留 `<a>` 的原始 href 與 owning Agent/Notes source，送 Link Open Gate；預設 Shelf 內開啟，明確 external 才送外部 FIFO gate。原事件一律阻止，不依 active project 猜來源。
- renderer 所有 `<a href="http(s)://...">` 仍加 `target="_blank" rel="noopener noreferrer"`，讓未經 capture 的 defense path 不會帶走 app window。
- 不要在 renderer 用 `window.location = url` 跳外部網址。
- 需要程式化開外部連結時，送 typed external-URL intent；只有 central gate 在使用者選 Open 後可呼叫 default-app side effect。

**Do not change casually because**：不要拿掉 main 的 `setWindowOpenHandler` / `will-navigate` defense，也不要略過 gate 的 scheme allowlist（只放 HTTP(S)/mailto）。`browser_open` 是開 Shelf Web tab 的另一份安全契約，不可混用。見 `external-url-intent#1`、`external-url-intent#3`。

## keybindings-shell#5 — Win/Linux DevTools 寫死在 main，刻意不走 renderer keybinding  ·  [Gotcha]

**Symptom**：Win/Linux 沒有選單列（為消除 Alt 撕裂感，`createWindow → win.removeMenu()`），但 F12 / Ctrl+Shift+I 仍能開 Chromium DevTools。

**Root cause**：DevTools 原本靠選單 `role: 'toggleDevTools'` 提供 accelerator，removeMenu 後會一起失效。改在 main 的 `before-input-event` 用 `isDevToolsKeyEvent`（`devtools-guard.ts`）攔 F12 / Ctrl+Shift+I → `webContents.toggleDevTools()`。

**Why it doesn't double-trigger**：三平台都接線。Win/Linux 選單已移除，main 是唯一 handler。macOS 選單的 toggleDevTools accelerator 是 **Cmd+Alt+I**，跟 F12 / Ctrl+Shift+I 不撞，所以 mac 上是「純加法」（多了 F12/Ctrl+Shift+I 兩個入口），不會 toggle 兩次互相抵消。

**Do not change casually because**：
- **不要「統一」改走 renderer keybinding 系統** — DevTools 是 renderer 壞掉時的逃生口，走 renderer keybinding 會「renderer 一死快捷鍵也死」。main 的 input 層不受 renderer 影響，這是刻意設計。
- **predicate 不要加 Cmd+Alt+I** — 那是 mac 選單已綁的，加了才會在 mac 雙觸發。維持只配 F12 / Ctrl+Shift+I。
- ⚠️ 易混淆：renderer 的 `toggleDevTools` keybinding（mod+shift+d）開的是 app 自己的 **DevToolsPanel**，不是 Chromium DevTools，同名但無關。

## keybindings-shell#6 — 攔方向鍵/Enter 的 keydown handler 必須擋 IME composition，否則中文選字壞掉  ·  [Gotcha]

**Symptom**：在面板的 free-text input 打中文，按 ↑/↓ 選字候選時，**被拿去切換選項**（還順手 blur 掉 input），無法選字；按 Enter 變成提前送出。

**Root cause**：面板用 `window.addEventListener('keydown', …, true)`（capture phase，要贏過 xterm/全域 combo）或元件 `onKeyDown` 攔 ArrowUp/Down/Enter 做選項導航。**IME 組字期間**，候選視窗就是靠這些鍵驅動 —— 若 handler 沒先看 `isComposing` 就 `preventDefault` + 改 state，等於把鍵從 IME 手上搶走。

**Fix**：handler **最前面**統一 `if (isComposing) return`（native event 用 `e.isComposing`；React SyntheticEvent 用 `e.nativeEvent.isComposing`），整組候選驅動鍵（方向、Enter、Space、Esc）一律讓 IME 先吃。把決策抽成純函式（`decidePickerKey` / `decideCommandPickerKey`）讓這條規則可單測。**只擋「有 focus 可編輯元素」的面板** —— 像 FolderPicker 那種「全域逐字攔截、沒有 `<input>`」的就沒有 composition、不適用。已套：`PickerPanel`（AskUserQuestion）、`CommandPicker`、`QuickNoteOverlay`（Enter）。

## keybindings-shell#7 — Normal exit prepares Agent history before destructive shutdown  ·  [Decision]

**Decision:** Window close, Quit and update installation share a main-owned exit gate. Native close/quit
is synchronously prevented until renderer history preparation succeeds. Main coalesces repeated exit
requests and correlates acknowledgements by current webContents plus request id. A save failure offers
Retry or Cancel exit, defaulting to cancellation. Renderer non-response after 10 seconds additionally
offers explicit Exit anyway with an unsaved-content warning; timeout never implies success.

**Reason:** Renderer holds throttled dirty snapshots until main acknowledges its SQLite writes. Closing the window first destroys
the only process that can flush them. Waiting only for existing writes misses both unstarted batches and
streaming chunks. Stopping/destroying Views before persistence makes Cancel unable to preserve their
operation; waiting for the model to finish can hang on long tasks or permission prompts.

**Do not change casually because:** Preparation snapshots received content without marking live runtime
complete or stopping the provider. Partial replies/thinking carry persisted interruption metadata; this is
not task completion or automatic task/queue recovery. Failed dirty batches survive UI trimming for retry.
Cancelled/timed-out attempts cannot acknowledge a later request. Exit I/O is serialized with retries and
tracked by teardown so concurrent collection cannot resurrect deleted history. Only a successful prepare
or the explicit unresponsive-renderer escape hatch permits shutdown. OS kills/crashes and unrelated
editor drafts are outside the guarantee; never describe this as saving all app data.

### Gotchas

- During prepare, a renderer overlay and keybinding guard block new local edits; cancellation releases
  them without removing tabs. Main's reload shortcut is also blocked while exit preparation is pending.
- `quitAndInstall` must run inside the approved commit callback, not before the gate or merely after an
  install-confirmation dialog. Shutdown is idempotent because lifecycle events can converge.

## keybindings-shell#8 — Connect-prompt autofocus follows foreground visibility  ·  [Decision]

**Decision:** A disconnected Project's connect prompt uses a stable callback ref and a Project
identity key. Autofocus runs on prompt mount/Project switch or when a blocking overlay closes;
Quick Note, Settings, Command Picker, Search Everywhere, Project Edit and exit preparation suppress it while open.
Unrelated store updates must preserve the current input focus and draft.

Search Everywhere closes its modal before routing the selection. Selecting a disconnected Project
then gives focus to its Connect button, and a fresh Enter starts the connection. Repeated or
composing Enter events do not activate the button.

Background Autopilot workers mount their tabs hidden in the Shell document and preserve the selected Project and input focus.

**Reason:** An inline callback ref is replaced on each App render. React reattaches it, so an
unconditional `.focus()` steals focus from Quick Note after sidebar or background state updates.
Quick Note focuses on open and restores textarea focus after a failed save, when Chromium
has blurred the disabled textarea. This lets Enter retry the same text and attachments.
Neither transition repairs focus stolen by an unrelated render. Keeping callback
identity tied only to the blocked state preserves Enter-to-connect after an overlay closes.

**Do not change casually because:** A mount-only callback without overlay transitions loses
keyboard focus restoration; repeatedly refocusing Quick Note leaves competing focus owners.
Notes E2E covers sidebar updates, disconnected Project switches with an open draft, and
Enter-to-connect after closing the overlay.

## keybindings-shell#9 — Agent 停止手勢由有焦點的 pane 接收 · [Decision]

`InputZone` 在 window capture 觀察事件，依事件路徑限定於可見的 Agent pane，並排除 IME 組字、重複 Escape 和有 renderer overlay 的情況。候選 Escape 必須抵達 window bubble 且未被 `preventDefault()`，才會進入關閉選單或停止的判斷。選單、預覽或對話框用掉的 Escape 會使下一次停止手勢從零起算。

Agent 權限面板、結構化問詢及本機設定選單依各自的面板範圍處理鍵盤事件。Composer 的 slash 選單保留 textarea 焦點，由 composer 處理方向鍵及 Enter，並由上述 Escape handler 關閉。焦點及停止行為見 [agent-ui#17、#18](agent-ui.md)。有條件的 capture 遷移方向見 [IMP-7](../improvements.md#imp-7--鍵盤事件的-capture-認領)。

## keybindings-shell#10 — 視窗回焦沿用 Chromium 的輸入焦點 · [Decision]

Chromium 在主視窗文件保留聚焦元素與游標位置，涵蓋 Notes、Agent composer、對話框和 split 中的 Terminal。視窗回焦時，renderer 讀取目前專案與分頁的 store snapshot，並清除該分頁的未讀標記。Shelf 對話框透過同文件的 `ShelfModalSurface` 管理焦點還原。

切換分頁時，Clear History 對話框隨來源 Agent pane 失去可見性而同步卸載。Chromium 先釋出 modal top layer，Terminal 才能取得輸入焦點。

面板關閉的 Terminal 聚焦流程會主動聚焦第一個符合 selector 的 Terminal。視窗回焦時呼叫這個流程可能搶走其他輸入元件或相鄰 split pane 的焦點。長期註冊的 focus listener 須在事件發生時讀取 store，才能反映掛載後切換的 Project 與 tab。

## keybindings-shell#11 — 對話框關閉手勢與遮罩層級 · [Decision]

已有遮罩關閉入口的編輯器、確認窗與 picker，以直接按在遮罩上的滑鼠事件觸發關閉。從內容區拖到遮罩放開會保留對話框與草稿。Settings 透過 Cancel、關閉按鈕或 Escape 取消。Settings、Folder Picker、Command Picker 與 Quick Note 的遮罩層級高於背景右鍵選單。

New Project 將焦點放在資料夾搜尋欄。Up、breadcrumb 與清單滑鼠操作會將焦點交回搜尋欄。搜尋有內容時，Escape 清除搜尋並取消反白。搜尋為空時，Escape 關閉對話框。搜尋欄將 IME 組字期間的 Enter 和 Escape 交給輸入法。瀏覽步驟只有一個搜尋欄，Tab 和 Shift+Tab 保留焦點。

Project Edit 的 Escape 先關閉內層色盤，表單草稿可繼續編輯。Worktree Create 在對話框內沿用 Escape 取消，建立中由既有 in-flight guard 擋住。Finish／Abandon 確認窗開啟時取得鍵盤焦點，閒置時 Escape 取消，執行中保留確認窗。確認窗仍擁有焦點時，離開會將焦點交還給原本的元素。

## keybindings-shell#12 — Terminal 搜尋的選取隨作用中分頁更新 · [Gotcha]

**Symptom**：切換 Terminal 分頁後，搜尋欄保留原關鍵字，目的分頁卻沒有高亮。用搜尋快捷鍵關閉時，舊的搜尋選取也可能留在 Terminal。

**Root cause**：xterm SearchAddon 隸屬個別分頁，搜尋欄的關鍵字則跨分頁共用。搜尋只在輸入變更時執行，且 `clearDecorations()` 保留 xterm 的文字選取。分頁顯示時重新 fit 若改變行數，xterm 會清除已建立的選取。

**Fix**：搜尋欄開啟或切換目標時，先 fit 作用中的 Terminal，再套用已確認的關鍵字。查詢或目標更換及搜尋欄卸載時，以空查詢清除舊的搜尋選取。零命中顯示 `0/0`。切換分頁仍沿用分頁原有的焦點流程。搜尋欄關閉且仍持有焦點時，優先回到原先可見的焦點元素，其次聚焦目前 Terminal。IME 組字完成後才採用關鍵字，組字期間將 Enter 和 Escape 交給輸入法。

**Related**：`keybindings-shell#6`、`keybindings-shell#10`、[Terminal 搜尋 E2E](../../e2e/terminal-search.spec.ts)。

## keybindings-shell#13 — 對話框、Settings 分頁與選單的鍵盤範圍 · [Decision]

Settings 和 Project Edit 的 Tab 在目前表單的可編輯欄位間循環。委派選擇器初始聚焦 Cancel，方向鍵移動選擇，Escape 送出取消並回到原焦點。Settings 以方向鍵與 Home／End 切換分頁。

Sidebar 專案列與已聚焦的 TabBar 分頁可用 Shift+F10 或 Context Menu 鍵開啟操作。TabBar 的 New tab 按鈕可用 Enter 或 Space 開啟。以鍵盤開啟時，選單聚焦第一個可用操作，方向鍵與 Home／End 移動焦點，Escape 回到入口。

滑鼠右鍵開啟 Sidebar 的 Project 或 worktree 選單時，焦點移到選單容器。Chromium 會在右鍵按下時聚焦列，若焦點留在列上，Escape 會觸發列的 `:focus-visible` 外框與焦點 tooltip，後續 Enter 也會啟用列。滑鼠選單關閉時釋放焦點，保留列的選取狀態與 hover 行為。

## keybindings-shell#14 — 桌面資訊列與工具列的鍵盤入口 · [Decision]

**Decision**　資訊列與工具列的資訊和操作略過 Tab／Shift+Tab。保留原生按鈕語意及滑鼠操作，並由對應的快捷鍵或命令提供需要的鍵盤入口。Agent status bar 是第一個採用此規則的區域。它的額度說明保留 hover 與可存取描述。

**Reason**　工作區預設將鍵盤保留在目前內容。選單或確認對話框開啟後接管自己的鍵盤操作。Agent 狀態列的選單與確認視窗關閉時，焦點回到仍可見的同一 Agent View composer。View 隱藏時關閉這些介面，由新 View 管理焦點。

**Do not change casually because**　只調整相關控制項的 Tab 順序與滑鼠聚焦行為，保留其他鍵盤焦點提示。盤點對等命令時要核對執行路徑。Agent 的 `/model`、`/effort` 和 `/permission` 選單會送出 provider slash 並依 FIFO 排隊。狀態列選單使用獨立 session control。Clear History 清除 Shelf 本機顯示與儲存的歷史，provider `/clear` 處理 provider 對話。

## keybindings-shell#15 — 工作區巡覽與 Agent 歷史焦點 · [Decision]

Shelf 主視窗內所有專案沿用同一套 Tab 規則。終端、編輯器與 composer 補全先接收自己的按鍵，Web guest 管理頁面內的巡覽。尚未處理的普通 Tab／Shift+Tab 取消 Chromium 循序巡覽，因此從空白處、body 或單一輸入出發時保留焦點，新加入的頁面按鈕和連結也適用。明確的多欄位表單以 `data-tab-fields` 標出範圍，焦點在可見、可編輯且啟用的欄位間循環。面板和清單沿用各自的方向鍵、Enter 與 Escape。滑鼠、快捷鍵與程式主動聚焦仍可使用。

Chromium 按下滑鼠時會聚焦可捲動的歷史區或其內容。從編輯欄位點進歷史時，普通點擊完成且文字選取為空才還原欄位焦點。這讓下一個 Esc 和 Enter 仍由原輸入處理。拖選保留瀏覽器選取與複製，滾輪、捲軸和歷史內的按鈕與連結仍由正常指標事件處理。主動聚焦歷史後的 PageUp／End 仍可閱讀。

Agent 設定選單將初始焦點交給目前選項。方向鍵和 Enter 由選單內的焦點處理。Escape 可從同一 Agent pane 的歷史、composer 或剛點過的空白處取消，還原 composer 焦點，並消耗本次 Stop 手勢。若有上層覆蓋、IME、另一個 pane 或真正的權限／問詢面板，該介面沿用自身按鍵規則。

GitHub Skill Import 預覽完成時，若 renderer 有開啟的覆蓋層，預覽仍顯示在 Skills 面板，按鍵保留在前景。一般預覽流程會聚焦匯入按鈕，Shift+Tab 保留該焦點，Escape 取消後還原匯入入口。

## keybindings-shell#16 — 從快捷鍵進入工作區控制項 · [Decision]

**Focus workspace controls** 預設為 macOS 的 ⌘⇧F6，其他平台為 Ctrl+Shift+F6。若舊設定已將這組按鍵指派給既有動作，載入時保留原指派，將新增動作留為未綁定。重複按下會依畫面順序聚焦可用的控制項，包括 Projects 和右側面板的調寬分隔線、底部工具列與 Agent 額度。分隔線沿拖曳方向調整，每次 16 px，Home／End 調至設定範圍端點。額度在有焦點時顯示與 hover 相同的說明。Escape 離開控制項，若同 renderer 的原焦點仍可用則交還焦點。一般 Tab 沿用工作區規則。

Skills、MCP、Backup、Autopilot 各有可設定的切換動作，預設未綁定。從 Settings 的關閉按鈕按向下鍵可進入分頁列。在 Shortcuts 分頁按 Enter 進入清單，以方向鍵選擇、Enter 開始錄製、Backspace 或 Delete 清除、Esc 取消錄製。錄製完成後可用平台修飾鍵加 Enter 儲存。

Web 權限、Browser Open 和 External Link 提示在各自的對話框接收方向鍵、Enter 與 Escape。方向鍵更新選項反白，DOM 焦點留在對話框。Escape 等同 Deny 或 Cancel。佇列切換時新對話框接收焦點，仍按住的 Enter 交由重複按鍵防護處理。Agent status bar 開啟的選單保留 composer 焦點和同 pane 的 Escape 優先序。

## keybindings-shell#17 — 待處理清單的導覽與焦點

Settings 的「開關待處理清單」預設未綁定，主視窗與獨立專案視窗皆受理。輸入法組字時略過動作，長按快捷鍵只切換一次。其他 modal 擁有鍵盤時略過動作。底欄和獨立視窗工具列的入口也可經 Focus workspace controls 抵達。

浮層開啟時預選第一列。方向鍵重新選取，Enter 只執行導覽。切換工作區前接管導覽用的 Enter，放開前攔截重複鍵，讓原介面的核准與提問維持各自的操作。目標可見且既有分頁自動聚焦完成後，再核對阻塞仍存在並聚焦原控制項。Escape 交由模態對話框復原開啟前的焦點與文字游標，數量歸零後仍可關閉浮層。

跨視窗導覽由目的 renderer 確認本地阻塞，再由 main 重驗所有權並喚起視窗。喚起前在目的 WebContents 攔截仍按住的 Enter；目的 renderer 也套用同一鍵的防護，直到放開或收到新的一次按下。


## keybindings-shell#18 — Search Everywhere opens on two bare Shift taps · [Decision]

Both Shelf windows detect two complete Shift press-and-release cycles within 350 ms. Other keys, repeat, a modifier chord, composition and loss of focus clear the gesture. A Web guest uses its native input events and asks the owning Shelf renderer to open the overlay. The renderer arbitrates against visible overlays and exit preparation.

Settings → Shortcuts records two Shift taps or a standard key combination. Clearing the binding disables its keyboard entry. On macOS, Edit → Search Everywhere… remains available and has no Electron accelerator. Within Search Everywhere, Tab and Shift+Tab cycle scopes and ArrowUp or ArrowDown wraps within the selectable results. Enter and Escape yield to IME composition.
