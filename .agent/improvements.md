---
type: reference
title: Shelf — 待評估改善項目
---

# 待評估改善項目

記錄值得接續評估的問題，不代表已採納方案或授權實作。依 feedback-discipline 在相關工作、問題重現或約定條件成立時查閱，不逐回合提醒。此清單只收 Shelf 專案項目；共用 skill 問題應回到其可維護來源。

已確認並完成的項目移出清單；必要現況與理由歸入對應永久文件。沒有實際重複證據的項目，不標為重複失誤。

## IMP-1 — Docker／SSH 測試 wrapper 可能掩蓋失敗

- 狀態：待評估。
- 問題與證據：[package.json](../package.json) 的 `test:docker`／`test:ssh` 在 build／測試鏈後以分號接 `docker rm -f`。依 shell exit-status 語意，清理成功可能使整個 script 回傳 0，即使前段失敗；目前是來源檢閱發現，未執行產品失敗重現，亦未確認有多次誤報案例。
- 影響：只依 wrapper exit code 可能誤判通過；執行時仍需讀完整輸出。現有邊界見 [verification.md](verification.md)。
- 建議落點：測試 scripts 的退出狀態與 cleanup；先以隔離 probe 重現前段失敗／清理成功的組合，再評估最小修改與回歸檢查，不直接啟動容器或改 script。
- 再檢視條件：修改這兩個 scripts、執行相應測試，或發現 wrapper 成功但測試輸出失敗時。

## IMP-2 — Electron E2E 失敗證據的產生與保存尚未確認

- 狀態：待評估。
- 問題與證據：[playwright.config.ts](../playwright.config.ts) 同時設定 `retries: 0` 與 `trace: 'on-first-retry'`；[共用 fixture](../e2e/helpers.ts) 自行啟動 Electron／取得 page，並在 teardown 刪除 userData。不能由自動 screenshot 設定推論實際附圖，也不能期待 teardown 後仍有 app log。尚未實跑確認 artifact 行為，沒有宣稱曾發生多次證據遺失。
- 影響：失敗後可能缺少定位資訊，或 agent 需要再次重現才能取得；實際影響範圍仍待執行確認。
- 建議落點：驗證 harness／artifact 保存；先在隔離測試環境製造可控失敗，檢查 trace、截圖與 log，再依缺口選必要修改。若需改 fixture／測試，依 repo worktree 規則進行。
- 再檢視條件：修改 Playwright／fixture／證據流程，或需要依賴 E2E artifact 定位失敗時。

## IMP-3 — Codex 回答的 moderation/display 尚未處理

- 狀態：接受現況、暫不實作；保留回檢。完整呈現機制不作為升版前置條件。
- 問題與證據：[Codex translator](../agent-server/providers/codex/app-server-translate.ts) 直接轉送回答文字，未消費上游 moderation/display；觸發範圍及實際影響尚未驗證。現行決策、契約邊界與來源見 [agent-providers#57](context/agent-providers.md)。
- 影響：若收到指定回答的隱藏、替代或封鎖指示，Shelf 仍沿用原文字呈現；不代表工具授權或既有錯誤處理失效。
- 建議落點：Codex provider 的訊息轉換與診斷；先以無害 fixture 確認適用語意與缺口，再評估最小處理。若實作，須覆蓋串流、完成、持久化與重開，不先引入完整 Chat 介面。
- 再檢視條件：後續 Codex 升版、修改回答或歷史處理；收到實際 moderation/display payload、相關呈現問題，或上游明確第三方責任／契約變更。回檢不等於自動授權實作，也不因普通對話測試通過而結案。

## IMP-4 — Copilot 在 Alpine arm64 的 standalone CLI 無法啟動對話

- 狀態：使用者同意暫緩；保留既有問題，不作本輪 SDK 升版與主要功能交付的阻擋。
- 問題與證據：CLI1.0.103 與1.0.114 的 linuxmusl-arm64 standalone 都在 native bootstrap 失敗，`--version` 成功不足以證明可用。Debugger 捕捉到 cli-native.node 初始化查找 Node-API symbol 回 null；ELF GNU hash 無法查到所需 API。同一份解出的 CLI 由系統 Node 啟動，提供 Bash 後，隔離 ACP 模型 fixture 的停止／恢復通過。現況邊界見 [agent-providers#9](context/agent-providers.md)。
- 影響：已重現於 Alpine arm64 的 Copilot 對話，非本次升版新增的已知回歸；不外推至所有 musl 架構，也不代表 Claude 的 Alpine 路徑或整個 Shelf 不支援 Alpine。
- 建議落點：優先驗證上游修復的 standalone artifact。未採用解包後改系統 Node 啟動的 workaround，也不配送手動改寫 ELF 的 binary；暫存 GNU hash 重建實驗未得到可用修復。
- 再檢視條件：上游發布相關修復、有實際 Alpine 使用需求，或準備調整 musl 支援範圍時。重新驗證須包含 ACP initialize、新對話、工具執行與停止後恢復，不只執行版本指令。

## IMP-5 — Copilot 載入原對話後的 Shelf 工具搜尋偶發空結果

同一個 session 在 Stop 前後以相同範圍 `shelf` 和關鍵字 `skill` 搜尋，曾從 7 個工具變成空清單。後續測試在恢復後成功直接呼叫已找到的工具，該回合沒有新的搜尋結果可供比對。維持待觀察。

再次出現時，依 [MCP 診斷說明](verification.md) 對照同一回合的 `tool_search_output` 與 Shelf 最近的 `tools/list` 回應，確認 `update_app_skill` 在哪一層消失。

## IMP-6 — 無人值守派工是否需要由 Shelf 保存交付順位

Parent 依目標分支一次安排一個 worker 進入交付驗證。五次連續交付（`401ce468` 至 `d414b4b5` 之間）包含四次產品驗證與一次文件核對，持有順位期間因目標分支前移而重跑完整驗證共零次。另一次交付遇到 main 新增文件，核對產品檔案一致後沿用原驗證（`a77cf20f` → `c01b2dc7`）。

2026-12-03，三個 worker 依序合入 main（`505e9fc4`、`9bc3134d`、`d9221c46`），因目標分支前移而重跑完整驗證共零次。第一個 worker 在同一 HEAD 沿用已通過的 22 項 E2E，恢復 GUI 測試能力後補完其餘 6 項。

若日後實作持久化順位，分開記錄 parent 是否核准該輪成果交付，以及哪個 worker 取得同一 repo、同一目標分支的驗證順位。多個 worker 可獲核准，同時只授予一個驗證順位。

回檢時比對每輪的測試 HEAD、目標分支基線與重跑原因。曾有交付因追加 UI 需求而重驗，也曾在同一版本因測試逾時而重跑。只有目標前移或交付順位遺失導致的重驗，才列入評估交付鎖的成本。若 parent 重連、context 壓縮或並行交付出現這類案例，記下涉及的 worker 與重驗次數，再評估持久化順位。

## IMP-7 — 鍵盤事件的 capture 認領

若新增鍵盤介面造成事件歸屬衝突，或重現背景問詢誤核准，再評估並獨立排期。背景誤核准目前仍待重現。現有 handler 採 capture 觀察與 bubble 處理的路徑見 [keybindings-shell#9](context/keybindings-shell.md)，現有斷言與覆蓋範圍見 [Agent 鍵盤操作驗證](verification.md#agent-鍵盤操作)。

若啟動遷移，先從 App → Agent pane → composer、選單及權限問詢驗證。各層在自身 DOM 範圍內依按鍵、焦點、IME 與介面狀態，在 capture 階段決定是否認領。放行時維持事件原樣。認領者只執行一次並停止向下傳遞，需要取代瀏覽器預設行為時才呼叫 `preventDefault()`。同一事件進入 bubble 後不再認領另一個 Shelf 動作。先確認外層能否根據焦點與現有介面狀態讓內層選單、預覽和對話框優先處理其按鍵，再決定是否共用額外狀態。

驗收時保留背景問詢出現前的焦點、主動開啟對話框時的焦點接手與關閉後還原，以及 textarea 有焦點時的 slash 選單操作。以相鄰 Agent pane 與隱藏問詢驗證 Enter 只作用於焦點所在的 composer 或面板。用真實中文輸入法確認 Enter 完成選字並保留草稿，且沒有送出或核准。核對 Esc 關閉介面後重新起算，雙 Esc 只停止有焦點的 Agent 並保留草稿。再評估其他介面前，驗證 Terminal 和 Web guest 的一般輸入與 App 保留快捷鍵各只處理一次。

## IMP-8 — 事件註冊與 session 識別的回檢條件

- 若實際出現新增 `agent:*` 事件卻漏註冊 handler 的案例，先確認哪個元件負責消費該事件，再評估能否用型別檢查該元件的訂閱是否完整。
- 下次修改 main 與 agent-server 的[通訊協定](contracts/agent-wire-protocol.md)並涉及 session 資料時，先逐條核對 `sid` 的傳輸路由與 `sessionId` 的對話還原用途，再決定哪些固定欄位可以只在開啟 session 時傳送。
