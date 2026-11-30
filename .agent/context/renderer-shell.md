---
type: context
title: Renderer Right Panel Shell
related:
  - context/config-backup
  - context/mcp
  - context/pm-agent
---

# Renderer Right Panel Shell

## renderer-shell#1 — 右側 panels 共用單一 shell 與 width policy  ·  [Decision]

**Decision:** PM、Notes、Skills、MCP、Backup 與 Dev Tools 都以 `RightPanel` 作為外框。Shell 固定使用 `<aside>` root，負責 resize handle、header wrapper、共用 × 與 accessible name、component-local width state 與 drag cleanup。Feature panel 提供穩定 root class、accessible label、header 內容、body 及 `onRequestClose`，並擁有自己的離開流程。

六個面板的偏好寬度由 `RightPanel` 管理，預設為 400px，拖曳可設定 280–700px。切換或關閉後再開會重新使用預設值。CSS flex 以左側欄佔位後的主區寬度分配空間，為 Terminal 區保留 120px 或主區的一半（取較小者）。空間不足時，開啟的右側面板按偏好寬度縮小，顯示寬度可以低於 280px。視窗縮放只影響顯示寬度。拖曳以當時的顯示寬度為起點，從已受限的起點向外拖曳會保留原偏好。

**Reason:** 共用 shell 讓六個 panel 使用同一套外框、resize、關閉按鈕與 cleanup。各 panel 自行提供 title、Back 與功能按鈕。

**Do not change casually because:** 不要把 width literals 或 resize listeners 放回 feature panels，也不要在沒有新產品需求時將 width 持久化；這些都會重新引入多份 policy 或改變關閉即重設的 lifecycle。

### Gotchas

- Skills 編輯工具列可隨面板寬度換行，按鈕標籤維持完整一行。

- Drag cleanup 必須在 mouseup、window blur 與 unmount 共用同一條 idempotent path，並還原拖曳前的 `body.cursor` / `body.userSelect`，不能假設原值為空字串。

## renderer-shell#2 — Resize 以被拖曳 panel 的起始寬度計算  ·  [Gotcha]

**Symptom:** 多個右側 panel 並排時，拖曳左邊 panel 會突然變得過寬或直接撞到 max width。

**Root cause:** `window.innerWidth - clientX` 只在被拖曳 panel 的右緣等於 viewport 右緣時成立；右邊還有 sibling panel 時，公式會把 sibling 的寬度也算進目標 panel。

**Fix / note:** `mousedown` 記錄 `startWidth` 與 `startX`，`mousemove` 使用 `startWidth + (startX - clientX)` 後再 clamp 到共用 range。

## renderer-shell#3 — 編輯面板確認保存後才離開 · [Decision]

**Decision:** 共用 × 只送出 `onRequestClose`。Notes 與 Skills View 向 renderer UI store 註冊離開規則。從 ×、底部工具列、快捷鍵或其他既有入口收合該面板，或在該面板開啟時選擇另一個未開啟的面板，store 都等待原 View 回報成功再更新可見性。等待期間只處理最先收到的離開請求。已開啟的其他面板可照常獨立關閉。

**Reason:** Notes 等待既有寫入並寫入最後一版草稿，完全空白時沿用刪除語意。Skills 的 flush 共用進行中的 Save，rename 後沿用目前編輯器與已確認的位置。失敗維持面板及草稿，並顯示原因。Skills 寫入結果不明時，重試先讀回最後確認的位置，只有能核對該檔案內容才繼續。

## renderer-shell#4 — Sidebar 拖曳中止後恢復已保存寬度 · [Decision]

Sidebar 拖曳時即時調整寬度，主鍵放開時才保存 160–480px 範圍內的寬度。視窗失焦或 Sidebar 卸載時，中止拖曳並捨棄暫時寬度。放開、中止與卸載均移除拖曳監聽並恢復原有的全頁游標與文字選取樣式，避免遲到的滑鼠事件寫入寬度。
