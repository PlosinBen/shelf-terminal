---
type: reference
title: Shelf — 待評估改善項目
---

# 待評估改善項目

記錄值得接續評估的問題，不代表已採納方案或授權實作。依 feedback-discipline 在相關工作、問題重現或約定條件成立時查閱，不逐回合提醒。此清單只收 Shelf 專案項目；共用 skill 問題應回到其可維護來源。

已確認並完成的項目移出清單；必要現況與理由歸入對應永久文件。沒有實際重複證據的項目，不標為重複失誤。

## IMP-4 — Copilot 在 Alpine arm64 的 standalone CLI 無法啟動對話

- 狀態：使用者同意暫緩；保留既有問題，不作本輪 SDK 升版與主要功能交付的阻擋。
- 問題與證據：CLI1.0.103 與1.0.114 的 linuxmusl-arm64 standalone 都在 native bootstrap 失敗，`--version` 成功不足以證明可用。Debugger 捕捉到 cli-native.node 初始化查找 Node-API symbol 回 null；ELF GNU hash 無法查到所需 API。同一份解出的 CLI 由系統 Node 啟動，提供 Bash 後，隔離 ACP 模型 fixture 的停止／恢復通過。現況邊界見 [agent-providers#9](context/agent-providers.md)。
- 影響：已重現於 Alpine arm64 的 Copilot 對話，非本次升版新增的已知回歸；不外推至所有 musl 架構，也不代表 Claude 的 Alpine 路徑或整個 Shelf 不支援 Alpine。
- 建議落點：優先驗證上游修復的 standalone artifact。未採用解包後改系統 Node 啟動的 workaround，也不配送手動改寫 ELF 的 binary；暫存 GNU hash 重建實驗未得到可用修復。
- 再檢視條件：上游發布相關修復、有實際 Alpine 使用需求，或準備調整 musl 支援範圍時。重新驗證須包含 ACP initialize、新對話、工具執行與停止後恢復，不只執行版本指令。

## IMP-5 — Copilot 載入原對話後的 Shelf 工具搜尋偶發空結果

同一個 session 在 Stop 前後以相同範圍 `shelf` 和關鍵字 `skill` 搜尋，曾從 7 個工具變成空清單。後續測試在恢復後成功直接呼叫已找到的工具，該回合沒有新的搜尋結果可供比對。維持待觀察。

再次出現時，依 [MCP 診斷說明](verification.md) 對照同一回合的 `tool_search_output` 與 Shelf 最近的 `tools/list` 回應，確認 `update_app_skill` 在哪一層消失。

## IMP-7 — 鍵盤事件的 capture 認領

若重現跨元件搶鍵或背景問詢誤核准，再評估 capture 遷移。現行事件歸屬見 [keybindings-shell#9](context/keybindings-shell.md)，焦點隔離與 IME 驗證見 [驗證文件](verification.md)。

## IMP-8 — Session 固定欄位的傳送時機

下次調整 session 通訊協定時，依[路由與 session 識別契約](contracts/agent-wire-protocol.md)評估哪些固定欄位可以只在開啟 session 時傳送。

## IMP-9 — 獨立視窗提示文字的 CSS 選擇器

下次修改「專案已在獨立視窗開啟」提示的 [JSX](../src/renderer/App.tsx) 或[樣式](../src/renderer/styles/overlays.css) 時，將 `.project-window-prompt > span` 改為提示文字專用 class。現有選擇器依賴直接子元素的標籤，加一層容器會失去樣式，新增同層 span 也會套用相同字級與顏色。沿用 [project-window E2E](../e2e/project-window.spec.ts) 核對提示仍為 14px 與次要文字色。
