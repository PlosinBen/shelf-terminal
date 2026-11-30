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

Width policy 的單一來源是與 shell 同檔 export 的 `RIGHT_PANEL_WIDTH`：共用 range 是 `280–700`，defaults 為 MCP `440`、Notes `380`、PM `380`、Skills `480`、Dev Tools `320`、Backup `400`。Panel 關閉會 unmount，再開時回到 default；width 不寫 renderer store 或 settings。

**Reason:** 共用 shell 讓六個 panel 使用同一套外框、resize、關閉按鈕與 cleanup。各 panel 自行提供 title、Back 與功能按鈕。

**Do not change casually because:** 不要把 width literals 或 resize listeners 放回 feature panels，也不要在沒有新產品需求時將 width 持久化；這些都會重新引入多份 policy 或改變關閉即重設的 lifecycle。

### Gotchas

- Drag cleanup 必須在 mouseup、window blur 與 unmount 共用同一條 idempotent path，並還原拖曳前的 `body.cursor` / `body.userSelect`，不能假設原值為空字串。

## renderer-shell#2 — Resize 以被拖曳 panel 的起始寬度計算  ·  [Gotcha]

**Symptom:** 多個右側 panel 並排時，拖曳左邊 panel 會突然變得過寬或直接撞到 max width。

**Root cause:** `window.innerWidth - clientX` 只在被拖曳 panel 的右緣等於 viewport 右緣時成立；右邊還有 sibling panel 時，公式會把 sibling 的寬度也算進目標 panel。

**Fix / note:** `mousedown` 記錄 `startWidth` 與 `startX`，`mousemove` 使用 `startWidth + (startX - clientX)` 後再 clamp 到共用 range。

## renderer-shell#3 — 編輯面板確認保存後才離開 · [Decision]

**Decision:** 共用 × 只送出 `onRequestClose`。Notes 與 Skills View 向 renderer UI store 註冊離開規則。從 ×、底部工具列、快捷鍵或其他既有入口收合該面板，或在該面板開啟時選擇另一個未開啟的面板，store 都等待原 View 回報成功再更新可見性。等待期間只處理最先收到的離開請求。已開啟的其他面板可照常獨立關閉。

**Reason:** Notes 等待既有寫入並寫入最後一版草稿，完全空白時沿用刪除語意。Skills 的 flush 共用進行中的 Save，rename 後沿用目前編輯器與已確認的位置。失敗維持面板及草稿，並顯示原因。Skills 寫入結果不明時，重試先讀回最後確認的位置，只有能核對該檔案內容才繼續。
