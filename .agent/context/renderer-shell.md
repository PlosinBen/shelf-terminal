---
type: context
title: Renderer Right Panel Shell
related:
  - contracts/ui-styles
  - context/config-backup
  - context/mcp
---

# Renderer Right Panel Shell

## renderer-shell#1 — 右側 panels 共用單一 shell 與 width policy  ·  [Decision]

**Decision:** Autopilot、Notes、Git、Skills、MCP、Backup 與 Dev Tools 都以 `RightPanel` 作為外框。Shell 固定使用 `<aside>` root，負責 resize handle、header wrapper、共用 CloseIcon 與 accessible name、component-local width state 與 drag cleanup。Feature panel 提供穩定 root class、accessible label、header 內容、body 及 `onRequestClose`，並擁有自己的離開流程。

各面板的偏好寬度由 `RightPanel` 管理，預設為 400px，拖曳可設定 280–700px。切換或關閉後再開會重新使用預設值。CSS flex 以左側欄佔位後的主區寬度分配空間，為 Terminal 區保留 120px 或主區的一半（取較小者）。空間不足時，開啟的右側面板按偏好寬度縮小，顯示寬度可以低於 280px。視窗縮放只影響顯示寬度。拖曳以當時的顯示寬度為起點，從已受限的起點向外拖曳會保留原偏好。

**Reason:** 共用 shell 讓各 panel 使用同一套外框、resize、關閉按鈕與 cleanup。各 panel 自行提供 title、Back 與功能按鈕。

**Do not change casually because:** 不要把 width literals 或 resize listeners 放回 feature panels，也不要在沒有新產品需求時將 width 持久化；這些都會重新引入多份 policy 或改變關閉即重設的 lifecycle。

### Gotchas

- Skills 編輯工具列可隨面板寬度換行，按鈕標籤維持完整一行。

- Drag cleanup 必須在 mouseup、window blur 與 unmount 共用同一條 idempotent path，並還原拖曳前的 `body.cursor` / `body.userSelect`，不能假設原值為空字串。

## renderer-shell#2 — Resize 以被拖曳 panel 的起始寬度計算  ·  [Gotcha]

**Symptom:** 多個右側 panel 並排時，拖曳左邊 panel 會突然變得過寬或直接撞到 max width。

**Root cause:** `window.innerWidth - clientX` 只在被拖曳 panel 的右緣等於 viewport 右緣時成立；右邊還有 sibling panel 時，公式會把 sibling 的寬度也算進目標 panel。

**Fix / note:** `mousedown` 記錄 `startWidth` 與 `startX`，`mousemove` 使用 `startWidth + (startX - clientX)` 後再 clamp 到共用 range。

## renderer-shell#3 — 編輯面板確認保存後才離開 · [Decision]

**Decision:** 共用 × 只送出 `onRequestClose`。Notes 與 Skills View 向 renderer UI store 註冊離開規則。從 ×、底部工具列、快捷鍵或其他既有入口收合該面板時，store 等待該 View 回報成功才關閉。同一編輯器的重複關閉請求共用一次檢查。其他面板可獨立開關。

**Reason:** Notes 等待既有寫入並寫入最後一版草稿，完全空白時沿用刪除語意。Skills 的 flush 共用進行中的 Save，rename 後沿用目前編輯器與已確認的位置。失敗維持面板及草稿，並顯示原因。Skills 寫入結果不明時，重試先讀回最後確認的位置，只有能核對該檔案內容才繼續。

## renderer-shell#4 — Sidebar 拖曳中止後恢復已保存寬度 · [Decision]

Sidebar 拖曳時即時調整寬度，主鍵放開時才保存 160–480px 範圍內的寬度。視窗失焦或 Sidebar 卸載時，中止拖曳並捨棄暫時寬度。放開、中止與卸載均移除拖曳監聽並恢復原有的全頁游標與文字選取樣式，避免遲到的滑鼠事件寫入寬度。

## renderer-shell#5 — 主題色與靜態樣式 token · [Decision]

Renderer 由 `buildThemeVars()` 套用平鋪的 CSS 變數。破壞性操作使用 danger 底色、hover 底色及共用前景；diff 新增與刪除各有前景和背景，行號使用同組前景。委派標題與焦點環使用各自的主題色。字級、間距、圓角、陰影、層級與動畫時間的靜態定義集中於 `src/renderer/styles/tokens.css`，由 renderer 入口先載入 token，再依原始 cascade 順序載入各領域樣式。跨模組的共同規則依入口順序覆寫。見 [UI 樣式與 Token 契約](../contracts/ui-styles.md) 與 [Renderer 樣式位置](../map.md#renderer-srcrenderer)。

短按與 hover 的色彩過渡用 `--motion-fast`。浮層和選擇面板掛載時以 `--motion-normal` 淡入。關閉沿用既有的卸載、焦點與鍵盤處理時機。Reduced motion 在 token 樣式中停用動畫與過渡。視窗級浮層依序排列為 context menu、modal、權限提示、連結預覽與退出確認。

命令選擇器在寬工作區也受自身寬度上限約束。長標籤在列內換行，命令文字依可用空間截斷，保留目標欄。

## renderer-shell#6 — 待處理清單

主視窗底欄在版本號左側顯示全 App 的即時阻塞數量。獨立專案視窗的工具列顯示同一數量。歸零時隱藏按鈕。浮層沿用 Command Picker 的版型和原生模態對話框。每列跳轉至原介面處理。來源解除後立即退列。

投影依序顯示 Agent 權限或提問與背景 App 授權、Autopilot worker 初始化失敗、可手動重連的 Agent 分頁。同分頁的權限優先於提問，登入畫面遮擋時兩者都退列。重連判斷與 Agent 的連線提示共用。Worker 以專案及儲存 View 的識別值優先找到任一視窗開啟中的分頁。分頁缺席時，只有主視窗具有已登錄的 parent 側欄操作列才收錄。導覽會展開該 parent 的清單與指定列的詳情。

各 renderer 同步觀察自己持有的來源。Agent 分頁只監聽決策、登入與重連相關欄位，串流文字更新不通知清單。Main 依首次觀察順序排列同級項目，為解除後再次出現的識別值分配新序號。原選取失效後保持空白，直到使用者重選或再次開啟浮層。視窗重新聚焦、系統喚醒及導覽前重新讀取來源。鍵盤規則見 [keybindings-shell#17](keybindings-shell.md#keybindings-shell17--待處理清單的導覽與焦點)。

背景 App 授權附原始期限的剩餘時間。選取後向 main 重驗有效性，再由有權決定的視窗展開提示。背景列在核准、拒絕、撤回或逾時前維持計數。前景 External URL intent 優先使用模態表面。

## Git RightPanel

BottomBar 的 Git 開關使用共用 RightPanel。開啟、切換目前專案或檢視，以及手動 Refresh 時查詢狀態或目前 HEAD 的最近 30 筆提交摘要。Commits 以單行 subject 為主，截斷時可用滑鼠或鍵盤焦點查看完整標題。選取提交後在同一面板載入完整訊息及變更檔案，返回時還原原列焦點和清單捲動位置。選取檔案時查單檔 diff。Changes 依序顯示 Staged、Conflicts、Unstaged、Untracked，保留 Git 區內順序及跨區重複項目。Tracked 檔案比較 HEAD 與磁碟，未追蹤檔案比較空白與磁碟。提交詳情中的檔案與 diff 共用第一個 parent，初始提交使用空樹。

Git diff 使用 React modal 顯示單檔，提供 Unified、Split 及複製 `path:line`。原生 dialog 負責 Tab 巡覽，Git diff 攔截 Tab 的冒泡以避開工作區的表單欄位巡覽。Changes 和提交詳情都可用 Escape 或關閉鈕回到觸發列，再從清單選取其他檔案。載入期間也可關閉，關閉後捨棄延遲結果。文字 lockfile 適用相同的單檔 diff 流程，預覽上限依 patch 計算，原檔較大時仍可預覽小幅修改。二進位 diff 或超出 256 KiB 或 4,000 行的 patch 顯示提示。


## renderer-shell#7 — Search Everywhere shares the modal and theme contract · [Decision]

Main and detached windows render the same centered Shelf modal with All and one scope per provider. In the main footer, Search Everywhere sits beside Projects before the right-panel divider, leaving the Sidebar header for project controls. In a detached project window, the button sits before Attention Queue and stays available when the tab bar or queue is absent. Both buttons open the modal in their own window and show the current shortcut in their tooltip when assigned.

The footer truncates the working directory first. With memory display enabled, widths up to 700 CSS px give location and memory a separate row above the controls. The footer uses tighter control spacing at widths up to 520 CSS px.

On Escape, `ShelfModalSurface` restores the invoking element and its text selection. Keep Search Everywhere visibility out of the App's deferred Terminal focus effect so an Agent composer retains focus beside a split Terminal. Choosing a result closes the overlay before routing to the project or tab. Selecting a disconnected project focuses its Connect button in the main window after the modal has restored focus. The button starts the connection on a separate activation. An empty query shows recent destinations from this app session and omits the current project and tab. The interface uses the existing theme variables and shows loading only while work is pending.

See [Search Everywhere architecture](../architecture/search-everywhere.md) and [UI style tokens](../contracts/ui-styles.md).
