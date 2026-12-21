---
type: reference
title: Shelf — 驗證能力與執行入口
---

# 驗證能力與執行入口

本檔描述可使用的能力、前提與證據限制，不代表任何測試目前通過。依本次變更選擇檢查並對照實際設定；執行結果保存在該次工作記錄或 artifacts。

## 共用表單控制項

`e2e/ui-controls.spec.ts` 操作原生 Theme 選單的滑鼠、方向鍵、Enter、Esc、Cancel 與 Save，驗證八款色票及選項可讀性，擷取 Dracula 和 Latte 的收合及展開畫面。`e2e/visual-polish.spec.ts` 和 `e2e/notes.spec.ts` 在 Electron 量測八款主題的 Agent 權限、工具標題與 Markdown 連結一般及 hover 對比，並保存窄版狀態列、表頭和行內程式碼連結畫面。

Git、Notes、Backup 與 Autopilot 的 Electron spec 以 `buildThemeVars` 依序套用內建八個色票，在實際元件量測文字、選取指示條、焦點環及狀態色點。量測會疊合各層 CSS 底色並使用真實 hover 與鍵盤焦點。停用控制項核對 disabled、透明度及游標。Autopilot 核對工作區原有的 Tab 處理，再於測試中讓 Chromium 原生 Tab／Shift+Tab 核對工作 Note 的順序，另驗證滑鼠保焦與開啟。Playwright 保存 Dracula 展開列及 Worker／Note hover，以及 Latte 的選取與焦點同時可見的 Backup diff 畫面。

`e2e/worktree-manual-create.spec.ts` 停止最後一個 Autopilot worker 後，從 Close Autopilot 保留的焦點驗證權限與 Pause 的滑鼠提示。案例比對實際可見的 Tooltip 清單，涵蓋同列切換、等待停用、回到鍵盤提示與原 Agent 輸入，並保存 Electron 截圖。

`e2e/features.spec.ts` 從分頁標題進行原生滑鼠拖曳，核對順序、活躍分頁、終端機內容、焦點與行內改名。 `e2e/link-open-intent.spec.ts` 和 `e2e/worktree-manual-create.spec.ts` 核對分頁上限、等待開啟文件及等待 Autopilot 操作的停用按鈕，包含游標、hover、按壓與可用提示。

`npm run test:e2e -- e2e/ui-controls.spec.ts e2e/mcp.spec.ts e2e/project-edit-consistency.spec.ts e2e/search-everywhere.spec.ts` 透過 Electron 比對 Settings、Backup 和 MCP 的 Standard 計算樣式，暫改共用圓角 token，核對 Compact 內距及 Invalid 聚焦、失焦和修正。Playwright 保存 Tokyo Night 與 Latte 的產品截圖，含 280px MCP、停用的 Backup 按鈕及有錯誤的環境變數列。從 Agent 與 Terminal 以滑鼠開啟 Search Everywhere，再按 Esc 核對可直接輸入，並驗證 Agent 選取範圍及原鍵盤回焦。

## 規則與前提

- 測試交付規則見 [AGENTS.md](../AGENTS.md#rules)。純文件修改以來源、格式與連結檢查為主，不因此啟動產品。
- 需要 Node.js 22+。本機可用 `nvm use` 選用 [.nvmrc](../.nvmrc) 鎖定的 Node.js 24.24.0，與發版 workflow 一致。依 [package.json](../package.json) 安裝專案依賴。`postinstall` 包含 Electron native module rebuild，需相應建置環境。沒有安裝依賴不等於產品測試失敗。
- 優先使用 `package.json` 定義的 npm scripts，避免直接組 `tsc --noEmit`、`vitest run` 等底層指令，以減少額外審閱。UI 行為走既有 E2E fixture，避免直接用 `npm run dev` 或 `npx electron` 啟動產品。
- E2E 包含 build、耗時較長。用當前工具提供的背景執行方式啟動 `npm run test:e2e -- <spec>`（例如 Bash 工具的 `run_in_background`），保留輸出並追蹤完成。無背景工具時如實指出限制。
- Electron E2E 透過 [共用 launcher](../e2e/launch-electron.ts) 啟動。macOS 預設以 Electron `-r` 在 app 入口載入前套用 `accessory` activation policy，並讓隔離的 Chromium profile 使用測試 keychain。只隱藏 BrowserWindow 仍可能在啟動時切換 macOS 前景或 Space。共用 fixture、個別 spec 的直接啟動及 connector fixture 都使用此入口。
- `npm run lint` 透過 Oxlint 限制 `e2e/` 下的 Playwright `_electron` 匯入（含別名）。只有 `e2e/launch-electron.ts` 可以直接匯入，其他檔案請使用 `launchElectron` 或共用 Electron fixture。一般 `test`、`expect` 匯入可照常使用，Playwright 的 `.only` 仍會觸發 lint 錯誤。
- Oxlint 的 GitHub Actions annotations 省略規則的自訂 `help` 文字。[E2E lint 測試](../scripts/lint-e2e-electron.test.mjs) 的 fixture 明確指定 `--format default`，讓測試在各環境都能核對退出碼與自訂提示。`npm run lint` 由 Oxlint 自動選擇格式，GitHub Actions 可照常取得 annotations。
- 若 macOS worker 的 Electron 在測試斷言前以 `SIGABRT` 停在 `_RegisterApplication`，請依 PID 對照系統 sandbox log。若 WindowServer 或 LaunchServices 的 Mach lookup 遭拒，停止在該環境重試 GUI 案例。由可啟動 GUI 的 parent 或測試環境，在同一 worktree 與同一份變更上先跑一個受影響案例，確認啟動成功後再完成受影響的 specs；交付時記錄實際測試版本與結果。
- `npm run test:unit` 執行 `e2e/launch-electron.test.ts`，驗證 macOS 預設與原生模式及 Linux／Windows 的 launch 參數，無需啟動 Electron。`e2e/app-startup.spec.ts` 在 macOS 啟動 Electron，核對共用 fixture 的 preload 成功在 ready 前執行。前景與 Space 是否切換需在 macOS 桌面觀察。
- Renderer 行為的 E2E 驗證以受影響 spec 的實際執行結果為準。若環境前提不足而無法執行，完成其餘可獨立執行的檢查，回報已完成的檢查、未驗證的行為，以及執行 E2E 還缺的具體前提。
- 以下能力由 scripts／設定／代表性 fixture 盤點；操作 recipe 尚未經完整 runtime 演練，使用時確認目標環境的實際可用性。

## 驗證時機與範圍

- **開發中**：每次修正先跑能驗證該行為的最小範圍，例如單一測試案例或 spec。Bug fix 先確認重現測試因預期原因失敗，修正後重跑確認通過。
- **收尾前**：在最終版本執行 `npm run check`（lint 與型別檢查）、完整 `npm run test:unit`，以及涵蓋變更行為和受影響既有流程的 E2E。改到共用元件、資料格式或跨模組介面時，沿實際使用路徑擴大 E2E 範圍。
- **驗證失敗**：先停下依賴該結果的步驟，用最小測試定位並逐一修正。修完重跑受修正影響的收尾檢查，已通過且證據仍適用的檢查可沿用。
- **人工驗證**：必須由使用者重建或操作真實環境時，先完成可自行執行的檢查。將同一批需要重建的改動（例如 agent-server bundle 的相關改動）集中交付，列出操作步驟、預期結果及仍待人工驗證的行為。

Renderer 根樣式由 `e2e/features.spec.ts` 的 General font pickers 檢查 Shell 的介面和 Terminal 字體設定更新。`e2e/worktree-manual-create.spec.ts` 的 Autopilot Stop 案例核對相同文件的主題、控制項繼承、同一原生圖層數量及回焦。

`e2e/sidebar-g.spec.ts` 在 Tokyo Night 的 299px 與 180px 側欄使用本機 Git worktree 和 fake Agent，核對 Pin／Lock 四種組合、11px 鎖頭 SVG 在樹線交點置中並遮住樹線、選取底色內縮，以及 Pin 和狀態點各自對齊。保存兩種欄寬的預設組合、同列 Pin／Lock／混合 Agent，以及正式的右鍵選單截圖。另保存 245px 側欄中相鄰兩筆未選取且未置頂的長期工作樹截圖。`e2e/worktree-grouping.spec.ts` 透過右鍵與 Project Edit 核對置頂、解鎖、重啟持久化、解釘復位、拖曳與快捷切換。

`e2e/shelf-modal.spec.ts` 核對同文件的 Terminal、Agent composer 與對話框鍵盤操作。Remove Project 保持背景 Terminal 可見，在確認前新增子專案時要求重新確認。全域請求使用隔離 fixture 觀察 web.fetch、browser_open 和 External URL intent 的取消、composer 草稿與游標。負載案例沿用持續輸出的 local Terminal 和背景 fake Agent 串流，記錄 Settings 點擊到 dialog 進入 top layer、淡入後首個可見 frame 與下一個 frame 的時間。Mocha 和 Latte 下的 Settings、Remove Project 截圖保存在 Playwright test output。

`npm run test:e2e -- e2e/browser-download.spec.ts e2e/web-tab.spec.ts e2e/shelf-modal.spec.ts e2e/web-quicklinks.spec.ts e2e/attention-queue.spec.ts` 經 Electron 與 fake Agent 驗證共用授權介面、Web Session、持久授權及撤銷。下載 spec 使用隔離登入 cookie、loopback HTTP 服務與實際 Git worktree，核對二進位內容、同名與含路徑的檔名、拒絕、重啟、重定向、超限、中斷、附件清理及 Chromium Web guest 的原生下載禁令。Playwright 保存 fetch 授權、download 授權及 Settings 撤銷的 Electron 截圖。單元測試以替身注入連線更換、通道取消與 Connector 失敗，並在本機檔案系統執行 POSIX 遠端寫入腳本。

`npm run test:agent-deploy -- e2e/connector/agent-deploy.spec.ts -g "browser download writes"` 在實際 Docker 容器啟動 Agent，確認 Electron 授權視窗顯示目的容器與工作目錄，並從容器內讀回回傳路徑的位元組。Playwright 保存 Docker 目的地的授權截圖。

`e2e/web-tab.spec.ts` 從實際 Web guest 聚焦內容欄位，記錄背景鍵鼠事件，核對 Settings 開啟期間零事件，以及 Escape 後的 guest 焦點、草稿和游標。

`e2e/web-quicklinks.spec.ts` 在 Electron 核對 Settings → Web 的 Site names 跨專案顯示、編輯取消、清空、`+` 選單名稱與 origin 提示，以及開啟分頁後的實際網址與分頁標題。Playwright output 保存 Settings 與選單截圖。

同一 spec 從 Web 網址列提交專案相對路徑及指向專案外檔案的 `file://` URL，核對 Markdown 在獨立 partition 呈現、空白頁籤被取代、已載入的網頁保留，以及找不到檔案或格式不支援時在原頁籤顯示錯誤。

`e2e/folder-picker-connection.spec.ts` 使用 IPC fixture 提供三個或四個連線選項，在一般與 300px 寬的 viewport 核對 New Project 選擇器的外框、相鄰分隔線、分段位置、主題選取色與鍵盤焦點。截圖保存在 Playwright test output。

Autopilot worker 授權由 `e2e/agent-delegation.spec.ts` 核對選擇、取消與目標綁定，由 worker authorization unit 核對主 frame、FIFO 及過期回覆。Worktree E2E 核對確認、快捷鍵、Git 與筆記操作。

`e2e/agent-delegation.spec.ts` 在隔離 Electron profile 和 HOME 驗證 Parent 建立含附件的根 Notes、child 經 app-tool 讀寫、重啟後讀回及預覽。結構化派工案例確認同一 Worker 同時保有多份工作 Note，參考 Note 不成為指派，重啟後可收回離線 Worker 的工作並驗收另一份。Autopilot task store unit test 涵蓋跨重啟保存、指派互斥、接手與確定未送達的回復。

`e2e/agent-delegation.spec.ts` 的 Worker ↔ Note 導覽案例使用隔離的本機專案與 fake provider。案例從 Delegation active、Worker 右鍵和 Autopilot 開啟指派，核對鍵盤焦點、跨專案保留工作區、失敗的草稿保存、重複點擊捲動、減少動態效果，以及導覽前後的指派和介入狀態。受控區測試涵蓋無 Note、單份與多份的常態兩行、展開 Autopilot 讀取進度，以及以舊手動委派快照核對行內進度。多份選單核對觸發鈕相交、垂直間隔、640 CSS px 視窗靠邊限制與 Escape 回焦。Tokyo Night 截圖包含 280、340 和 400 CSS px 的右側欄。

同一 E2E 結構化派工案例經正式 app-tool 橋接驗證 Assigned 查詢、Parent 追加、拒絕舊輪次與過期 revision、Worker 重讀後回報、退回再派後的最新 round 及離線驗收。Root Notes service unit test 在同一佇列覆蓋追加排先於提交、提交排隊後換手、根專案移除的最後重驗，以及驗收意圖、Markdown、解除指派三個落盤階段的失敗復原。

`e2e/agent-delegation.spec.ts` 核對 parent 的回報提醒與直接回報卡、LLM 喚醒及 worker 任務氣泡。`e2e/worktree-manual-create.spec.ts` 的手動接續案例核對 parent 的 task resume 卡。`e2e/agent-consultation.spec.ts` 核對結論卡的 provider 標籤、摘要、收合與持久化。三個 spec 均保存對應的 Electron 截圖。

`npm run test:e2e -- e2e/agent-consultation.spec.ts e2e/agent-delegation.spec.ts --workers=1` 涵蓋 Consult 等待提示、正在執行及排隊的使用者輸入、接收後單次貼卡，以及 Consult 和 Autopilot 提醒的先後。Consultation manager、IPC 和 delegation 單元測試另核對準備期間的重驗、dismiss 截止點、晚到 receipt、重啟順序和 10 秒連續 idle 計時。

`e2e/worktree-manual-create.spec.ts` 核對 Autopilot 依 parent 所屬 Project 的連線狀態顯示群組及計算 worker 數。零 worker 案例保留已連線 Project 的兩個 parent，包含 Parent unavailable，並隱藏斷線的 market-backend-go / Copilot。跨專案案例核對有 worker 的 parent 斷線後隱藏、另一組維持可見，及重連後還原原有 worker 與授權。兩個案例均擷取實際 Electron 畫面。

Autopilot MCP 接管由 `e2e/agent-delegation.spec.ts` 驗證重開後原 parent 可恢復協調、側欄更新及後續派送。 `e2e/worktree-manual-create.spec.ts` 的 capabilities timeout 案例透過 fake provider 驗證同一執行期間的接管與首次顯式派送。 `src/main/agent/autopilot.test.ts` 核對重連錯誤、並行重試、派送歷史、執行中的派工與介入和解除委派。

Consultation runtime unit tests cover the owner and consultant bindings, an empty provider allowlist, model and effort precedence, follow-up after stop, turn settlement, wakeup suppression, dismissal and teardown. IPC unit tests verify owner-tab authorization. The dispatcher fixture checks that closing a consultant channel releases an in-flight event reader.

The consultation runtime tests exercise the five-minute timer after turn drain and saved-record recovery with a new tab ID. The Electron consultation spec closes and reopens a View with undismissed consultations, restarts Shelf, and checks sleeping history, MCP resume and failed resume with the fake provider. It saves the neutral sleeping row and transcript in `consultation-hibernated.png` and checks record and target context cleanup.

`src/main/notes-import.test.ts` 以隔離來源與 Notes 儲存目錄核對文字保全、來源身分、限制、路徑與重試。 `e2e/notes-import.spec.ts` 在 Electron 掛載匯入對話框，注入同一匯入 session 與隔離的建立函式，並保存本機部分失敗及遠端勾選的截圖。遠端檔案操作透過 POSIX shell fixture 執行，需有 Python 3.7+，可驗證單層、引號及 symlink 行為。 `src/main/ipc/notes-import.test.ts` 以 Electron fixture 核對遠端專案使用本機選檔及 IPC 綁定。Docker 傳輸可用 `SHELF_NOTES_IMPORT_DOCKER_IMAGE=python:3.12-slim-bookworm npm run test:unit -- src/main/notes-import.docker.test.ts` 在隔離容器驗證，需可執行 Docker 且有指定映像。加上 `SHELF_NOTES_IMPORT_NO_PYTHON_IMAGE=debian:bookworm-slim` 可驗證目標缺少 Python 時的提示。

## Config Backup 比對

Import 過期預覽案例在來源固定後推進遠端分支、修改本機檔案，再開啟 Modified。測試核對 Review current comparison 可直接恢復，重試失敗後更改勾選仍可重試，成功預覽反映本機新內容與原固定來源，並另外保留送出後的過期寫入防護驗證。截圖涵蓋過期提示、重試失敗及恢復後的差異。

`npm run test:e2e -- e2e/config-backup.spec.ts e2e/right-panel-resize.spec.ts` 使用隔離 Electron userData 與暫存 bare Git remote。案例核對開啟自動比對、手動更新、勾選及群組收合保留、失敗重試、兩個方向的唯讀 Diff、MCP 遮蔽、控制標記、過期資料擋寫及 whole-item 覆寫。Playwright test output 保存 Tokyo Night 400／340／280px、短窗、展開說明、匯入與備份差異、以及遠端失敗畫面。Main unit tests 另核對內容指紋、二進位與大型檔案預覽，以及本機 Git remote 的覆寫結果。

## UI 修正的截圖驗收

[MCP E2E](../e2e/mcp.spec.ts) 使用隔離的 app 設定，核對新增、返回、取消、改名、清單捲動及移除後的回焦。東京夜主題案例核對 280／340／400px 清單的兩種傳輸及截斷，保存實際 Electron 清單、說明、操作選單與空清單畫面。新增與編輯內頁的 Details 案例核對共用說明、窄欄矮窗的鍵盤捲動、Escape 回焦、草稿保留及浮層省略欄位值，並保存兩個表單的說明畫面。[共用標題列 E2E](../e2e/git-readonly-panel.spec.ts) 核對 MCP 的中性操作、順序、提示與鍵盤回焦。

[Notes E2E](../e2e/notes.spec.ts) 使用虛構 Notes 和指派投影核對日期分組、單行截斷、狀態圖示、完整資訊、鍵盤篩選及返回焦點。Playwright output 保存 Tokyo Night 的 280／340／400px 清單及窄欄篩選選單。靜默更新與已套用篩選使用實際 Notes IPC，[App Tool E2E](../e2e/app-tool.spec.ts) 涵蓋依來源篩選後批次移除 Done Notes。

1. **對齊目標。** 當版面或互動有多種合理做法，且看畫面有助選擇時，parent 製作可直接開啟的 HTML 樣稿，以接近產品的主題、尺寸與代表性資料呈現選項。比較時只改動正在討論的項目。已有明確參考元件、截圖或可重現的顯示錯誤時，可直接指定該畫面與預期結果。
2. **記錄定案並派工。** Parent 在派工內容記錄樣稿或參考畫面的位置、使用者選定的方案、可重現的畫面狀態，以及驗收時要看的差異。例如「400px 欄寬、開啟分隔線；線條只出現在相鄰提交之間，與標題對齊，列高維持原值」。保留定案樣稿供 worker 與 parent 查閱至驗收完成。
3. **交付產品截圖。** Worker 從受測 commit 的實際產品擷取畫面，對齊基準的主題、欄寬、代表資料及操作狀態。交付報告附 commit、各圖狀態與 parent 可開啟的路徑。截圖數量以能判斷約定的差異為準；hover、鍵盤焦點還原、返回後的捲動位置等互動另附產品 E2E 結果。
4. **合併前比對。** Parent 實際開啟 HTML 至定案狀態，或開啟指定的參考畫面，與交付截圖並排逐項核對。缺少指定狀態時請 worker 補圖；畫面偏離定案時交回同一 worker 修正，再審受影響的畫面。視覺與互動驗收均符合本次預期後才合併。仍有設計取捨時，再請使用者決定。

[Project Edit 版面 E2E](../e2e/project-edit-layout.spec.ts) 核對共用區段標題、分隔線、水平標籤欄寬、提示透明度、次要按鈕邊框，以及環境變數和 Quick Commands 控制項的焦點邊框。案例核對垂直欄位的 12px 間距、標題到提示的 4px 間距，以及 provider 橫列與角色開關之間的分隔線。260px viewport 案例驗證 provider 換列且保留容器邊界，以及角色開關標籤使用可用寬度。Playwright test output 保存勾選 Autopilot 的上半部、填有範例欄位的下半部與 260px 版面。

[Notes](../e2e/notes.spec.ts)、[Skills](../e2e/skills.spec.ts)、[Git](../e2e/git-readonly-panel.spec.ts) 和 [MCP](../e2e/mcp.spec.ts) 的內頁案例以 Electron 保存 Tokyo Night 400／340／280px 截圖。Notes 驗證匯入 Markdown 的讀取、編輯原文、矮視窗的收合標題與返回焦點。Skills 驗證多檔選單、編輯與存檔。Git 驗證唯讀提交與 diff 恢復焦點。MCP 驗證短視窗的固定動作、資訊摘要與取消後回焦。指派中的 Notes 畫面由 [Autopilot E2E](../e2e/agent-delegation.spec.ts) 保存。

Notes 的編輯尺寸案例以一般高度 400px 和矮視窗 280px 量測單行標題、正文剩餘高度和左右對齊，並保存實際截圖。指派案例使用有正文的 Note，核對執行中閱讀畫面、鍵盤可取得的驗收與 Trash 原因、收合及編輯時的 Details，以及未知狀態持續禁止驗收。Link Open Intent 從 Notes 的 Markdown H1 開啟本機連結，核對連結維持可操作且沿用來源專案。

Notes 的 Copy Note ID 案例從 Electron 剪貼簿核對保留前導零的完整 ID，並覆蓋拒絕寫入與鍵盤重試。擷取 Dracula 400px 的 Details、複製提示、成功勾號和編輯態，以及 280px 的編輯 Details。Features E2E 在凍結 autosave 計時的情況下核對空白 Note、原分頁及未寫入的編輯草稿。

## 唯讀諮詢

`npm run test:e2e -- e2e/agent-consultation.spec.ts` 使用 Electron 與 fake provider，從 Project Edit 開啟授權，核對 transcript 歷史、即時事件、關閉、完成後保留、啟動失敗及行內結束確認。窄窗格案例核對 Read-only consultant 標籤可見，以及關閉按鈕置於標頭右側並與顧問標題上緣對齊。Playwright test output 保存窄版與一般寬度的並排 transcript，以及展開的 Consult 卡片。案例確認 SQLite 留存 owner 結論而未寫入顧問回覆。Renderer 單元測試涵蓋 owner tab 隔離、重播與串流重疊、teardown 與確認期限。

[Agent history migration E2E](../e2e/agent-history-migration.spec.ts) checks fresh profiles, multi-batch import, interrupted-import retries, legacy cleanup exclusions and IndexedDB deletion in Electron. [App exit](../e2e/app-exit.spec.ts) and [multiple Agent Views](../e2e/multi-agent-views.spec.ts) cover SQLite flush, restart, and cleanup. SQLite unit tests cover ordering, scoped upsert, WAL reopen, rollback and interrupted cleanup recovery.

[Terminal Shell E2E](../e2e/terminal-shell.spec.ts) checks shell startup, command output and startup errors. It uses the shared bounded Electron cleanup after those assertions. When diagnosing a close timeout, check the child process exit separately from the Playwright close promise. The App Exit spec explicitly requests Quit or native window close and verifies the exit and persisted history.

[Terminal Right Edge E2E](../e2e/terminal-right-edge.spec.ts) uses a local zsh PTY to place the final digit of a timestamp in the final terminal column. It checks PTY and xterm dimensions, the screen edge, command marker, overview ruler and scroll thumb in wide, resized and split panes. Playwright output includes geometry and product screenshots.

[Narrow tab bar E2E](../e2e/tab-bar-layout.spec.ts) waits for background terminal startup output to add the unread badges before measuring the available wheel scroll distance. The badges widen the tab strip content even after the viewport has resized. The test verifies the end of the scroll, visibility of the last tab and terminal focus. [Attention Queue E2E](../e2e/attention-queue.spec.ts) verifies the reopened queue's focus and initial selection before sending the navigation key.

Consultant Notes coverage exercises Claude's SDK permission callback and PreToolUse, Copilot and Antigravity ACP permission requests, and Codex thread configuration and escalation rejection. Main tests verify consultation identity, transport liveness, same-root reads, rejected cross-root access, and rejected Notes writes. These checks use provider fixtures.

Notes search contract tests exercise HTTP MCP and Claude SDK registration, validation and forwarding with regular and Consultant tool sets. Main unit tests cover literal matching, bounded snippets and Consultant scope. The fake provider in `e2e/app-tool.spec.ts` sends search over the app-tool transport to Main and checks combined filters before the limit, legacy list output and Trash exclusion. `e2e/agent-delegation.spec.ts` checks assignment metadata during a search of a live delegated Note.

## Performance Metrics

`npm run test:e2e -- e2e/performance-metrics.spec.ts` checks the fake-provider turn through the composer and reads the persisted timings, permission wait, provider pin, hibernate, and wake. Seeded SQLite data exercises both entry points on macOS, singleton reuse, tab and filter behavior, column-specific tones, the memory hover readout, and the transactional reset. Playwright saves the expanded Response Latency table, Lifecycle & Stability, and Memory Trend views.

The metrics store unit tests check schema indexes, WAL mode, startup pruning, grouping, percentile interpolation, permission overlap, and reset during an in-flight turn. The fixture uses deterministic data for comparisons. Live provider sampling and provider-specific usage reporting depend on each runtime.

## Agent 鍵盤操作

Worktree reconciliation 的 Agent file mentions 案例以實際 child checkout 驗證相對路徑、同名檔案、目錄篩選、方向鍵、Tab、Enter、Esc、晚到的搜尋回應與合成 IME。Fake provider 從收到的 prompt 取得路徑並以 session cwd 開檔。SSH agent deploy spec 的 dispatcher／direct 路徑以同一 fake provider 從容器內的 session cwd 開檔。真人 provider 和真實 IME 候選視窗需獨立驗證。

Worktree reconciliation 的 Agent shell commands 案例核對 child cwd、stdout／stderr、成功與失敗結束碼、無獨立模型回合、下一則 prompt 帶入結果，以及 shell 與一般輸入的 `@` 行為。SSH agent deploy spec 的 dispatcher／direct 案例使用真實 SSH 連線，核對遠端 shell 結束碼與 fake provider 收到的 prompt。Windows shell 和真人 provider 需獨立驗證。

[Attention Queue E2E](../e2e/attention-queue.spec.ts) 使用 fake provider 與正式 renderer IPC 餵入阻塞狀態。案例核對背景保焦、同 ID 換代後清空選取、跨專案與 split 導覽時長按 Enter 的 IPC 呼叫次數、Autopilot 展開與 detach、合成系統喚醒、手動重連及 Escape 焦點與游標復原。Playwright test output 保留底欄計數、選取浮層與空清單三張 Electron 截圖。

跨窗案例核對獨立視窗工具列、雙向計數與聚焦，以及 detach 與 return 的 READY 前各有一筆 fake-provider 權限請求出現時，移交完成後只收錄一筆並可從正確視窗處理。Playwright test output 同時保存獨立視窗入口與跨窗浮層。設定 `SHELF_E2E_NATIVE_FOCUS=1` 時，雙向導覽案例另外核對原生視窗前景焦點。

App 授權案例從同專案另一個 Agent 分頁與 xterm 驗證背景入列、草稿游標、逾時退列、長按 Enter 及 detached Web tab 路由。E2E 以 fixture 指定 Electron 的聚焦視窗並加速五分鐘 timer，仍走正式 main IPC 與 fake-provider 橋接。Playwright 保存含剩餘時間的背景列及展開授權的畫面。

[Agent flows E2E](../e2e/agent-flows.spec.ts) 使用 fake provider，包含以下斷言。

- 歷史圖片案例經 composer 貼上並送出截圖，核對檔名、整圖比例、原始尺寸與雙軸捲動、Close 及背景關閉、焦點及歷史捲動位置。Reconnect 案例從 SQLite 恢復只有圖片 data URL 的舊訊息，核對預設標題及 Escape 關閉。Playwright 輸出目錄保存整圖和原尺寸的 Electron 截圖。
- Agent Reply 圖片案例從 fake provider 串流專案內 PNG／JPEG，量測一般及窄窗格的縮圖與訊息區捲動寬度，核對三種關閉方式、切換 View 和重開歷史。邊界案例核對越界、編碼、symlink、格式、失敗讀取、原始 HTML、工具卡與連結操作。Docker 和 SSH Agent deploy specs 另外從實際 worker 讀圖並檢查 symlink 的替代文字。

- 狀態列案例以 Tab 與 Shift+Tab 驗證巡覽略過狀態列，並驗證額度 hover、滑鼠開啟設定選單後的鍵盤操作，以及關閉後回到 composer。Clear History 案例以鍵盤取消和確認，並切換到 Terminal 驗證原 View 隱藏時不會搶回焦點。[Selection panel E2E](../e2e/selection-panel.spec.ts) 驗證切換 Agent View 時收起狀態列選單。
- 工作區焦點案例從 Projects header、body、Agent composer 連續按正反 Tab 和 Enter，核對專案選擇、composer 焦點及動態加入的原生按鈕。歷史案例以座標點背景、段落、巢狀文字、行內和區塊程式碼及摺疊卡標題，核對 Esc 外框與 Enter 送出原草稿。切到 Terminal 後用 PTY IPC 核對 Tab 仍到達該 Terminal。[MCP E2E](../e2e/mcp.spec.ts) 驗證多欄位表單循環及略過操作按鈕。
- 歷史外框案例分別從 composer、body 和 Projects header 開始，點擊歷史空白或巢狀文字，或拖曳選取文字。測試在滑鼠操作及兩次 Esc 後檢查容器的 computed outline，並確認拖曳後保留容器焦點與選取文字。最後一個案例的畫面保存在 Playwright test output。
- Agent Markdown 檔案預覽案例檢查滑鼠開啟後用 Close 或 Esc 關閉，焦點回到原連結且外框隱藏。接著按 Tab 驗證原連結恢復可見外框，再以 Enter 開啟及 Esc 關閉，核對焦點與 2px 外框。
- 歷史摺疊標題案例從 composer 外開始，以滑鼠展開及收合 MCP、Thinking、Command 和 Edit，記錄點擊與 Esc 前後的焦點、`:focus-visible`、computed outline 及 Esc 的事件目標。案例核對後續輸入與 Enter 能送出訊息，並將 MCP 展開與收合的畫面保存在 Playwright test output。鍵盤啟用標題的案例核對焦點與 2px 外框。
- [Notes E2E](../e2e/notes.spec.ts) 核對標題、完成狀態與內文的按鍵循環。[Web tab E2E](../e2e/web-tab.spec.ts) 驗證 Shell 網址欄留住 Tab，Web guest 的欄位則照瀏覽器規則巡覽。
- 狀態列設定案例以滑鼠開啟 Model、Mode、Permission 和 Effort 並按方向鍵，核對 composer 焦點、反白箭頭、目前項目的輔助技術標記，以及每顆選項按鈕和面板的 computed outline。另核對滑鼠按下選項時的焦點、長按 Enter 後只套用一次且保留草稿，以及同 pane 的 Escape。測試監看設定、送出與 Stop IPC，並檢查 Link Preview、合成 IME、相鄰 Terminal 與真正權限問詢的隔離。關閉後再按一次 Escape 才開始停止手勢。Mode 截圖保存在 test output。
- Copilot 與 Codex 的 idle double-Esc 案例核對第一次 Esc 靜默、第二次停止晚到的 provider 工作，以及 timeline 不新增中止訊息。[Codex provider flow](../e2e/codex-provider-flow.spec.ts) 以 fake provider 核對 idle 和 busy 的自動恢復、滑鼠及 Enter 嘗試送出時的草稿保留和提示，以及恢復失敗後在同一 View 手動 Reconnect。
- `Agent decision focus isolates …` 分別涵蓋權限與結構化問詢。可見 split Terminal 和 Agent 隱藏時的前景 Terminal 各自收到 Enter，問詢仍待處理。同一 Agent 的 composer 可用 Enter 排隊草稿，焦點移入問詢後才可提交答案。面板上的合成 IME 按鍵不改選項或提交。
- 停止手勢案例涵蓋 split Terminal、隱藏 Agent、按住 Esc 的重複事件，以及在訊息區雙按 Esc 後保留草稿。另有案例核對 slash 選單、右鍵選單、對話框和連結預覽使用的 Esc 不會啟動或完成停止手勢。
- Esc 浮動提示案例在一般與窄視窗核對單行及多行草稿。測試比對提示出現、逾時及取消前後的輸入列、訊息區和狀態列位置，並透過瀏覽器命中測試確認提示下方的訊息區仍可接收滑鼠事件。
- Slash 案例核對 `/review` 與 `/review-pr` 共存、完整匹配預選、方向鍵覆寫、Tab 後輸入參數、合成 IME 與 Shift+Enter。Slash 與 Worktree reconciliation 的 mention 案例透過送出 IPC 核對完整匹配確認與連按事件的送出次數，並驗證放開後重新按 Enter 才送出一次。Mention 案例也核對游標處的完整匹配在草稿文字相同時保持關閉。
- 兩種補全浮層案例使用一般及窄矮視窗。歷史捲離底端後，測試開啟、方向鍵選到清單下方、篩選、Esc 與點選，核對等高草稿條件下的歷史捲動位置，以及輸入區、歷史區與狀態列幾何。測試也核對清單高度及歷史區邊界，並將 Electron 截圖存於 Playwright test output。

上述 IME 斷言使用合成事件。真實中文候選視窗中的 composer Enter，以及相鄰兩個 Agent pane 的權限隔離，仍是重新評估 capture 遷移時需實測的情境。見 [IMP-7](improvements.md#imp-7--鍵盤事件的-capture-認領)。

[Codex provider flow](../e2e/codex-provider-flow.spec.ts) 另在 Send 已啟用時注入自動恢復的狀態 IPC，並在同一個通知回合觸發 Send 點擊與 Enter。案例核對兩者都保留草稿、顯示未送出提示，且送出 IPC 次數為零。恢復 ready 後再手動送出，核對只發送一次。

## 能力與入口

`e2e/link-open-intent.spec.ts` 從 Agent 對話點擊暫存目錄中的 PNG，核對直接開啟隔離 Web 分頁、整圖與原始尺寸切換、兩張圖分頁共存、關閉後回到對話，以及 binary 和遺失檔案提示。可用 `SHELF_E2E_SCREENSHOT` 指定實際 PNG 截圖作為輸入。Playwright test output 保留 Electron guest 畫面。

`e2e/codex-provider-flow.spec.ts` 透過 fake provider 觀察雙 Esc 後原 View 的恢復中狀態、草稿及對話。案例涵蓋清除停止前的 queue、直接送下一則、失敗後按 Reconnect 並先改 model 再送。Codex adapter unit 以 app-server 替身核對強制關閉、原 thread 恢復、已中斷 turn 不重送，以及設定回執遺失後先讀回再放行 queue。

同一 Electron 案例分別暫停 stop 確認與 session 恢復。雙 Esc 和 Stop 按鈕都在確認前維持原 history，確認後在恢復中各顯示一筆 `Stopped by user`。案例核對恢復期間與 Reconnect 後的草稿，以及並行 stop 請求、恢復失敗、Reconnect 和重開 View 後的停止訊息數量。Codex、Copilot、Claude unit 另外延遲 CLI 的退出事件來核對停止確認。Antigravity ACP E2E 驗證取消失敗時維持原停止訊息數量。

同一 spec 核對 idle teardown 後由狀態列設定喚醒原 View，另讓原對話不可用並驗證失敗提示和 composer 草稿還原。雙 Esc 案例在恢復期間直接呼叫正式 send/config IPC，核對各自回執與訊息只出現一次。Antigravity E2E 經正式 ACP adapter 和 CLI fixture，在 stop 等待取消確認期間選擇 Execute，核對 setter 等待原對話恢復，並在原 View 確認模式。Remote unit 以程序替身核對並行 config/send 共用一次初始化，並模擬 last-session grace 到期後建立新 dispatcher。Provider unit 透過 SDK、app-server 與 ACP fixture 核對 Claude、Codex、Copilot、Antigravity 的恢復路徑。此證據使用 fixture，真人帳號與歷史上的冷啟動失敗需獨立實測。

`e2e/agent-delegation.spec.ts` 透過 Electron 的專案 Disconnect 與 Connect 重開原 parent View，核對沿用同一 task 和 delegation，並在原 worker 驗證首次及後續指令各只出現一次。`src/main/agent/autopilot.test.ts` 核對同專案另一個 parent 無法接回、重複 ready、執行中 worker，以及斷線期間的 release 和 End。

`e2e/antigravity-provider.spec.ts` 的跨 provider 案例重開 Codex parent 與 Antigravity worker。案例核對原 delegation、持久化 worker role、登入後的 Auto mode，以及首任務與後續指派各派送一次。

`e2e/sidebar-connected-filter.spec.ts` 在 Electron 用 fake provider 開啟 parent 與 child 的 Agent View，再切到另一個專案。案例用正式 renderer IPC 驗證背景 Running、Mixed、Idle、未就緒、專案隔離、連線異常與 RTT。220px 側欄核對列高、色條尺寸和計數，經 186px 與 185px 驗證計數門檻，最後在 160px 核對長分支截斷、pin、樹線與鍵盤焦點提示。Terminal-only 與無 tabs 的列也在同一 spec 檢查。`e2e/project-creation.spec.ts` 核對首次連線開啟 Terminal 後的專案列。

`npm run test:e2e -- e2e/antigravity-provider.spec.ts` 的手動 View 案例透過 Electron 與 ACP SDK fixture 驗證 Antigravity `/clear` 選單、與前後訊息的排隊順序、歷史和偏好保留、建立失敗提示，以及後續 prompt 使用新的 session ID。Provider unit tests 另涵蓋偏好確認失敗與舊 restore ID 隔離。同一 spec 用 Antigravity ACP fixture 驗證自動建立 provider 省略、明確同 provider、Codex 跨 provider 三條路徑。案例核對登入前無首任務、fixture 確認 Auto mode 後在 child checkout 寫檔並執行檢查、原 parent 收到一次回報。真實 CLI 和 personal Google 帳號的寫檔、shell 及 Shelf MCP 回報需獨立驗收。

帳號額度由四個 provider 的 unit tests 核對百分比方向、0／100%、缺值和警示。Codex app-server fixture 驗證稀疏通知觸發完整讀取及舊快取的處理，dispatcher unit 驗證跨 View 保留提示內容。Electron E2E 透過 `e2e/agent-flows.spec.ts` 的 fake Copilot 驗證使用量提示的 hover 與可存取描述，`e2e/antigravity-provider.spec.ts` 驗證 Gemini 剩餘比例提示與跨 View 更新。這些案例使用 fixture 帳號資料。

同一 spec 透過 ACP fixture 呼叫本機 stdio MCP，核對兩個 Project 各自取得其變數值，並在各自的 session 呼叫內建 Shelf MCP。此案例將 Electron 的 HOME、TMPDIR 與 MCP 投影放在該次測試的 userData，關閉 Electron 後一併清理。Provider unit tests 核對 new／resume／load／`/clear` 的自訂 MCP payload，以及無效條目、保留名稱及 HTTP capability 過濾。

Antigravity View 案例透過正式 skills IPC 新增 skill，核對已開啟的原生 slash 選單更新。接著在 MCP 權限問詢待答時修改 skill 描述，核對刷新延後、原權限決定仍可完成、Shelf MCP 仍可呼叫，以及選單收到新描述。Executor queue unit test 涵蓋刷新合併、刷新中又收到變更與輸入順序。Provider unit test 涵蓋同 session MCP payload、登入前略過與 resume 失敗後繼續 prompt。這些測試使用 ACP fixture。真實 CLI 的 OAuth、MCP 行為與耗時需以獨立 profile 驗證。

同一 spec 以受控 `/usage` fixture 核對 Gemini 5h／1w 額度在首筆 prompt 前出現、並行 View 合併查詢、新 View 重播，以及查詢延遲或登入後查詢失敗時仍可操作輸入框。送出測試訊息後，ctx 只出現在來源 View。Dispatcher unit tests 核對空值與過期快照、登入世代與替換 exec 後的刷新。Provider unit tests 覆蓋額度格式、缺值、子程序逾時及快取原始時間。正式 CLI 與真人帳號需另行驗證。

`e2e/web-tab.spec.ts`、`e2e/notes.spec.ts`、`e2e/mcp.spec.ts` 與 `e2e/agent-delegation.spec.ts` 透過共用測試 helper 回應原生確認視窗。案例在隔離的 Electron 使用者資料中，驗證取消與確認對 cookie、Note、MCP 設定與 worker 委派的影響。Web Settings 案例也核對立即撤回授權與取消 Settings 後的結果。原生視窗外觀與桌面焦點需另行觀察。

`e2e/mcp.spec.ts` 與 `e2e/skills.spec.ts` 檢查 MCP 新增與編輯及 Skills 附加檔案的表單操作。案例以按鈕位置及 Tab 焦點核對 Cancel 在主按鈕之前，並覆蓋鍵盤取消、提交、欄位 Enter 與各表單既有的驗證或焦點行為。

`e2e/skills.spec.ts` 的 GitHub 匯入案例在 Electron main 替換 GitHub HTTP 回應，透過正式 Skills IPC 核對預覽、取消、完整落盤、編輯、投影啟停與同名拒絕。Unit 測試另覆蓋 commit 固定、下載失敗重試、不同 renderer 的預覽隔離、並行匯入和不安全的目錄內容。Fixture 不依賴 GitHub 實際服務與匿名 API 額度。

同一 spec 延遲 GitHub fixture 的回應，先用快捷鍵開啟 New Project，再送出預覽結果。案例確認匯入按鈕可用、焦點留在 New Project 搜尋欄、Escape 關閉 New Project，以及取消匯入後焦點回到 Skills 的匯入入口。

`npm run test:e2e -- e2e/devtools-panel.spec.ts` 使用隔離 Electron 驗證 Dev Tools 的空結果、無效輸入提示、操作失敗及重試。測試以不完整的 UTF-16 字元觸發 URL 編碼例外，並注入 digest、UUID 與剪貼簿 API 失敗。案例核對失敗時仍可查看上一筆成功結果，以及剪貼簿寫入成功後才顯示勾號。剪貼簿 fixture 不寫入系統剪貼簿。

`npm run test:e2e -- e2e/narrow-dialogs.spec.ts` 使用隔離的本機 Project 與暫存設定，透過 Electron 原生視窗調整 content width。案例請求 1000、600、400 與 320 CSS px，並以主機實際接受的寬度檢查 Settings 各分頁、Project Edit 與 Command Picker。測試核對水平溢出、操作按鈕、鍵盤焦點及垂直捲動，並保留截圖。Command Picker 另核對滑鼠移動能選取指令，以及游標停在清單上時，方向鍵能一路選到可見的最後一列。視窗管理器的最小尺寸可能依平台而異。

`npm run test:e2e -- e2e/project-edit-entry.spec.ts` 使用隔離 Electron 核對無效本機目錄的路徑提示與連線限制、Command Picker 的兩種空狀態，以及缺失 worktree 的編輯限制。案例透過鍵盤開啟作用中專案的 Project Edit，核對取消、保存及返回 Terminal 的焦點。

`e2e/project-edit-layout.spec.ts` 核對 Edit Worktree 的標題、唯讀分支名稱、初始焦點與儲存後的專案名，並截圖留存。案例也核對點擊背景保留草稿，以及 Escape 依序關閉色彩選單和編輯器。`e2e/project-edit-consistency.spec.ts` 驗證儲存期間 Escape 保留編輯器。`e2e/workspace-controls.spec.ts` 驗證滑鼠點擊 Projects 專案列後按 Escape 不會顯示焦點外框，Enter 和 Space 仍保留焦點。

`e2e/shell-layout.spec.ts` 用隔離 Electron 視窗請求 1000、400 與 320 CSS px，檢查 Web 地址欄和 BottomBar 操作在側欄開啟時仍可使用。Footer 測試開啟記憶體顯示，並注入下載進度。`e2e/sidebar-resize.spec.ts` 另驗證 Terminal 到 BottomBar 保留 4px 邊距，並在調整視窗高度後核對 xterm 畫面邊界、列數與本機 PTY 的 `stty size`。PTY 尺寸讀回適用於 POSIX shell。

`e2e/updater.spec.ts` 在請求 320 CSS px 的隔離 Electron 視窗送出 updater 狀態 IPC，驗證 Shift+Tab 略過更新按鈕。案例以滑鼠操作檢查、重試、下載和安裝，並以替換的 IPC handler 核對操作次數與順序。`src/main/updater-exit.test.ts` 用 updater 事件替身驗證檢查結果與退出授權。這些 fixture 不連發版服務、不下載更新檔，也不安裝更新。

`e2e/web-tab.spec.ts` 的本機導航案例使用隔離 Electron、暫存 Project 與 loopback HTTP server。測試以 guest URL、地址欄與按鈕可用狀態核對一般頁面和 fragment 歷史，再以 HTTP 連線關閉核對 Stop、Reload 和中止後的錯誤狀態。測試也請求 320 CSS px 的視窗，核對失敗 URL 的完整文字、換行、鍵盤關閉及後續導航恢復。

同一 spec 的普通刷新案例核對兩個 Web guest 的 HTTP 請求次數、網址列刷新目標，以及 Terminal、Agent 和 Shelf 的 Shift 刷新與 F5 確認。Host 與 guest 按鍵使用 Electron `sendInputEvent`，原生確認使用 dialog fixture。按鍵修飾鍵矩陣由 `src/main/reload-guard.test.ts` 涵蓋。

`e2e/link-open-intent.spec.ts` 從 Notes 與 Agent 的本機純文字預覽點擊 **Open in Web tab**。測試核對互動 HTML、Markdown 排版、相對資源、來源專案、歷史、重新整理、關閉與缺檔後重試。隔離的 Electron guest 用來檢查 Shelf preload、Node、共享瀏覽 session 和文件協定的生命週期。此 spec 也透過 IPC 核對 SSH 未連線時同名主機檔隔離，以及遠端專案承載本機文件時顯示 `Local`。

同一 spec 使用含長中英文字的六欄 Markdown 表格，經 Electron guest 滑鼠輸入核對雙側即時拖曳、雙擊還原、表格重排、分頁切換、狹窄視窗、導航與重開。Playwright 保存預設及拉寬的 guest 截圖。

同一 spec 透過 General Settings 保存分頁上限，核對分頁列的滑鼠與鍵盤提示、Notes 預覽額滿回饋、提高後即時開啟 HTML、降低後保留既有分頁，以及重新載入後套用已保存的值。 `e2e/browser-open.spec.ts` 核對已批准的瀏覽器開啟請求遇到額滿時的用量提示。Renderer store unit 涵蓋有舊上限欄位的專案與 worktree。

同一 spec 核對 Link Preview 的檔名標題、原始連結、初始焦點與 Escape 關閉。案例用路徑文字、圖示、Enter 與 Space 觸發複製，再從 Electron 剪貼簿讀回原始值。長 file URL 案例在請求 1000 與 320 CSS px 時保留截圖，檔名記錄主機實際接受的寬度。Docker 預覽案例用 `npm run test:remote-preview` 核對遠端標題及相對路徑、file URL、絕對路徑的剪貼簿原值。

主題對比回歸以 Electron 實際操作後的 computed style 為準。`e2e/mcp.spec.ts` 驗證 Catppuccin Mocha、Dracula、Nord、Catppuccin Latte 和 Saffron 的表單錯誤色。`e2e/worktree-reconciliation.spec.ts` 在 Catppuccin Mocha、Catppuccin Latte 和 Saffron 核對無效資料夾的背景、訊息與路徑顏色，也驗證遺失 checkout 的遮罩與復原流程。淺色主題下的連線錯誤、環境變數驗證、Shelf MCP 警告、Web 錯誤、備份狀態及下載完成提示分別由 `e2e/folder-picker-connection.spec.ts`、`e2e/project-env.spec.ts`、`e2e/shelf-mcp-availability.spec.ts`、`e2e/web-tab.spec.ts`、`e2e/config-backup.spec.ts` 及 `e2e/features.spec.ts` 核對。下載完成案例透過 IPC 注入既有狀態。

Skills 的對比案例使用 Catppuccin Latte、Saffron 和 Catppuccin Mocha。[Skills 案例](../e2e/skills.spec.ts)核對停用控制項、驗證錯誤、檔案列與編輯器按鈕。Playwright 附件記錄前景色、疊合後的背景色與對比比值，門檻為 4.5:1。

`npm run test:e2e -- e2e/project-creation.spec.ts` 在 Electron 以暫存目錄核對預設進入 Local、真實搜尋、無匹配時保留對話框、Up 後焦點、路徑導覽、breadcrumb、Tab 循環與既有專案 Open。案例以落盤的 cwd 核對滑鼠和鍵盤確認目標。

`npm run test:e2e -- e2e/folder-picker-connection.spec.ts e2e/existing-ssh-project.spec.ts` 透過 main IPC fixture 核對 SSH 欄位、行內測試結果失效、Recent Server 焦點、既有專案預檢及密碼提示、host-key 確認、Docker 重新整理與 WSL 過時回覆。Windows SSH 的 mock unit 重現單次密碼成功、下一個程序認證失敗的對照。Electron 透過 IPC fixture 核對瀏覽保留在表單與既有專案僅開 Web 啟動分頁。實際 Windows 的 `wsl.exe` 探測、資料夾與 SSH client 行為需在 Windows 主機驗證。Codec 和 persistence 單元測試覆蓋 v0–v5 遷移、v6 選用欄位，以及最後一筆專案刪除時的密碼備份防護。Theme 單元測試檢查搜尋、焦點、錯誤與 SSH 狀態所用的主題 token 對比。

同一 spec 的 WSL process 案例保留正式的列舉 handler、connector、preload 與 renderer 路徑，只在該次呼叫模擬 Windows gate 並以可控 Node 子程序代替 `wsl.exe`。它區分非零退出、成功但無輸出、成功且回傳發行版，並在非 Windows 主機另確認正式 API 回空陣列。

`npm run test:e2e -- e2e/existing-ssh-project.spec.ts` 在 Electron 從側欄選單連線。測試以可控制的 SSH IPC 回覆檢查錯誤歸屬、取消重試、新 host key 確認順序及確認後連線失敗的原因。

`npm run test:e2e -- e2e/notes.spec.ts e2e/skills.spec.ts e2e/right-panel-resize.spec.ts` 在 Electron 驗證 Notes 與 Skills 離開時保存最後一字、將空白新筆記移入 Trash，以及與其他面板並排與獨立關閉。測試延遲 IPC 回覆、注入 Notes 寫入錯誤與 Skills 遺失回覆，並使用 Skills frontmatter 驗證失敗，核對草稿保留、重試、rename、最終磁碟內容與請求次數。共存案例以兩種順序開啟 Notes 與 Autopilot，讓 Notes 和 Skills 同時保留草稿，並在 Notes 關閉待保存時開關 MCP、嘗試關閉 Skills 及重複請求關閉 Notes。最後分別修正、保存及關閉兩個編輯器。

[`e2e/notes.spec.ts`](../e2e/notes.spec.ts) 在 Electron 核對合併清單、來源與類型篩選、唯讀舊 App 筆記、280px／400px 版面及鍵盤操作，並保存畫面。實際 root IPC 核對 revision 衝突、離開保存、Trash 還原與現存附圖。受控延遲真實圖片 IPC，驗證立即移入會等待最新附件。

[`e2e/app-tool.spec.ts`](../e2e/app-tool.spec.ts) 透過 fake Agent 與正式 root IPC 驗證混合來源 Done、篩選、確認期間的新筆記與 revision 變更、部分成功和還原。[`e2e/notes-import.spec.ts`](../e2e/notes-import.spec.ts) 由產品 New 進入匯入，使用原生選檔回覆 fixture 與實際 Docker 產品 IPC 核對來源、部分成功和相對圖片提醒。Docker 案例以 `SHELF_NOTES_IMPORT_DOCKER_IMAGE` 與 `SHELF_NOTES_IMPORT_NO_PYTHON_IMAGE` 指定隔離 image。

`e2e/worktree-manual-create.spec.ts` 核對 New Worktree 的啟動訊息與 Autopilot 權限控制項樣式及鍵盤操作。`e2e/worktree-reconciliation.spec.ts` 核對側欄掃描警告與專案名稱的垂直中心，以及警告彈出面板的按鈕樣式。

同一 reconciliation spec 使用隔離 Git checkout，在請求 1000px 與 320px 的 Electron 視窗核對 worktree 無法使用時的字級、長路徑折行與按鈕排列。案例透過鍵盤觸發重新掃描與移除，並核對 Long-term worktree 保護及移除確認。

`e2e/notes.spec.ts` 延遲貼圖寫入 IPC，核對 Notes 編輯器和 Quick Note 的進度、縮圖及保存後的圖片引用。Quick Note 另驗證貼圖寫入期間按 Enter 會保留草稿。筆記清單案例區分沒有筆記與目前篩選無結果。Quick Note 儲存案例讓首次 IPC 拒絕，核對原因、保留的文字與縮圖、恢復的文字框焦點，以及 Enter 重試後保存單一筆記。

同一組 Electron specs 核對七個面板初始寬度皆為 400px、實際滑鼠拖曳後關閉再開回到 400px，以及 Notes、Skills 與 MCP 並排時各自保留的寬度。`skills.spec.ts` 操作 400px 下的工具列並檢查水平溢出。`mcp.spec.ts` 驗證 400px 下表單無水平溢出，且可新增、編輯、驗證及取消。

`e2e/right-panel-resize.spec.ts` 核對七個面板關閉按鈕的 accessible name、`title` 與 Enter 關閉。`e2e/notes.spec.ts` 與 `e2e/skills.spec.ts` 核對 Tab 可聚焦筆記、技能與檔案列，並以 Enter 或 Space 開啟。Skills 案例也以鍵盤驗證刪除附加檔案。

`e2e/skills.spec.ts` 在 400 px 高的 Electron 內容區及 280 px 寬的 Skills 面板驗證 40 個巢狀附加檔案的清單。案例捲到末列、選取檔案、編輯並核對磁碟內容，也驗證 Markdown Preview 捲動、清單鍵盤焦點與新增檔案列可達。單一附加檔案案例核對短清單貼合內容。

`e2e/right-panel-resize.spec.ts` 也以 Electron 的視窗尺寸重現窄窗開啟、拖曳及開啟多個面板後縮窗，核對右側邊界、Terminal 保留寬度、關閉按鈕與放大後恢復的偏好寬度。

`e2e/mcp.spec.ts` 以 Electron 驗證新增與編輯 MCP server 時的 Env／Headers 驗證。缺少 `=` 或 key 的非空列會顯示欄位及行號、保留草稿並阻止寫入。修正後核對暫存 JSON，確認忽略空白列並保存空值及含 `=` 的值。

`npm run test:e2e -- e2e/agent-picker.spec.ts` 使用 Electron 和 fake provider 驗證單選題切換既有選項與自填答案的兩種操作順序。案例同時確認畫面勾選狀態與 provider 收到的答案，也覆蓋多選附加自填與純輸入送出。

`e2e/sidebar-resize.spec.ts` 從 Electron 的專案連線入口開啟兩個預設 Terminal。測試在拖曳側欄前後讀取 xterm 的 cols/rows，涵蓋前景掛載、背景分頁保留尺寸及切到前景後重新 fit。在 POSIX 主機以 `stty size` 核對本機 PTY 的尺寸。

同一 spec 從隔離的本機專案首次連線，在 Terminal 的 `ready` 通知抵達時記錄可見 xterm 尺寸與 FitAddon 的預期值，並立即送出一次 `stty size`。測試只輪詢該指令的結果檔，期間沒有調整側欄或視窗尺寸。

同一 spec 以 renderer `blur` 事件及 Projects 按鈕觸發拖曳中止，檢查原游標與文字選取樣式、遲到的滑鼠事件、寬度保存，以及再次拖曳後的 xterm 與 PTY 尺寸。

側欄已達拖曳終點時，xterm 仍可能保留前一幀的欄數。測試以 FitAddon 對終點容器算出的 rows/cols 等待 xterm 完成 fit，再送出一次 `stty size` 核對 PTY。檔案輪詢只等待該次指令寫入的結果。

`e2e/window-focus.spec.ts` 選用原生啟動模式並停用 Playwright 的 focus emulation，透過 Electron 原生視窗的 hide/show 驗證失焦與回焦。案例觀察下一次鍵盤輸入、游標插入位置、對話框操作及 split 的 PTY input 收件 tab。未讀案例透過 PTY output IPC 建立兩個 badge，再於視窗隱藏時切換 active tab，核對回焦只清除該 tab。此 spec 會顯示測試視窗，且使用獨立的暫存 Project。macOS 預設略過。安排可切換前景的時段，再執行 `SHELF_E2E_NATIVE_FOCUS=1 npm run test:e2e -- e2e/window-focus.spec.ts`。

`e2e/project-reactivation.spec.ts` 在 macOS 背景視窗重播 Project 失焦、視窗失焦、Shell 先回焦、視窗回焦的 Electron 事件順序。測試攔截原生 `WebContents.focus()`，先斷言還原後的 owner，再以 Playwright 送鍵核對兩個 Terminal pane 的 PTY 收件和 Agent composer 的草稿、插入點。Quick Note 顯示期間重播回焦，核對 Project 不會搶回輸入。關閉後核對 composer 及插入點。實際 Cmd+Tab 與 OS 第一鍵的路由需在 macOS 桌面驗證。

`e2e/agent-flows.spec.ts` 的 Clear History 案例驗證空對話、回覆中與 idle 但尚有 pending send 的停用提示，也驗證取消、確認、草稿保留，以及開窗後收到新回合時的確認失效。Codex 閒置且支援停止晚到工作時，案例驗證原生確認窗關閉所用的 Escape 會中斷已開始的停止手勢。`e2e/multi-agent-views.spec.ts` 驗證切換 View 關閉確認視窗，重新開啟並確認後，只有目標 View 的本機歷史在重連後清空。

`npm run test:e2e -- e2e/agent-init-gate.spec.ts` 在 Electron 中終止測試 app 的本機 dispatcher，透過實際 health 事件觀察原 pane 的重連提示、焦點、游標及帶附件草稿。測試延遲 fake provider 的 capability probe，確認斷線及重連期間沒有 send IPC，恢復後手動送出一次。此 spec 也驗證首次初始化的 status 與輸入鎖定，以及初始化失敗的重試行為。

`npm run test:agent-deploy -- e2e/connector/agent-deploy.spec.ts` 在同一 Docker dispatcher 以 fake Copilot 驗證跨專案的額度同步、idle 與 ctx 隔離、其他 provider 隔離、後開 View 快照及登出清除。Dispatcher unit tests 核對不同實例與未知路由隔離、部分更新、快照過期，以及帳號變更前的結果與快取寫入會被拒絕。

Agent flows 的配額案例在 Electron 量測 tooltip 到狀態列上緣的間距及 pane 邊界，保存一般寬度、窄 pane、文字換行和鍵盤焦點的截圖。Docker dispatcher 的後開 View 與 SSH dispatcher／direct 案例，以 fake provider 傳送 `credits` 和 `rateLimits`，並在 Electron 使用 Asia/Taipei 時區查核同年與跨年的顯示。這些案例驗證遠端連線與配額 wire，真人帳號的上游回應另驗。


delegation.test.ts 將 server send queue 的 snapshot 接到 main 的 running 投影，驗證兩個 execution 計數皆為零但仍有 queued 訊息時，經過 20 秒報告仍暫緩；移除訊息後須再等完整 10 秒。Autopilot 報告的連續 idle 計時、手動暫停優先序與關閉清理見 delegation.test.ts。agent-delegation.spec.ts 涵蓋主程序自動恢復與面板操作，也透過 fake provider 的 capabilities 更新驗證收合中的 parent 標題顯示已確認的 child model。worktree-manual-create.spec.ts 涵蓋無詳情時直接介入、長分支名稱在窄版換行、指定報告送達及最後一份詳情消失時移除展開按鈕。

Agent composer 的 Electron 行為由 `e2e/agent-flows.spec.ts` 覆蓋，包括 Send／Stop 滑鼠及鍵盤操作、Enter 排隊、Shift+Enter 換行、保留草稿、訊息列表焦點、split／隱藏 pane 隔離、重複 Escape，以及選單、對話框與預覽的 Escape 優先序。`e2e/agent-init-gate.spec.ts` 另驗證初始化期間訊息列表的 Esc 不會進入停止手勢、斷線及重連期間 Send 停用、恢復後只有附件即可啟用 Send，以及從按鈕送出保留的草稿和附件。

`e2e/agent-flows.spec.ts` 核對 composer 空白與單行皆為 24px，Shift+Enter 增為兩行，長草稿達 200px 後在輸入框內捲動，清空後回到單行，且輸入不寫入 inline height。同一 spec 量測補全選單及 Esc 提示相對於歷史區與 composer 的幾何，並操作歷史圖片預覽和 Jump to latest。

`e2e/agent-flows.spec.ts` 的無輸出提示案例以 Playwright 控制 renderer 時間，透過 fake provider 啟動及停止實際回合，並用 IPC 控制串流、工具卡片、usage 和 retry 回報的時點。案例核對 30 秒門檻、各 View 時間、分頁切換、焦點保留、明確 retry 的優先序，以及輸出、停止與新回合的重置。`src/renderer/agentTabStore.test.ts` 另核對 session 持續 streaming 時的伺服器佇列交接。

Renderer 串流回歸由 `src/renderer/agentTabStore.test.ts` 的假計時器驗證 50 ms 批次、非 delta 事件同步發布、finalize 去重及移除 tab 後取消 timer。`src/renderer/components/agent/MessageList.test.ts` 使用 React DOM 與 jsdom，核對 sibling 串流、nested array 重建、diff alignment 重用、記憶體摘要發布和隱藏 View 的 running spinner。上述 Agent flows E2E 暫停 renderer 時鐘後注入兩段 delta 及工具卡片，核對文字立即合併並先於工具卡片呈現，也核對執行中的隱藏 View 已移除 spinner。CPU、GPU 與 energy impact 仍需在實際桌面負載下量測。


`e2e/agent-flows.spec.ts` 以獨立專案路徑驗證 Agent 圖片及檔案貼上、預覽解碼、長路徑移除鍵的可及名稱，以及只帶附件的輸入送出後保存的附件。Notes 附圖案例另外核對複製 ID 後草稿、待送附件及上傳目錄的狀態。

`npm run test:e2e -- e2e/antigravity-provider.spec.ts -g 'reads the uploaded file'` 在隔離 HOME 與 Project 中貼上文字檔，核對 composer chip，以及 ACP SDK fixture 依資源 URI 讀回檔名和內容標記。ACP unit 涵蓋附件單獨送出、混合圖片與文字、URI 編碼、遺失檔案與越界路徑拒絕。Copilot unit 核對一般對話送出資源連結及原生 slash 指令拒絕附件。官方 CLI 或模型服務如何讀取連結需另行驗證。

同一 spec 的 StatusBar 案例在 1000px 與 280px pane 之間切換，依欄位座標核對 provider 新增用量欄位前後的分隔符位置，以及 Clear History 獨立靠右、垂直置中。280px pane 另驗證隱藏按鈕時狀態群組填滿可用寬度，以及 Tab、picker 開關與 Clear History。空模型清單案例經 capability IPC 提供空清單，核對可見及可及的停用原因。`src/renderer/components/agent/StatusBar.test.ts` 核對實際元件輸出的狀態群組與按鈕互為同層元素。換行、尺寸與對齊需由 Electron 執行幾何斷言。

`e2e/agent-flows.spec.ts` 的 streaming 案例使用 Electron 原生捲軸拖曳／軌道點擊、PageUp／End 和 wheel，透過 bridge 注入訊息 chunk。案例核對閱讀位置、文字選取、切頁和 composer 焦點，並確認 Jump to latest 恢復跟隨、後續 chunk 即時到底，以及外層 viewport 維持原位。

`e2e/agent-flows.spec.ts` 的 AuthPane 案例透過 Electron IPC 驗證開始、取消及手動檢查拒絕後的錯誤與重試。Fake provider 提供裝置登入與 SDK-managed 登入畫面，API key setup URL 案例核對來源 View、Cancel 和明確 Open 的效果。`e2e/agent-init-gate.spec.ts` 在 device login 等待授權時結束 fixture dispatcher，驗證原 pane 的連線提示、重連時停用登入操作，以及重連後清除舊 code 並恢復操作。真人認證與瀏覽器啟動由 fixture 模擬。

`e2e/agent-flows.spec.ts` 使用 fake provider 驗證核准與 picker 到達時保留終端焦點，隱藏分頁與相鄰 split 的 Enter 送到前景 PTY IPC，同 pane composer 的 Enter 則排隊。測試核對這些按鍵期間的決策 IPC 次數與待處理問詢，並驗證聚焦問詢後可操作。詢問待決時，Escape 關閉 LinkPreview 後保留選擇、產生零次 resolve IPC，回到訊息列表的第一次 Escape 開始新的 Stop 手勢。該 spec 與 `e2e/agent-picker.spec.ts` 在 Electron renderer 派發帶 `isComposing` 的事件，驗證 IME 按鍵防護。

`npm run pack` 產生本機封裝。用絕對路徑指定 `SHELF_E2E_PACKAGED_EXECUTABLE` 後，可執行 `npm run test:e2e -- <spec>` 對該封裝跑同一套互動案例。共用 fixture 使用獨立的暫存 profile 和 HOME，並核對 Electron 的 packaged 狀態與 profile 路徑。這組證據涵蓋包內 renderer 與測試 provider，桌面前景切換、實體鍵盤、原生輸入法、真實 provider 和安裝流程各需獨立驗收。

`e2e/antigravity-provider.spec.ts --grep 'correlates ACP'` 從隔離 profile 的 Info log 檔核對真實 ACP adapter、wire 和 renderer 的串流識別值。合成 ACP fixture 核對同 ID 的 Thinking 與正文先後進入同一 buffer，以及 Thinking 已建立後才收到正文的兩種時序。另核對不同 ID、完整正文、同 ID 工具逐步更新原卡、重開歷史及跨層日誌對照。Playwright 保存即時與重開歷史的 Electron 截圖。查詢方式見 [agent-observability#4](context/agent-observability.md#agent-observability4--antigravity-串流跨層對照)。

`e2e/external-url-intent.spec.ts` 延遲既有 resolve IPC handler，逐一驗證 Open、Copy、Cancel 待完成時的重複 Enter／Space 與點擊只送出一次 resolve。測試按住鍵跨越 FIFO 換筆、核對焦點與預設選擇，並驗證 Open 失敗後須重新按 Enter 才會重試。

`npm run test:e2e -- e2e/selection-panel.spec.ts` 在隔離 Electron 的同一 Agent View 注入 effort 描述，核對選項文字、Effort／Model 切換後的預設反白與焦點，以及 Escape 取消。WebPermission 與 BrowserOpen 案例各注入兩筆請求，核對換筆後回到該請求的預設選項、按住 Enter 不會再次送出，以及放開後重新按 Enter 才送出第二筆。兩種 Web resolve IPC 由測試 handler 接收。

`npm run test:e2e -- e2e/agent-tab-provider-icons.spec.ts` 使用 fake backend，驗證 Copilot/Codex/Antigravity 的不同本地 SVG mask 可解碼且 path 符合各 provider 素材、Claude 普通文字 C、internal provider fallback、tab 提示、同名與改名後的 canonical 身分、重連、拖曳、關閉、靜音及 Terminal/Web 不新增 icon。深淺主題與正常／窄版 tab bar 截圖保存在 test output；不驗證真實 provider 連線或推定商標使用許可。`AgentProviderIcon.test.ts` 補充 Claude 文字與缺失／未知 provider 的裝飾性 fallback。

`npm run test:e2e -- e2e/tab-bar-layout.spec.ts` 在窄版 Electron viewport 開啟多個本機 Terminal。分頁可水平捲動，長名稱截斷並以 hover 提供全名，+ 保持可點擊。案例核對選單邊界、分頁切換、用滑鼠開啟 + 及以 Escape 關閉時的 Terminal 輸入焦點，以及達到分頁上限的停用提示。`e2e/worktree-reconciliation.spec.ts` 檢查 checkout 遺失時的停用提示。`e2e/agent-tab-provider-icons.spec.ts` 核對標準深淺主題下著色分頁的文字與底色對比至少為 4.5:1。

`npm run test:e2e -- e2e/terminal-search.spec.ts` 在 Electron 使用兩個本機 Terminal 的 xterm buffer，驗證分頁切換後的搜尋關鍵字及選取、搜尋導航、零命中、三種關閉方式與 split pane 焦點。IME 案例透過合成 composition 和 keydown 事件核對組字期間的行為及組字結束後的搜尋。作業系統的原生候選窗需要以實際輸入法驗證。Agent 的 Chromium 搜尋 IPC 與命中計數由 `e2e/agent-flows.spec.ts` 的 in-page search 案例覆蓋。

`npm run test:e2e -- e2e/terminal-shell.spec.ts e2e/init-script.spec.ts` 在 Unix Electron 驗證預設 shell、含空白的 executable 覆寫、缺失執行檔、init script 失敗和正常離開。單元測試另核對 Local Windows Auto 優先序與 AppOS 的 PTY executable／argv。PowerShell 5.1、pwsh 7 與 cmd 的 ConPTY 啟動、Ctrl+C 與命令輸入需在 Windows 主機驗證。

Terminal 診斷單元測試透過模擬探測及 PTY 輸入核對 target facts 分類、Windows Auto 候選順序、shim 版本與失敗階段、分頁的 shell 選擇來源，以及 OSC 133／7 的確認與拒絕去重。日誌斷言涵蓋環境變數值、腳本、指令、輸出及 OSC payload 的去敏。Windows 真機與遠端 Unix 的啟動日誌需在各目標環境驗證。

`npm run test:e2e -- e2e/terminal-shell-settings.spec.ts e2e/project-edit-layout.spec.ts` 核對 General 選項、鍵盤操作及保存後重開，並在 Unix 驗證 Project Edit 設值與清空、既有 shell 狀態保留、新分頁套用和缺失 shell 提示。真實 Git worktree 案例核對建立時繼承覆寫，以及父專案之後編輯時子專案保留原值。Playwright output 保存 General 與 Project Edit 欄位的產品截圖。

`npm run test:e2e -- e2e/terminal-shell-integration.spec.ts e2e/detached-project-window.spec.ts` 用真實 zsh 與 Electron 核對 init script 中的 OSC 133/7 不推進追蹤，互動指令的退出碼、時間與 cwd 到達 renderer，以及分離視窗的 PTY 重播。 `history-integration.test.ts` 用真實 POSIX shell 核對 prompt、狀態、history 與字元編碼。macOS 可透過 `SHELF_TEST_MODERN_BASH` 提供 Bash 5.1+ 執行檔測試 array hook 與 PS0；`SHELF_TEST_PWSH` 可在 Unix 以 pwsh 執行 PowerShell wrapper 和 Windows 路徑 fixture。Windows ConPTY 與 PowerShell 5.1 仍需真機驗證。

`npm run test:e2e -- e2e/terminal-command-navigation.spec.ts` 驗證 WebGL 與 DOM 的 gutter、失敗捲軸標記、三種跳轉、輸出選取、alternate screen 隔離及 split pane 路徑。相對路徑案例在主視窗與分離視窗核對歷史 cwd。Electron 截圖保存在 Playwright output 目錄。完成通知的 live、replay、mute 與 window ownership 由 `pty-manager.test.ts` 驗證。

同一個 spec 讀取 overview ruler canvas 最左欄的 alpha，涵蓋新開 Terminal、一般輸出與即時切換至 Catppuccin Latte，並保存 `fresh-terminal-clean-right-edge.png`。Theme 單元測試核對所有內建主題提供透明的 ruler 邊框色。

`npm run test:e2e -- e2e/terminal-command-actions.spec.ts` 用真實 zsh 核對 gutter 選單鍵盤操作、系統剪貼簿，以及還原指令後由 Enter 執行。在兩個已開啟的 Agent 中選擇目標，驗證可編輯預覽、既有草稿與附件保留、焦點移交和 Agent send IPC 次數為零。Playwright output 保存選單、預覽與 composer 截圖。單測核對 prompt 資格、PTY owner、UTF-8 截斷及草稿訂閱。

同一 spec 在沒有新增 command marker 的巢狀 shell 以滑鼠反白，核對空選取的右鍵行為、無可編輯 Agent 時停用追加、系統剪貼簿、鍵盤回焦，以及透過 Settings 綁定後從聚焦 Terminal 開啟預覽。預覽核對來源分頁的 live cwd、字節上限及刪減後的內容，並確認已掛載的 composer 保留既有草稿與附件、取得焦點且送出 IPC 為零。Playwright output 保存選取選單與預覽的 Electron 截圖。單測覆蓋 TUI mouse tracking 的 Shift 條件、快捷鍵護欄與多位元組截斷。

Antigravity E2E 在首個 prompt 前於狀態列確認 model／effort／mode，並以 fixture 的 prompt 序號與有效設定驗證首次送出。Adapter unit 覆蓋並行 probe 共用初始化、已保存 ID 的恢復、建立失敗重試與 dispose 後的延遲回覆。

Antigravity dev 手動登入 fixture 經 Copy URL、Cancel、錯誤碼重試及同一 View 的 ACP 確認。以 90 字元假碼測量正常視窗的遮罩字元可見範圍，並在窄視窗檢查欄位縮放、保留輸入及外層無橫向溢出。真人驗收可用 `SHELF_DEV_USER_DATA_DIR="$HOME/Library/Application Support/shelf-terminal-agy-copy-login-dev" npm run dev`，連上本機 Project，在 Antigravity View 按 Log in 和 Copy URL，將網址貼進要使用的 Chrome profile，將 Google 顯示的授權碼貼回原 View。ACP 確認成功後應可輸入。可離開並重開同一 dev profile 核對憑證沿用。

Antigravity renderer E2E 連按兩次 Escape 後延遲 fixture 的取消回覆，核對取消中仍顯示 running 並拒絕設定。確認取消後直接在狀態列切換 Mode，核對 fixture 收到原對話 ID 的 setter，確認前維持原值，再以後續 prompt 驗證同一對話及 model／effort／新 Mode。另驗證 provider 回傳 end_turn 時顯示停止錯誤且可續聊。Adapter unit 覆蓋設定前的 personal 登入失敗、恢復失敗與 reset 隔離。

Antigravity 的動態設定 fixture 另限制預設 model 只有 low，model setter 回傳完整 snapshot 後才提供 high。Unit 覆蓋 new/resume/load/reconnect 與 configure 的成功／仍不支援分支；renderer 用既有設定選單驗證選項隨 model 變更，並在 load 恢復預設後重套保存的 model/high。這些測試不代表真實 CLI 模型選項已確認。

Antigravity review 回歸另涵蓋 delayed initialize/auth/session ownership、appId 變更拒絕、new/resume/load/reconnect 首 prompt 前確認偏好、setter未確認／mode timeout、不支援saved-pref recovery、cancelled/end_turn/timeout 的停止結果、遲到輸出隔離及同 ID 恢復。Renderer fixture 用既有狀態列選 model/effort/mode、確認 canonical prefs，並在停止後讓測試 server 恢復預設值，以後續 prompt 的有效設定驗證重套用；不等於官方 CLI 的模型／mode 實測。

Antigravity：`src/agent-server/providers/antigravity/index.test.ts` 驗證 initialize-only、personal-only authenticate、取消／重試、恢復與工具授權；`src/main/agent/{antigravity-runtime,provider-input-policy}.test.ts` 驗證完整性及可信入口。`npm run test:e2e -- e2e/antigravity-provider.spec.ts` 經實際 adapter／ACP SDK fixture 驗證登入 gate、人工串流、停止及工具允許／拒絕，不啟動官方 CLI 或模型。Runtime 支援 local macOS Apple Silicon／Intel。兩份 1.5.21 官方 archive 的 SHA-512 符合 manifest，解出的 binary 通過 macOS code-signature 驗證、`--version` 和隔離 ACP initialize。Apple Silicon 為原生執行，Intel 在 Apple Silicon 上以 Rosetta 驗證。Debian ARM64 Docker 的 glibc artifact 通過 manifest checksum、`--version` 和隔離 ACP initialize，personal ACP authenticate 在 headless profile 回覆缺少瀏覽器，互動 `agy acp --login` 到達授權碼輸入。仍欠真人 Google OAuth、目標 keyring 沿用、真實新／舊 session、帳號與計費、Intel 實機、Linux desktop、Windows、WSL、SSH 實機。

App Skill 回歸測試在 ACP 公布同名 workspace 命令時，核對來源綁定的 invocation 未送出。Renderer fixture 核對自訂 App alias 未出現在選單，原生命令依 fixture 模擬的優先順序讀到 App 或同名 workspace 的檔案。真實 CLI 的同名解析需另行驗證。

Antigravity MCP unit 檢查認證後的 new／resume／load HTTP entry、未宣告 HTTP 或端點不可用時的降級。Renderer fixture 在新建和恢復 View 中經真實 authenticated HTTP MCP server 呼叫 `list_board_messages`，檢查目前 Project 的 marker、其他 Project 的隔離及使用者拒絕。Skill fixture 讀取實際產生的 manifest，模擬 CLI 的 workspace 優先順序，分別驗證命令描述、讀取路徑與內容 marker。Personal profile 的 skill 公布與同名解析仍待真人驗收。

Antigravity Auto 的 adapter unit 驗證一般 View、worker、精確的單次選項、UI 回退、過期 session、停止中的 turn 和日誌去敏。Renderer fixture 驗證一般 View 切換 Auto 後無核准面板即可取得 Project MCP 結果，以及 worker 收到單次非 MCP 執行核准後回報 parent。官方 CLI 的實際權限與 sandbox 行為須使用隔離的真人驗收環境。

1.5.21 的 Linux glibc／musl 及 Windows x64／ARM64 artifact 也符合各自的 manifest SHA-512。Linux 的四份 binary 都在 Docker 回傳 1.5.21，x64 經相容執行層。Windows 只確認 PE 格式與目標架構。主機 Connector 的支援範圍及遠端 personal OAuth 復驗條件見 [Antigravity provider](context/agent-providers.md#agent-providers61)。

2026-11-29 的 dev 人工驗收中，Antigravity 回覆列出 Shelf MCP 工具與 `bridge-smoke-test-v2`，名稱與 Shelf Skills 面板一致。畫面涵蓋當次對話的可見性；未包含工具結果卡或原生 skill 的來源紀錄。Packaged build 待用原有 personal profile 接續以下驗收：

1. 在測試 Project 留下可辨識的 Board 記錄，人工要求 `list_board_messages`，核對工具結果卡、Project 與記錄內容；恢復同一對話後再次核對。
2. 建立名稱唯一的 Shelf skill，描述與內文各放不同標記。記錄選單公布的命令，手動送出 `/<name>`，核對內文標記與實際載入路徑。在測試 Project 加入同名、不同內容的 workspace skill 後重做。僅有聊天回覆時，將來源標為待確認。
3. 在個人帳號核對登入後 controls、停止後恢復原對話，以及帳號方案與用量；單輪費用歸屬需有獨立證據。

#### Antigravity 官方 ACP 行為驗收

跨平台問題在對應平台重現後，以 issue 記錄作業系統、架構、連線方式、CLI 版本及重現步驟。自動驗證官方 CLI 時使用已隔離的憑證儲存環境；Electron 的 mock keychain 只涵蓋 Chromium，外部 CLI 的個人登入由使用者手動驗收。

真人驗收使用隔離的本機 Project，從 Shelf Agent (Antigravity) View 啟動該版本固定的 `agy acp`。若 CLI 要求瀏覽器 OAuth，由使用者完成登入再送測試提示。登入選擇標記只記錄認證方式，實際授權以 session 成功建立為準。

1. 把含唯一圖案或短字串的 PNG 貼到 composer，把含另一個短字串的文字檔作為一般附件送出。提示裡省略預期值，分別核對模型辨識出的圖片內容、從附件讀到的值，以及 Shelf 歷史中的附件呈現。
2. 先送出一個對話識別值，再送出可持續串流的測試提示。在 running 時連按兩次 Esc，核對 Shelf 顯示一次停止紀錄並回到 idle。從同一 View 續送提示，讓模型回覆先前的識別值，並核對原生 session ID。
3. 在隔離 App 設定一個只回傳測試環境變數的 stdio MCP 工具，將工具的變數值設為 `${APP_ENV_PROBE}`。在兩個 Project 各設定不同的 `APP_ENV_PROBE`，用各自的 Agent View 要求呼叫同一個工具，核對工具結果及各自的值。沿用同一對話恢復後再呼叫一次。若要獨立確認 CLI 啟動環境，在允許的命令執行模式另外讀取同一個指定測試變數。

保存 CLI 版本、測試 commit、停止和續送結果及工具輸出中的合成值。先前的 macOS arm64 `agy 1.5.20` personal View 已辨識合成圖片，雙 Esc 產生一筆停止紀錄，續送維持同一原生 session ID。兩個 Project 的 personal 模型皆回報找不到自訂 stdio 工具。該輪缺少工具發現與注入的觀察資料，根因待確認。

2026-12-02 的 dev 真人驗收中，Antigravity 呼叫自訂 MCP 工具 `everything.get-roots-list`，回傳目前專案的 root；讀取上傳的 TXT 後，回覆與原檔的隨機標記逐字一致。儲存專案變數並重新連線後，Shelf Terminal 與 Antigravity Execute 的 `printenv APP_ENV_PROBE` 均回傳設定值。此次截圖只確認附件讀取成功，未確認讀檔授權提示的允許或拒絕。

在 macOS arm64，使用合成 API key 與本機 Gemini-compatible fixture 驗證 pinned `agy 1.5.21`。此環境隔離使用者憑證與非 loopback 網路。送出同形 `resource_link` 後，模型請求可見解碼後的絕對路徑，檔案標記在原生 `read_file` 成功後才出現。OS sandbox 拒絕讀取時，路徑仍可見，工具回報權限錯誤，標記未送達。預設工作區讀取未發出 ACP permission request。測試 profile 的 `ask`／`deny` 規則未觸發提示或阻擋，純文字路徑對照也可讀。真人 profile 的權限規則及 Shelf UI 上的允許和拒絕仍待驗收。[附件 routing 契約](contracts/agent-routing.md#uploaded-attachments)

調查自訂 stdio MCP 缺項時，依序核對 Shelf 送出的 `mcpServers`、子程序啟動與 `tools/list`、模型請求中的工具定義，以及 `tools/call` 結果。相同的 macOS arm64 隔離環境中，`agy 1.5.20` 和 `1.5.21` 都將自訂 stdio 工具和 Shelf HTTP bridge 的 31 項工具加入模型請求。ACP Allow once 後，自訂工具回傳工作區專用的合成值。這兩組對照涵蓋官方 CLI 的工具注入與呼叫。已知的工具預算問題另見[上游追蹤](UPSTREAM_WATCH.md)。

共用紀錄的 scope、持久化、短 ID 碰撞與舊版本相容性由 `src/main/records/repository.test.ts` 驗證。MCP 註冊及回執見 `src/agent-server/shelf-tool-contract.test.ts`。執行 `npm run test:e2e -- e2e/app-tool.spec.ts --grep 'agent board'` 可驗證 fake provider 經 main 讀寫、新舊 ID 查詢及 Notes／Agent Board 的來源分流。Provider adapter 的安靜呈現由各自的 translator 測試覆蓋。Copilot 的 MCP title 和 terminal status 可用原生 ACP CLI、loopback 模擬推論及 MCP 成功／錯誤 fixture 核對。這些證據不涵蓋真實模型服務。

`npm run test:unit -- src/main/records/legacy-migration.integration.test.ts` 在暫存使用者資料目錄連接舊紀錄遷移、Markdown repository、Project 設定寫入和實際本機儲存清理。案例核對缺圖與來源衝突後的重試、已編輯目標、不同原始專案的同名附件，以及 child 清理後重開 repository 的讀取結果。正式切換與復原由 [storage#7](context/storage.md#storage7--legacy-project-records-migrate-by-root--decision) 說明。

`npm run test:unit -- src/main/records/root-notes-service.test.ts` 用隔離 profile 核對並行切換、來源失敗重試、重啟後避免重匯已移除筆記、全組移除及未提交清理意圖的處理。`e2e/app-tool.spec.ts` 從 child IPC 建立筆記，再經父專案的 fake Agent 橋接讀寫。也核對範圍讀取、舊 App Board 唯讀、Project Board 相容。`e2e/notes.spec.ts` 核對 Quick Note 與既有編輯器的貼圖，以及 revision 衝突保留草稿和呈現錯誤。衝突畫面保存在 Playwright output。

`npm run test:unit -- src/main/records/markdown-note-trash.test.ts src/main/agent/notes-trash-tools.test.ts` 核對 root 共用佇列、同名與解除引用的附件、revision 衝突、還原競爭、到期門檻、無效日期／設定、永久刪除重試及可信 Agent 授權。`npm run test:e2e -- e2e/notes-trash.spec.ts` 使用隔離 Electron profile，經 preload 與 Main IPC 驗證還原、拒絕及確認清空，並從 Settings 保存保留天數及擷取產品截圖。啟動案例比較有效與無效的設定，核對保護未到期、日期不明及作用中資料。

`e2e/notes-trash.spec.ts` also seeds a legacy root and child, confirms that startup retention leaves migration untouched, deletes the child, reads its imported attachment through Trash, restores at the confirmed revision, and verifies after restart that a purged root Note stays absent while its original legacy file remains. `e2e/app-tool.spec.ts` confirms both User and Agent Done revisions in the Notes panel and exercises Parent MCP move/restore against the same IPC-visible Trash.

`npm run test:unit -- src/main/bootstrap.test.ts src/main/records/notes-trash-service.test.ts` 核對損毀 Config 備份後的政策、一般舊設定預設、執行中重讀不一致與缺檔。Trash E2E 亦驗證損毀 Config 備份後關閉、重啟仍保留舊筆記，以及保存有效政策後再啟動恢復清理。

Shelf 內建 HTTP MCP 的工具探索可從 main debug log 的 `[shelf-mcp] Discovery response` 查證。以時間和 `endpointId` 對照 `initialize`、`tools/list` 的 HTTP 狀態與實際回應的 `toolNames`；授權失敗另記 `Unauthorized request`。這只能證明 Shelf 端回傳了哪些工具。Copilot 模型端的搜尋結果要另外對照該 session 的 `tool_search_output`。

命令定義以 [package.json](../package.json) 為準；測試選取以 [vitest.config.ts](../vitest.config.ts) 與 [playwright.config.ts](../playwright.config.ts) 為準。各功能的測試契約與特定操作注意事項見 [Testing Practices](context/testing.md)，本檔不重複其逐功能說明。

| 行為／範圍 | 入口 | 能證明與限制 |
|---|---|---|
| 程式碼、測試與 renderer CSS lint | `npm run lint` | Oxlint 掃描 src、e2e、scripts 和根目錄 TypeScript，隨後執行 [renderer CSS 字級檢查](../scripts/lint-renderer-font-size.mjs)與[間距檢查](../scripts/lint-renderer-spacing.mjs)。error 阻擋 npm test 與發版，warning 供人工判讀。規則見 [.oxlintrc.json](../.oxlintrc.json) 和 [字級階層](contracts/ui-styles.md#字級階層type-scale)。 |
| TypeScript 靜態相容性 | `npm run typecheck` | 型別檢查；不能證明 runtime／UI 行為 |
| 模組、provider 與工具邏輯 | `npm run test:unit`；篩選時 `npm run test:unit -- <test-file>` | 收集 `src/**/*.test.ts`、`e2e/launch-electron.test.ts` 與 `scripts/*.test.mjs`。CSS lint 測試以暫存 CSS 檔執行 lint 腳本。[E2E lint 測試](../scripts/lint-e2e-electron.test.mjs) 用專案的 Oxlint 設定檢查暫存 TypeScript 檔。兩者皆核對退出碼及診斷。 |
| 主機程序記憶體取得 | `npm run test:memory-host` | [host integration test](../src/shared/process-memory-sampler.integration.test.ts) 使用真實平台 adapter；依主機支援判斷執行，不證明其他平台 |
| Git 提交訊息 | `npm run test:unit -- scripts/validate-commit-msg.test.mjs` | 核對標題、空行、內文、例外及 Git 樣板清理。當 `SHELF_SESSION`、`CLAUDECODE`、`CODEX_THREAD_ID` 或 `ANTIGRAVITY_AGENT` 任一非空時，一般提交須有 `Co-Authored-By` trailer。在隔離 repo 執行 `npm run prepare`，再用 `git commit` 提交無效及有效訊息，核對 hook 啟用、診斷及退出狀態。 |
| Renderer／IPC／main／agent wire | `npm run test:e2e`；單一 spec 如 `npm run test:e2e -- e2e/skills.spec.ts` | [共用 fixture](../e2e/helpers.ts) 啟動實際 Electron，但 backend 換 fake provider；不能據此宣稱真實 SDK／登入／模型服務已驗證 |
| Docker connector | `npm run test:docker` | 真實 Docker fixture；需 Docker daemon、可取得 image，檢查 [docker spec](../e2e/connector/docker.spec.ts) 的具體行為與前提 |
| Remote file and Web document preview | `npm run test:remote-preview` | [獨立 remote-preview spec](../e2e/connector/remote-preview.spec.ts) 驗證純文字行號與錯誤、Markdown／HTML／PNG、相對 CSS／JS／圖片、越界阻擋、同名主機檔隔離、文件 session 與遠端專案的一般網頁 `Local` 標記。Docker／SSH 案例需 POSIX 主機、Docker daemon 與 alpine:3.19／linuxserver/openssh-server:latest；SSH fixture 先明確認證。WSL 案例需 Windows 的 `wsl.exe` 與已安裝的 distro（`SHELF_WSL_TEST_DISTRO`，預設 Ubuntu）。平台條件不符時各自 skip |
| SSH connector | `npm run test:ssh` | script 啟動與 Agent deploy 共用的 Debian password-only sshd fixture，使用隔離容器的 host key。LinuxServer OpenSSH 10 預設 PerSourcePenalties 會累計同來源的預期錯誤憑證，並在認證前拒絕後續測試連線。[SSH spec](../e2e/connector/ssh.spec.ts) 驗證既有專案連線與 ControlMaster。[既有專案 SSH spec](../e2e/connector/existing-project-ssh.spec.ts) 用 `ssh-keygen` 建立舊 host key，從側欄驗證拒絕與確認的結果、錯誤密碼重試及遠端命令。[Folder Picker spec](../e2e/connector/folder-picker-ssh.spec.ts) 驗證新專案選取遠端資料夾時的密碼重試。 |
| 遠端 agent 部署、binary／runtime | `npm run test:agent-deploy -- <spec>` | 需 Docker、網路與所選 spec 的前提；[部署 fixture](../e2e/connector/agent-deploy-helpers.ts) 預設 fake，可選真實 backend probe；需讀 spec 區分下載、啟動、未登入偵測與真正已登入操作 |
| SSH 密碼認證與 agent 部署 | `npm run test:agent-deploy-ssh` | [SSH 部署 spec](../e2e/connector/agent-deploy-ssh.spec.ts) 需 Docker 與 Unix SSH／SCP，Windows skip；測試自建容器並使用動態 port，以 fake provider 驗 dispatcher／direct 兩條部署路徑、app command 遠端投影與排隊後停用重驗，不證明真實模型登入或對話 |
| WSL upload／部署 | `npm run test:wsl`、`npm run test:agent-deploy-wsl` | Windows 主機與可用 distro；[WSL spec](../e2e/connector/wsl.spec.ts) 在非 Windows skip，不把 macOS／Linux 執行當作 WSL 通過 |

從受影響模組的既有測試或 `e2e/` 對應 spec 選起。`npm run check` 先執行 lint（含 renderer CSS 字級與間距檢查），通過後執行 typecheck。`npm test` 先執行 check，再依序執行 unit、一般 E2E、Docker、SSH，未包含所有 WSL／agent-deploy 專案。依變更範圍選擇環境與 spec。

### Provider runtime 升版與部署

- [版本清單測試](../src/main/agent/agent-runtime-versions.test.ts) 核對產品可見 provider、六個直接套件的 exact spec 和實裝版本、上游平台 companion 宣告、Copilot SDK 的 CLI／Node 約束，以及 Antigravity 兩個 macOS artifact 的 URL、target 和 hash 格式。跨平台檢查讀取實裝上游套件的 `optionalDependencies`。
- [打包宣告測試](../src/package-scripts.test.ts) 比對 Claude、Copilot、Codex 的套件收錄／排除與資源宣告。測試讀取 `package.json`，實際安裝包的檔案仍須透過打包產物查驗。
- `npm run test:agent-deploy -- e2e/connector/agent-deploy-auth.spec.ts e2e/connector/agent-deploy-copilot.spec.ts e2e/connector/agent-deploy-codex-official.spec.ts e2e/connector/agent-deploy-codex-musl.spec.ts` 檢查 Claude 遠端未登入、Copilot binary 配送、Codex glibc runtime tree 和 Codex musl 在傳輸前拒絕。所需環境為 Docker、npm／Node 發行站連線及可啟動 Electron 的桌面環境。
- ARM64 主機可用 `DOCKER_DEFAULT_PLATFORM=linux/arm64` 選用原生映像。以 QEMU 執行 amd64 的 Claude CLI 時，未登入探測可能超過應用程式的 30 秒回覆期限。

## 環境隔離與副作用

- 一般 E2E 每個 test 建立 `shelf-e2e-*` 暫存 userData，以 `--user-data-dir` 指定路徑，並以 `NODE_ENV=test` 啟動隱藏視窗、等待 `.app`。設定使用一個 worker，但不同 checkout 的獨立測試程序仍可能互相影響。
- `e2e/link-open-intent.spec.ts` 與 `e2e/external-url-intent.spec.ts` 停用 homeProjectDirectories，專案與檔案放在各 test 的 userData 暫存目錄；可驗證 direct-click capture、Agent/Notes 預覽、Skills Preview 的獨立來源和點擊時目的 project、無 project 的可複製錯誤、mailto、Web-tab approval 與外部 launcher，不建立或清理共用 home 專案目錄。Skills 切換 project 的競態案例只延遲 IPC 回應，核心 main routing 另由 unit 覆蓋；正常點擊另走實際 handler。Fake-provider 路徑不代表真實認證／遠端預覽通過。
- 正式安裝版使用 Electron 的預設 userData 路徑。未打包且未指定路徑時使用 `-dev` 後綴，詳見 [settings-config#1](context/settings-config.md)。
- 共用 fixture 預設還會建立及清理主機 home 下固定的 `shelf-test-a`／`shelf-test-b`／`shelf-test-c` 目錄；userData 隔離不代表所有主機資源都隔離。執行前確認不與其他測試或使用者資料衝突。 不使用這些具名專案目錄的測試可在 describe 範圍設定 `test.use({ homeProjectDirectories: false })`，同時略過建立與清理；此選項不隔離產品本身的 home 寫入。
- Docker／SSH scripts 使用固定 `shelf-test-container` 名稱與 host port 2222；部署 script 也使用固定容器名。先確認可用性，不移除他人的容器以取得空位，不同 runs 避免併發使用這些資源。
- `test:remote-preview` 自管 UUID 容器、動態 SSH port、WSL 暫存目錄與本機 loopback HTTP server，停用共用 homeProjectDirectories。預設 `npm test` 不包含此獨立入口。
- 部署 fixture 使用跨 run 重用的 runtime cache；驗證首次部署時，必須辨認 cache 對主張的影響。
- 持久化功能除了 DOM 結果，也應按相應 spec 檢查該次 userData 或目標檔案／資料；不要只以畫面完成狀態推論寫入成功。

## 證據與診斷

| 證據 | 取得方式與限制 |
|---|---|
| 命令結果 | 保留 script／spec、版本或工作樹狀態、環境、輸出與結果；skip／未執行另外列出 |
| App log | [main 初始化](../src/main/index.ts) 寫入 `<該次 userData>/logs/<YYYYMM>/<MMDD>.log`；[logger](../src/shared/logger.ts) 與 settings 控制 level，`LOG_LEVEL` 可覆寫。低於目前 level 的訊息不會落檔 |
| Renderer 診斷 | `debugLog` 經 [logs IPC](../src/main/ipc/logs.ts) 以 info 記入 main log；確認該次 level 有包含 info |
| Playwright artifacts | `e2e` 專案由 [共用 Electron fixture](../e2e/helpers.ts) 收集失敗證據。各案例預設輸出到 `test-results/<案例目錄>/`。Connector 專案使用 Playwright 的 `screenshot: 'only-on-failure'`。預設不重試、不錄製 trace |
| 真實 provider／部署 | 記錄所選 spec、是否 fake、登入與平台前提；成功下載或未登入狀態辨識，不等於已驗證真實已登入對話 |

`test:docker` 嘗試移除測試容器後，回傳啟動容器、建置及 Playwright 測試命令鏈的原始退出碼。`test:ssh` 透過 `set -eu` 與 `EXIT` trap 停止 sshd 容器並保留原退出碼。

### Claude／Copilot 檔案工具診斷

Copilot 檔案顯示的 `acp/translate.test.ts`、`acp/client.test.ts` 覆蓋結構化路徑、partial locations、new/load/resume cwd 與保守標題。`npm run test:e2e -- e2e/codex-provider-flow.spec.ts --grep 'Copilot structured file'` 使用 fake transport 呼叫實際 ACP metadata carry／translator，驗證路徑、內容與歷史恢復；不是修改後真實 CLI 的端到端驗證。現有 runtime 證據包括 read locations 與 edit diff，不足以將空字串判為新增或刪除。Claude live 檔案結果尚未驗證，訂閱不可用時以本機 SDK 契約 fixture 為證據邊界；後續恢復服務才可補 live 覆蓋。

Settings → General → Diagnostics → Log level 設 Debug，重啟包含目前 agent-server bundle 的 dev runtime。只在自建暫存目錄測試讀取、新增、覆寫、修改、搬移及刪除測試檔；一次操作完成後保留同 session 的 main log。

Claude 結構化檔案結果可用 `npm run test:unit -- src/agent-server/providers/claude/file-result.test.ts` 驗證 shape guards、配對、失敗 fallback 與實際內容；`npm run test:e2e -- e2e/codex-provider-flow.spec.ts --grep 'Claude structured file results'` 由 fake transport 呼叫真實 Claude translator，驗證標題／card 格式更新、收合與歷史內容。此 E2E 使用 Codex 名稱的測試 tab，證明共通 renderer 流程，不涵蓋 Claude 登入或真實 SDK 事件。

- `claude-file-tool`：tool input 帶 toolUseId、toolName、parentToolUseId 與 path；tool result envelope 帶 sessionId、toolUseIds、resultCount、errors 及 tool_use_result 的形狀、create/update 等 discriminator、originalFile 的 null/missing/string、長度與 patch 數。多個結果 ID 不代表每個 ID 都對應同一份 envelope 資料，須按實際事件確認。
- `copilot-file-tool`：在 provider/driver 正規化前記錄 ACP toolCallId、sessionId、kind/status、locations、diff 的 oldText/newText 形狀與長度，以及 rawInput/rawOutput 摘要。保留 null 與缺欄位差異；locations/diffs 最多記 20 筆並另記總數。
- 不記錄檔案內容、命令全文、工具 title、任意欄位或 token。紀錄包含檔案路徑，分享前依資料用途處理。
- Logger 接線與資料排除由 provider unit tests 驗證；真實模型事件需 dev 操作取得，不能用 mock 測試宣稱已完成。Codex 卡片行為由 `npm run test:e2e -- e2e/codex-provider-flow.spec.ts --grep 'Codex file changes'` 驗證 fake provider 經實際轉換與 renderer/history 的路徑。

### Copilot 待辦／plan 通知診斷（事件與輸出）

使用包含目前 agent-server bundle 的 runtime，將 Settings → General → Diagnostics 的 Log level 設為 Debug；`copilot-plan` tag 經既有 main logger 寫入該次 userData log。`ACP notification` 在 provider/driver 篩選前記錄 sessionId、事件類型與 entries 陣列長度，略過高頻文字／思考 chunk；不記錄對話、工具輸入輸出或待辦文字。`plan output` 記錄送往 Shelf 的 plan 內容長度（0 表示清空）。`prompt begin`／`prompt settled` 標示觀察區間；settled 不代表 session 後續內容已結束，晚到通知仍可出現。

以新的 Copilot 對話要求建立兩項原生待辦、完成其中一項，並保留另一項未完成；對照同一 session 的通知與輸出。收到 plan 卻沒有 plan output 時，檢查 hydration／output sink 路由；有 plan output 但沒有 UI 時，再追 main IPC／renderer。只有 tool_call 不能證明待辦已變更，須用該 session 的原生紀錄確認。沒有 plan 通知僅能支持已捕捉區間的觀察，不能推論所有 Copilot 版本均不支援。診斷完成後可恢復原 log level。

### Codex 與共用 renderer plan 診斷

Command execution 狀態另由 `codex-command` warning 記錄未知／矛盾的原始 status 與 exitCode（含 itemId）；renderer 的 `agent-execution` debugLog 記錄保留舊結果或 idle 缺最終結果的 msgId/context。main／builder／history 對 malformed execution metadata 留警告並顯示 unknown。`e2e/agent-flows.spec.ts --grep 'command result reading'` 透過 IPC 注入驗證狀態、完整輸出、複製與 history reload；它不證明真實 provider 會發出 interrupted，provider 來源能力需另看 adapter unit 與 pinned 契約。

`e2e/agent-flows.spec.ts` 在 Electron 核對回覆行內程式碼的串流時機、滑鼠選取、行內連結、滑鼠與鍵盤複製、焦點、失敗提示，以及窄欄下長路徑換行時圖示跟隨文字。Playwright output 保存 Tokyo Night 一般、窄欄、滑鼠移入與複製成功的畫面。`e2e/multi-agent-views.spec.ts` 核對重啟後可複製歷史回覆的行內程式碼。Agent Flows spec 也驗證單行 fenced block 鍵盤複製保留縮排與換行，並檢查一般回覆和 Markdown 卡片的區塊預覽、MCP Arguments／Result 的長短對調與各自展開、窄 pane 重新換行、完整原文複製、卡片收合，以及 diff 卡片的預覽與水平捲動。另透過 fake provider 保持一回合執行中，核對排隊的純圖片和純檔案各有內容。短 pane 案例使用長 Plan 及多個背景工作檢查訊息區高度和 composer 可見性。

Debug level 的 `codex-plan` tag 記錄 `turn/plan/updated` 的 `received`、`output`、`rejected` 或 `dropped: no output sink`，帶 threadId、turnId、entryCount；成功輸出另帶 contentLength。Malformed snapshot 另有 `codex-app-server` warning。內容長度 0 表示清空；這些紀錄不包含待辦文字。`output` 表示已呼叫 provider 輸出接收端，不代表 UI 已顯示。

Renderer 共用 `setPlan` 透過 `debugLog` 記錄 `agent-plan` tag（main 以 Info level 落檔）：`received`、`applied` 或 `dropped: uninitialized`，帶完整 tab ID 與 contentLength，適用所有 provider。`applied` 證明 store 已套用，不證明 DOM 可見。以 main 的 session/tab 對應與既有 `wire-rx type=plan` 紀錄串起前後兩端；不同 turn 可能有相同項目數／長度，不可只靠長度認定同一事件。

## 清理與證據保留

- 共用 `shelfApp` fixture 在結果與預期不符時，於關閉 Electron 前保存證據。若該次 userData 有 `logs/`，fixture 會複製到案例輸出目錄下的 `logs/`，保留原有目錄結構。仍開啟的頁面會逐一擷取為 `electron-window-<N>.png`，並附加至 Playwright 報告。
- 截圖及 log 複製失敗會在測試輸出留下警告。fixture 清理該次 userData 和所用的固定測試目錄。若關閉該次 Electron 超過 5 秒，fixture 會記錄警告並終止測試程序，再清理目錄。結果符合預期的案例略過此截圖與 log 複製流程。
- 部署 fixture 同樣清除 userData，其 runtime cache 有意保留供後續重用。依實際 fixture／script 確認本次建立的資源。
- 只清理本次擁有的程序、目錄與容器，保留證據，不操作既有使用者 instance 或清除全域資料。
- 需要改 fixture／script 才能收集證據時，依 repo worktree 與測試規則進行；不能把尚未實作的收集方式寫成已有能力。

## 覆蓋缺口與維護

- 平台專屬行為需要相應主機，外部登入／服務需要實際可用前提。先完成能獨立執行的檢查，再列出未驗證項目，不降低需求或把缺環境判成通過。
- [release workflow](../.github/workflows/build.yml) 的 test job 分別執行 lint、typecheck 與 unit，E2E 另依本機規範驗證；release CI 綠燈不代表所有產品行為與平台都驗過。
- 變更 scripts、harness、auth／平台前提、log／artifact 或清理機制時，同批更新本檔及必要入口。具體設定與 spec 保持 source of truth，本檔不維護歷次通過紀錄。


### Provider SDK 升級驗收與後續驗證

Provider SDK 升級以已完成的 macOS 驗證及 Linux 隔離 fixture 為驗收範圍。Copilot／Codex 的真人 smoke 涵蓋對話、工具、停止後續聊與 session 恢復；Copilot account quota 另有畫面確認。受測設定為 Copilot allow-all 與 Codex approval=never，不能外推受限權限下的互動授權。此範圍不取代各功能專屬驗證，例如下方 app skill command 的 native dispatch。

Claude 真人服務 smoke 排入後續，不阻擋 SDK 升級結案。既有真實 SDK／loopback 模型的 interrupt、含歷史 resume 與完整 /clear 後恢復證據，不等於 Shelf UI 搭配真實帳號服務已通過。恢復 Claude 驗證工作、取得可用測試帳號／訂閱，或收到相關問題時，補查對話、工具／權限、停止後續聊與重啟恢復，記錄有效 model／mode／permission 與 log 範圍。

Windows／WSL 不列為這輪升級的待完成驗收；日後收到平台問題時另開 issue note，使用實際平台重現與驗證。真實認證／FIPS／未測 TLS 路徑仍屬覆蓋限制，不因結案視為已通過。Alpine 的回檢條件見 [IMP-4](improvements.md)，Codex moderation/display 的決策與回檢條件見 [agent-providers#57](context/agent-providers.md)，Copilot MCP／usage 等上游限制見 [UPSTREAM_WATCH.md](UPSTREAM_WATCH.md)。

重新驗證 On-demand skill 說明時，將固定樣本的名稱與 description 放在隔離的投影，正文換成可辨識的測試標記。用固定版本的 Codex CLI／Claude SDK，經 Shelf adapter 傳送首輪一般訊息到本機模擬端。逐項核對模型請求中的名稱和完整說明，確認正文標記未出現。比較未設定、明確設定、原生設定優先序與 Claude 字元預算。記錄版本、模型、完整數、缺漏和輸入增量，並標明增量的單位是字元或 token。SDK／CLI、模型上下文、外掛或說明組合有顯著變動時回檢。Slash 清單和手動呼叫只能驗證對應的入口。自動選用與遵循正文需要另外的模型驗證。容量限制見 [skills#22](context/skills.md)。

### App skill command 驗證界線

App skill command 的自動選單、既有別名、原生命令衝突、Copilot 重複入口、提交、queue 與 history 由 unit 和 `e2e/agent-flows.spec.ts` 的 fake-provider 案例覆蓋。 `e2e/skills.spec.ts` 與 `e2e/config-backup.spec.ts` 核對編輯和匯入保留別名。 `e2e/antigravity-provider.spec.ts` 以 ACP fixture 核對缺少 invocation capability 時的選單。SSH dispatcher／direct 測試驗證遠端投影與控制路由，實際模型服務需獨立驗證。Codex 有正式 adapter 的真實服務證據；Claude／Copilot 的正式 adapter native dispatch 以真實 CLI 搭配本機模擬推論驗證，probe 的 main receipt approval 為模擬，不能宣稱完整真實服務端到端通過。

`e2e/agent-flows.spec.ts` 核對同名衝突保留單一可選列且送往 provider、沒有同名可選列時顯示停用原因，以及不同名稱的前綴匹配保留原有鍵盤選取。Copilot 案例透過 fake provider 核對已辨識的同名 skill 仍從 Shelf app skill 路徑送出。

Claude／Copilot 真實模型服務端到端與 Windows／WSL native acceptance 尚未建立，作為已知驗證限制，不列為本次 app skill command 交付的阻擋條件。後續涉及這些服務或平台的驗證仍需實際環境，不能將本次處置視為已驗證通過。

### Worktree direct merge 驗證界線

`e2e/worktree-direct-merge.spec.ts` 使用獨立暫存 Git repo 與 fake provider，涵蓋 bridge 結果、實際 target HEAD、錯誤與 child/session/note 保留；不使用共用 home project fixture。HTTP MCP／Claude SDK 的結果格式由 `src/agent-server/shelf-tool-contract.test.ts` 驗證。這些證據不等於真實 provider approval 或遠端 SSH／WSL／Docker merge 已驗證。

Claude 的 Shelf 工具註冊另由 `src/agent-server/shelf-tool-sdk-smoke.test.ts` 使用產品 factory 與真實 in-memory MCP transport，驗證所有 tools/list schema、非法參數拒絕與合法呼叫映射；只 mock main RPC，不呼叫模型。跨 adapter 契約測試的 Claude snapshot 取實際 tools/list 的 draft-7 input schema，HTTP snapshot 獨立保留。

### Copilot Autopilot 完成等待診斷

Copilot 命令描述／details 以 `command-output.test.ts`、ACP translator、Copilot backend、main wire 與 renderer builder/store tests 驗證；`e2e/codex-provider-flow.spec.ts --grep 'Copilot command descriptions'` 經 fake transport 驗完整命令複製、空輸出可展開、描述 fallback、失敗與歷史。成功尾註清理必須有結構化 shellId 配對，缺少時保留原文；真實 dev 可查 `copilot` 的 `Removed confirmed shell success trailer`（只有 IDs），此 E2E 不證明 CLI 每個版本都提供該結構。

Debug tag `copilot-completion` 依序觀察原始 ACP tool identity、gate observed tool、waiting for task completion 與 gate settled。以 sessionId/toolCallId 配對，查看 titleMatched、tracked、gateSettled、stopReason 與 outcome，區分 prompt 已回覆但 gate 未命中的情境。只記錄完成形狀的 title、短工具識別與 payload 欄位名稱；一般 title 僅記長度，不記錄命令或輸入／輸出全文。使用者重啟新 bundle 後，在 Autopilot 發送短任務重現。診斷不改完成判斷，也不表示已修復 running 卡住。


### Autopilot 交辦與收件

`e2e/worktree-manual-create.spec.ts` 的跨專案側欄案例使用兩個本機 Git 專案、兩個 parent View 和三個 worker。案例核對首次建立後的自動開啟與 composer 焦點、再次建立時維持收合、Notes 開啟時前景首次指派的提示點、焦點與草稿，以及切換專案後保留報告展開狀態。手動開啟 Autopilot 時核對 Notes 草稿仍在，獨立關閉 Notes 後核對保存內容與 Autopilot 仍開啟。權限與報告由目前未選取專案的 parent 列操作，並核對保存的 owner 授權、指定報告送達及前景專案。重啟案例在手動開啟側欄前核對快照未觸發自動展開。

`e2e/worktree-manual-create.spec.ts` 的 parent panel 版面案例在 Electron 內開啟權限編輯器、展開 child，檢查寬窄面板的選項排列、worker 內容縮排與水平溢出。案例檢查暫停回報與權限按鈕的排列，使用滑鼠和 Tab 檢查提示，並以 Space 和 Enter 切換回報狀態。另以快照測試同專案的兩個 parent 各佔一列，核對窄欄長標題、列間分隔線、可用與 unavailable 的控制項及面板標頭的 0 workers。案例在 Playwright 輸出目錄留下寬版與窄版截圖。`e2e/agent-delegation.spec.ts` 另檢查等待 idle 時仍可使用 Pause reports。

共用授權案例涵蓋同 parent 多任務、不同 parent 的隔離、v1 資料升級與執行前撤權。Electron 案例從 Project Edit 開啟自動建立，透過 parent 齒輪調整權限，也會在最後一個 child 執行中確認解除代管，再檢查 parent 仍處於啟用狀態且能取得晚到的回報。

`e2e/agent-delegation.spec.ts` 在 280px Autopilot 欄位核對長模型名稱、報告與狀態的右緣，以及停止按鈕在報告收合和展開時均置中於兩排摘要。案例用鍵盤切換兩種介入狀態，並核對停止確認視窗可開啟及取消。

同一 spec 的重啟案例用隔離 profile 並列保存的 Unknown worker 與執行中的 Running worker，在預設欄寬及 280px 核對兩個狀態的右緣與停止按鈕的位置。

同一 spec 解除最後一個 worker 後，核對 0 workers 時容器高度與 composer 間距，並以瀏覽器命中測試檢查權限、Pause reports 與 Resume reports 提示是否遭到裁切或遮擋。寬窄案例核對 merge 與 cleanup 摘要換列，雙 worker 案例核對滑鼠懸停、鍵盤焦點、報告展開、短窗高度上限及 composer 可見性。Playwright 輸出目錄保留寬窄面板與報告截圖。

`e2e/agent-delegation.spec.ts` 核對有報告時的左側箭頭、右側純文字數量、焦點外框、Enter／Space 切換及 `aria-expanded`。`e2e/worktree-manual-create.spec.ts` 核對只有進度時仍有展開箭頭，並在送出最後一份報告後核對分支位置維持對齊及展開控制消失。

`e2e/worktree-manual-create.spec.ts` 的 Autopilot 案例經過實際 Create、Work Note 指派、背景連線與 MCP 橋接。使用 fake provider 驗證 parent 留在原對話、分別收到 A 與 B 的回報、暫停時單送 B，以及恢復派送後對 A 續派第二輪。案例也量測首列前的留白，確認單一及最後一列的垂直引線止於橫線，並核對報告展開前後的引線連接。另有同一 spec 的零 worker 案例核對面板高度。 案例在一般寬度與 300px 側欄量測分支、provider／模型及引線末端的位置，並在送出最後一份報告後再次核對文字對齊、回報數消失，以及仍有 Work Note 時保留展開控制。300px 側欄的 Work Note 驗收與收回動作可換行，面板不出現水平捲軸。

**真實模型的 A／B 流程仍待人工驗收。** 使用支援 `shelf_list_autopilots` 與 `shelf_cancel_delegation_work` 的 Shelf 版本開啟新的 parent session。核對 `shelf-worktree-handoff` 指引，確認 parent 從清單回應的最外層讀取 `grants`、`projectAutoCreate` 與 `projectAutoCreateProviders`。授權範圍見[委派契約](contracts/agent-delegation.md)。

1. 派 A 到獨立 worktree，留在 parent 討論並交辦 B。讓 A 提問，在 parent 作答，確認答案送回 A，並觀察 parent 如何依兩份 note 分別驗收。
2. 在 A 執行中改變方向，確認 parent 能中止 A 當前的一輪，再從同一 worktree 保留的修改續派，B 可繼續執行。
3. 製造無法 fast-forward 的情況，觀察 parent 是否交回該 child 修正並重驗，再依目前的 merge 與回收授權整合。解除最後一個 child 後，確認仍可在原 parent 討論並交辦新工作。
4. 帶著有效委派重啟 Shelf，手動接續後確認原 parent 先查詢 child 現況，再決定下一步。

若同一目標分支的交付順位遺失，或多個 worker 同時交付導致目標前移而重跑完整驗收，記錄受影響的測試提交與重跑原因，再重評 Shelf 是否需要保存交付順位。

`src/main/agent/delegation.test.ts` 涵蓋重複 ready、送達不明、暫停、回報與派工的對應、結束後的晚到回報及舊結果槽相容收尾。`src/main/agent/app-tool.test.ts` 驗證 Shelf 在呼叫 Git 前拒絕代管中 child 的直接 merge。`autopilot.test.ts` 與 `delegation-runtime.test.ts` 驗證無 task 接管、一次性指定 worker 授權、跨專案拒絕與重新驗證。`e2e/agent-delegation.spec.ts` 涵蓋既有 worker 接管、取消、斷線接管、報告提醒與 parent pause、介入、release 後重接、重啟及關閉收尾。

`src/main/agent/autopilot-tasks.test.ts` 涵蓋授權寫入、重新接管與重啟後的狀態。`src/main/agent/autopilot.test.ts` 涵蓋目前無法使用的 checkout 在候選清單中的呈現、新 checkout 的 Project 寫入失敗，以及獨立啟動文字與送達不明後的防重送。

`e2e/agent-delegation.spec.ts` 驗證重啟後以保存的 ID 接管既有 worker，並在手動接續前拒絕派工。`e2e/antigravity-provider.spec.ts` 從隔離 Electron 的 Antigravity ACP fixture 呼叫 Shelf HTTP MCP，覆蓋空清單、已占用候選與原 task 的失敗接管。兩個案例分別使用未登入與受控 capabilities 失敗，保存 MCP 呼叫及回應、收合與展開的 Autopilot 面板，以及父層對話截圖。

空 task 退休由 task store unit 覆蓋 v1/v2 重啟、權限與 release 紀錄保留、多 worker、重複通知及保存失敗；runtime unit 覆蓋 close 回呼重入與部分失敗。`e2e/worktree-manual-create.spec.ts` 使用隔離 Git repo 與 fake provider，驗證完整 close 最後 worker 後持久化與重啟不再提示接續，以及歷史空 task 清除後有效 task 仍可手動 resume。這些測試不會修改真人應用的持久化資料。

`project-edit-layout.spec.ts` 的 shared Settings、`worktree-manual-create.spec.ts` 的 independent startup settings、`agent-tab-provider-icons.spec.ts` 的主題切換，以及 `agent-flows.spec.ts` 的命令輸出和訊息間距 Settings 案例將 `queryLocalFonts` 固定為空清單。macOS CoreText 枚舉可能在關閉 Settings 後繼續執行並延遲 Electron teardown。這些案例透過 fixture 隔離主機依賴，原生字型枚舉另行驗證。

General、Clear Logs、Web、File Diff、Backup 與記憶體顯示的 Settings 案例用 `stubLocalFonts` 隔離字型枚舉。General 字型選擇案例固定提供一個字型家族，驗證安裝字型選項和自訂字型堆疊各自保存與生效。

同一個 child 的派工上限以 `src/main/agent/delegation.test.ts` 驗證，涵蓋同時派工、回執不明及另一個 child 仍可接案。`src/agent-server/send-queue.test.ts` 驗證中止只作用於指定訊息、保留其他輸入，以及 provider 未確認中止時的逾時處理。三個 provider 的單元測試覆蓋各自的原生中止路徑。worktree Create 的 E2E 從 parent 查出首次派工的 work ID，驗證使用者介入時拒絕中止、恢復後可中止與續派，並確認晚到的舊 ID 不影響新工作。

`e2e/worktree-manual-create.spec.ts` 以暫存 Git repository 與 fake provider 驗證任務內直接建立第二個 worker、結束後由使用者重新確認接管、重連既有 View、拒絕 non-ff、修正後整合，以及取得獨立授權後回收。重啟案例驗證任務面板能呈現授權保存錯誤，手動接續原 parent 後由 parent 主動向 child 派送新訊息。獨立建立案例涵蓋 Settings 的啟動預設與單次 Create 覆寫。

同一 spec 的 `project authorization routes` 案例從 parent 的 app-tool bridge 讀取 `projectAutoCreate` 與 `projectAutoCreateProviders`，涵蓋空 task 清單、首個 worker 與既有 task 的授權分支，以及手動 Create 和取消。案例觀察 New Worktree 開窗次數、真實 Git checkout 數量與 fake provider 的首次派送。 `src/agent-server/shelf-tool-contract.test.ts` 另驗證 Claude SDK 與 HTTP MCP 的工具描述、可省略的 `taskId` 和空 task 清單的頂層授權欄位。真人模型如何依工具描述選擇入口需用新版 Shelf 的 parent session 驗收。

同一 spec 的 Create prefs 案例涵蓋 model/effort 相依、部分欄位查詢失敗、provider 在 child cwd 確認後才收到 startup、套用拒絕後由使用者清除選項，以及 Autopilot 未登入回報與登入後首任務放行。可與 `e2e/agent-init-gate.spec.ts`、`e2e/agent-delegation.spec.ts` 一起執行。三個入口都略過共用 home project fixture。Provider adapter 單元測試驗證 Codex app-server 分頁與初始化、Claude 設定讀回及 Copilot ACP 相依選項。真人帳號的 catalog、服務授權和遠端平台需用各自 connector 與使用者登入驗證。

Create prefs 使用 fake provider 與隔離 checkout 驗證 unavailable 欄位清除來源覆寫、明確選值經登入後確認，以及重試初始化保留委派並合併重複錯誤。Antigravity lookup IPC 核對無來源 session 時回 unavailable 且不啟動 executor。Antigravity adapter unit 核對認證前不寫入、依 session／model 隔離、TTL 過期，以及 dispose 後不能讀取快取。Antigravity ACP fixture E2E 經 Electron 的 New Worktree 核對冷快取預設、認證後預選、切換 model 後的 effort 選項，以及 child 登入後才保存所選偏好並用於 prompt。

Antigravity ACP fixture 也涵蓋停止後沿用 personal 選擇及恢復原設定。Autopilot 案例經正式 adapter 與 authenticated HTTP MCP 驗證 parent 無 Create grant 時拒絕、worker 缺登入時保留指派、套用 Settings model／effort 後首筆只送一次、parent 收到通知並讀回 worker 報告。案例使用模擬登入與模型服務。Copilot ACP fixture 驗證有 close capability 時等待 `session/close` 回應。SSH／Docker／WSL direct connector fixture 確認程序與 wire 的目標 cwd、取消、逾時及晚到回覆，dispatcher fixture 驗證不同 session ID 與來源 View 隔離。真人服務、遠端環境和原生 history 清理需另驗。

`e2e/antigravity-provider.spec.ts` 的手動 View 案例經 ACP fixture 送出無參數的 `update_steps` 呼叫及兩筆 partial 更新，核對 PlanPanel 的最新 checklist、時間軸無原始工具卡片，並擷取面板截圖。`e2e/agent-background-tasks.spec.ts` 涵蓋標準 ACP 草稿依 ID 更新與移除，以及空快照隱藏面板。

`e2e/worktree-manual-create.spec.ts` 的 worker capabilities timeout 案例延遲 child fake provider 的回覆，觸發 main 的 30 秒 RPC 計時器。案例經 New Worktree 及授權 Create 驗證同一 View 重試、首任務只派一次、連續逾時只產生一份 parent 報告，以及手動 Retry 後放行原任務。競態案例驗證首任務待派時 Intervene 在畫面停用且 main 拒絕操作，再透過手動 Retry 使用的 IPC 先替換 backend，核對原請求逾時被忽略、同一 View 只派送一次。`remote.test.ts` 驗證過期的成功回覆與下一次 RPC 隔離。`delegation.test.ts` 驗證 retry claim、重複 ready 與 release 後晚到的事件。

Worker model defaults are covered by `src/main/agent/worker-prefs.test.ts` for precedence, provider isolation, catalog fallback and discovery failures. `e2e/worktree-manual-create.spec.ts` exercises Settings, manual Autopilot, automatic Create overrides, independent Create and initialization recovery through the fake provider. A checkout-specific catalog fixture retires an app model only in the child and exercises both confirmation and rejection of explicit effort. The sign-in case preserves pending app choices and sends the first task once after login.

The manual worker-default case waits for the Create dialog to dismiss after Git checkout and child setup before polling the persisted model and effort. The preference poll covers provider confirmation after creation.

`e2e/worktree-manual-create.spec.ts` uses the worker's model and effort failures to verify Error when collapsed, the current reason when expanded, retention during Retry, and Idle or Running after ready with historical reports still visible. The same spec checks Disconnected for a closed worker session. The saved-worker recovery cases in `e2e/antigravity-provider.spec.ts` exercise the real Shelf MCP bridge with an isolated Electron fixture and capture the worker row and tool responses.

`e2e/worktree-manual-create.spec.ts` opens Stop delegation for a disconnected worker in a narrow Autopilot sidebar over the connected owner Project and over another connected Project with a reply. It checks center placement, the unchanged native layer count, Project visibility and bounds, worker details and sidebar scroll geometry. The popup title, message and footer buttons use the Shell's custom interface font and the dialog text size and line height. The case checks the fixed accessible title, the worker name in the configured monospace font, wrapping at 280px, and the standard confirmation button. It exercises the header close button, Cancel, Escape, explicit confirmation and focus restoration. The selected delegation ends and retains its checkout and report. The test captures full-content screenshots from the Shell document. The two-worker case moves the Chromium pointer into both edge gutters of each row and checks that only the hovered row changes background and the gutters contain no button hit targets.

The Stop confirmation case checks actual focus and computed `outline-style: none` on initial Cancel and during Tab and Shift+Tab navigation. The dark-theme screenshots in Playwright output capture initial Cancel, Tab to Stop delegation, Tab to the header close button and Tab back to Cancel.

The same spec restarts isolated profiles and connects the parent Project to check **Awaiting resume**, a single goal in each expanded worker row, and independent disclosure for tasks under the same parent. It verifies single-worker resume from an unavailable parent View and the change from a two-worker resume label after release. It cancels release with the button and Escape, then blocks the task file write to check that the failure appears only on the selected worker and both bindings survive. It retries release, restarts and reconnects the Project to check the surviving worker, then releases that worker and verifies both checkouts and removal of the resume action. It captures the saved row, confirmation and surviving row. `e2e/agent-delegation.spec.ts` checks that a recovered worker shows execution status in its details, resumes both workers by task ID without dispatching an assignment, and can retry injected resume and intervention errors from the initiating row. Autopilot runtime unit tests cover a task resuming while confirmation is open, preservation of queued reports, owner and ID validation, stale requests and fresh takeover consent.

`npm run test:e2e -- e2e/worktree-settings-layout.spec.ts` covers Agent Profile editing and role selection, the Worktree startup message, Web section typography, Shortcuts spacing, keyboard interaction, save and reset in Electron. Playwright captures dark and light theme screenshots at normal and narrow viewport widths. The spec bypasses host font enumeration and skips shared home project directories.

The Settings layout spec checks the Agent tab’s separate Worker Permissions control and saved Codex sandbox. The project authorization cases in `e2e/worktree-manual-create.spec.ts` check the saved permission on workers created through the dialog and tool, including retention after changing App defaults. The Codex provider unit tests check the effective profile and `never` approval on thread resume using an app-server fixture.

同一 spec 在 Settings 開啟時完成側欄 resize，確認 Worktree 分頁、草稿和焦點保留，再從 Cancel 重開確認背景已保存值。另一案例暫停路徑驗證 IPC，寫入衝突與非衝突設定後才放行，核對快捷鍵、worker 偏好與清除欄位的磁碟結果和重開畫面。

同一 Settings spec 驗證六個分頁的順序、General／Appearance／Agent 的區段、清空數值，以及跨分頁將焦點移到無效的 Appearance 欄位。Playwright 輸出保存 General、Appearance 上下段與 Agent 的 Electron 截圖。`e2e/features.spec.ts` 的字型案例另驗證從 General 跳回 Appearance 的無效自訂字型欄位，並在修正後儲存。

`src/main/bootstrap.test.ts` 核對舊設定載入及首次原子寫入 v1、損壞檔備份與未知版號原檔保留。`src/main/ipc/settings.test.ts` 核對並行提交的合併，以及寫入失敗後保留主程序設定並繼續處理下一次提交。`e2e/workspace-controls.spec.ts` 從 v0 啟動，透過 Settings 儲存後核對實際 v1 檔案與快捷鍵衝突處理。

`e2e/worktree-manual-create.spec.ts` checks that errors in collapsed startup and permission settings stay in view and that the keyboard can reopen the affected section. `e2e/worktree-abandon.spec.ts` checks that the discard confirmation is visible and focused after listing notes in a short viewport, requires keyboard consent before removal, and regains focus with consent cleared if the paths change.

### 主視窗專案與回焦

`e2e/project-reactivation.spec.ts` 核對點擊與 Enter 連線時立即顯示 Connecting、預檢期間防止重複連線、失敗後清除狀態並重試，以及切換專案後還原同文件的 Terminal。案例比對操作前後的原生視窗及內容圖層數量。 `e2e/app-exit.spec.ts` 核對同文件 Agent 歷史的離開保存、取消和重試。

`connectToProject` 和 `selectedProjectPage` 等待主視窗中選定專案的可見分頁。 `projectPage` 也可等待未選取專案掛載。三者皆回傳主視窗 Page。 `projectContents` 將測試事件送至 Shell WebContents。

`e2e/project-reactivation.spec.ts` 模擬 macOS Electron 的 blur/focus 順序並核對原 pane 的 PTY 輸入、Agent composer 游標，以及 Quick Note 關閉後還原。真實桌面啟用和 OS 輸入需另外觀察。

`e2e/worktree-manual-create.spec.ts` 的背景 worker 案例透過 Agent 工具派送第一份任務，核對 worker 的 Agent 在主視窗隱藏、沒有新增 WebContents，且 parent 的專案選取、composer 草稿和鍵盤焦點保留。原生 focus 案例需以 `SHELF_E2E_NATIVE_FOCUS=1` 在獨立桌面執行。

`e2e/workspace-controls.spec.ts` 驗證一般 Tab 保留焦點、快捷鍵可到達八個底部切換鈕、兩側分隔線可用方向鍵調整，以及 Projects 寬度落盤。Shortcuts 案例以鍵盤指定、實際觸發及清除面板綁定，同時切換 reduced motion，核對錄製按鈕動畫停用。Agent flows 另驗證額度說明的焦點入口以及狀態選單從同 pane 還原 composer 焦點。Electron 的深淺色移除確認流程測試儲存兩張截圖，並核對一般和 hover 狀態的按鈕底色與文字色。


## Git RightPanel

`e2e/git-readonly-panel.spec.ts` 的 Right Sidebar headers 案例以 Tokyo Night 核對七個頂列、操作尺寸與主題色、hover 與鍵盤提示、既有動作及返回。Playwright output 保存 Notes／Git／Skills 於 280px、400px 及 340px 並排的 Electron 截圖，以及子頁、其餘面板和鍵盤提示。

`e2e/git-readonly-panel.spec.ts` 在同一 Electron 視窗比對 Git 與 Notes 的標題字級與字重、標頭高度、所選分頁的字級與間距及選取色、空狀態的色彩與對齊。Agent Board 提供精簡 Refresh 字級與空狀態色的參考。案例驗證鍵盤刷新及切換 Changes／Commits，截圖存於 Playwright test output。

窄欄案例核對 30 筆摘要、截斷 subject 的滑鼠及鍵盤提示、按需查詢與延遲結果、完整訊息換行與 trailer、檔案狀態和檔名／目錄。關閉 diff 後焦點回原檔案，返回 Commits 後還原原列焦點與捲動位置。清單與詳情截圖由同一 Electron 視窗擷取。

400px 欄寬案例核對六筆提交列的內距、標題與提交資訊的間距、主題色全寬底線（含末列）及長標題截斷。實際面板截圖 `git-commits-400px.png` 存於 Playwright test output。

Mocha 和 Latte 的 400px 欄寬案例核對 subject 提示向下展開時與整列相距 4px，窄欄案例核對向上展開時的 4px 間距。兩個主題的 hover 截圖 `git-commit-tooltip.png` 存於各自的 Playwright test output。

Changes 案例在同一 renderer 比對 Unified 與 Git 面板 Changes 的選取樣式，核對外框、按鈕邊線、分隔線、metadata 與新增行號色，並核對滑鼠和 Tab 聚焦時的外框差異。Changes 和提交詳情都覆蓋 Escape 與關閉鈕回到原列，再開啟另一檔案。Playwright test output 包含 Git 面板參照、Unified、帶鍵盤焦點的 Split 和窄版 overlay 的截圖。

Lockfile E2E 以隔離的合成 `package-lock.json` 核對 Changes 和 Commits 的兩處版本變更，並保存各自的 Unified 與 Split Electron 截圖。`src/main/connector/git-review.test.ts` 驗證超過 256 KiB 的原檔仍能預覽兩行改動，也核對未追蹤的文字 lockfile，以及二進位、patch 位元組數和行數限制。

`npm run test:e2e -- e2e/git-readonly-panel.spec.ts e2e/workspace-controls.spec.ts e2e/notes.spec.ts` 核對 Changes 的分區與 HEAD 到磁碟比較、初始和 merge commit、手動刷新、窄窗、Escape 回焦與延遲回應。加入 `SHELF_E2E_GIT_DOCKER=1` 可在 Docker 目標 checkout 驗證讀取、提交與過大 diff 提示，需要 Docker daemon 與可取得 `golang:1.26-bookworm`。加入 `SHELF_E2E_GIT_SSH=1` 可透過 Docker 內的 OpenSSH Server 核對未連線、認證後刷新及遠端路徑，需 Unix host、Docker、OpenSSH 及可在容器安裝 Git。`src/main/connector/git-review.test.ts` 使用隔離 Git worktree，另核對目標端的 stdout 上限及 transport 逾時。

## Detached project windows

`npm run test:e2e -- e2e/detached-project-window.spec.ts` uses the background Electron fixture to check top-level windows, scoped project IPC, bidirectional PTY replay, appearance, Agent drafts and permission handoff, and window limits. It emits Mocha and Latte Electron screenshots under the Playwright output directory. Native foreground focus requires an explicit native-focus run.

`npm run test:unit -- src/main/pty-replay-buffer.test.ts src/main/pty-manager.test.ts src/main/ipc/main-frame.test.ts` checks the 128 KiB byte cap, safe replay boundaries, termination and sender ownership during handoff.

## App skill 投影的唯讀行為

`src/main/skills-projection.test.ts` 在暫存 HOME 下以目前的非 root POSIX 使用者驗證直接寫入、rename 替換、透過 provider 掛載執行腳本、既有可寫投影升級、後續替換、連結外部目標與 lease 回收。它也對本機發布的 rename 與根目錄 chmod 注入一次失敗，核對前版仍可讀、唯讀且重試可完成。

`src/main/agent/skills-sync.test.ts` 透過 SSH connector fixture 執行真實 POSIX shell 命令，對遠端發布的 mv 與根目錄 chmod 注入失敗，核對前版內容、唯讀權限和 `.synced` 恢復。另模擬發布中斷後留下的可寫根目錄與新 marker，核對下一次同步先復原。故障注入使用測試主機的檔案系統。

`npm run test:e2e -- e2e/app-tool.spec.ts e2e/skills.spec.ts` 涵蓋 Electron 內的管理與 hot-reload。App-tool spec 的隔離 HOME 案例經 fake Agent 與 Main bridge 核對 Create／Update 的拒絕、警告回覆、原文保存和 rename，並讀取來源及投影確認驗證失敗無寫入。案例經既有 editor IPC 儲存 MCP 更新後的 Skill，核對名稱可回讀。另一案例驗證巢狀附屬檔的寫入、刪除及投影拒絕編輯。Unit 測試涵蓋備份 payload 驗證、清單內 fence 與 fence 後的 TODO、無警告的回覆形狀、權限分類與序列化寫入時的鎖定檢查。

App-tool spec 也核對批次主檔與附屬檔讀取經 Main bridge 回傳有序的成功及錯誤項目，涵蓋保留檔、路徑越界與單讀相容。`shelf-tool-contract.test.ts` 分別透過 Claude SDK 與 HTTP MCP 核對工具 schema、批次轉送與回覆。`app-tool.test.ts` 核對 Main 參數檢查、UTF-8 JSON 大小邊界，以及略過大項目後繼續讀取。

`npm run test:agent-deploy-ssh` 在 Debian 容器以登入 agent 的非 root 帳號驗證 dispatcher 與 direct，也檢查投影的直接寫入、暫存檔與 rename、app-level 附屬檔更新、直接執行腳本，以及停用後移除。Provider 使用 fixture。這些檢查的權限證據限於測試的檔案系統與使用者身分。原生 Windows、WSL 掛載模式與其他遠端檔案系統需各自驗證。


Agent Profiles 的單元測試核對設定遷移、明確空清單、穩定 ID 合併、重名衝突、角色選擇與授權撤回。`e2e/project-edit-consistency.spec.ts` 核對共用 provider 清單、兩個角色開關、TabBar 選單以及 Connect 保留受限的啟動分頁與 session ID。`e2e/worktree-manual-create.spec.ts` 核對對話框過濾和 main 拒絕受限 provider 的預填查詢、snapshot 與 Git 操作。Detached Project Window spec 核對修改 parent 設定後更新已開啟的 child 選單。`e2e/worktree-settings-layout.spec.ts` 保存 Catppuccin Mocha 1000×900 的收合和展開畫面。Project Edit 與 TabBar 的同尺寸截圖由 Project Edit consistency spec 保存。

## Renderer stores 與記憶體發布

[TerminalView 單元測試](../src/renderer/components/TerminalView.test.ts) 以 xterm 替身和假計時器核對游標閃爍、WebGL 啟用與釋放、context loss 重試取消、PTY 訂閱的分頁派送與清理，以及背景分頁套用設定時略過 fit。[Terminal Search E2E](../e2e/terminal-search.spec.ts) 在 Electron 切換兩個分頁，核對背景分頁釋放 WebGL、暫停游標閃爍，並在切回時恢復渲染與焦點。

[訂閱隔離測試](../src/renderer/store-subscriptions.test.ts) 核對四個 leaf store 的更新皆不通知全域 store。[記憶體 runtime 測試](../src/main/process-memory-manager.test.ts) 用假計時器核對每五分鐘的診斷取樣，以及停用、啟用、立即發布與再次停用。[記憶體 IPC 測試](../src/main/ipc/process-memory.test.ts) 核對停用時不派送與不提供 hydration 摘要。[Shell layout E2E](../e2e/shell-layout.spec.ts) 經 Electron 設定 IPC 核對即時顯示、停用後隱藏及重載後的摘要 hydration。Updater、Agent init gate、Sidebar connected filter 與 Features spec 涵蓋更新提示、重連、側欄及 Terminal。


`e2e/detached-project-window.spec.ts` 的 detached Quick Note 案例使用隔離 Project 驗證同視窗建立與讀取筆記，並拒絕對另一 root 發送 Notes 或 Agent Board IPC。`src/main/ipc/notes.test.ts` 涵蓋所有 Notes／Board channels 的合法 Main／detached top frame、非 owner、iframe、未知 Project，以及 root 通知收件者在視窗交接時的範圍。

## 文字欄位與頁內搜尋焦點

[Agent flows E2E](../e2e/agent-flows.spec.ts) 在 Catppuccin Mocha 以搜尋快捷鍵聚焦空白搜尋框，核對沒有 outline，再找出對話文字。[Terminal Search E2E](../e2e/terminal-search.spec.ts) 核對共用搜尋框取得焦點且沒有 outline，以及搜尋與關閉回焦。[MCP E2E](../e2e/mcp.spec.ts) 以 Tab 和 Shift+Tab 核對啟用焦點環的表單中，名稱欄位與環境變數文字區各有 2px 外框。Playwright 保存兩個空白搜尋框與 MCP 環境變數欄位聚焦的 Electron 畫面。

[Notes E2E](../e2e/notes.spec.ts) 核對鍵盤巡覽時省略 `type` 的標題欄位沒有 outline，且完成狀態 checkbox 保留焦點環。[Features E2E](../e2e/features.spec.ts) 核對 Settings 的 Theme 下拉選單保留焦點環，Max Tabs 數字欄位保留焦點邊框。

Notes 與 Skills E2E 在 Tokyo Night 核對 Markdown 表格的主題邊框、表頭底色與內距、280px 欄寬的表格內捲動，以及切回編輯時的 Markdown 原文。Playwright 保存 Notes 558px、280px 及 Skills 的 Electron 預覽截圖。Agent flows 的 Markdown code blocks 案例核對 Agent Reply 的同一組表格樣式與原有 table 排版。

## Search Everywhere

`e2e/search-everywhere.spec.ts` 的配色案例在 Electron 套用八款 renderer 主題 token，從計算樣式合成文字、背景和指示條，核對 Search Everywhere 的選取、移入、搜尋命中與範圍分頁，以及 Command Picker 的鍵盤與滑鼠選取、指令篩選、執行與 Escape。Playwright output 保存配對色與對比度 JSON，以及 Latte、Dracula 和 Nord 的兩個產品面板截圖。

`npm run test:e2e -- e2e/search-everywhere.spec.ts --workers=1` checks Escape cancellation after deferred renderer focus effects have run. The spec explicitly focuses each origin before opening Search Everywhere. It checks Terminal focus and subsequent shell output from keyboard input, the Agent composer's draft and selected range with and without a visible split Terminal, and persistent footer button focus after the standard search shortcut and a click on Search Everywhere. The macOS Edit menu case also checks that Escape returns focus to the original renderer control in both windows.

The Search Everywhere spec checks that an exact project name ranks above worktrees matching by subtitle, that arrow navigation leaves the `Current` badge on the active destination, and that whitespace and clearing restore the same Recent results. It saves `current-search-result.png` with the worktree selected and the badge on the active project. The macOS Edit menu case checks `Window` and `Current` in the detached renderer and the main window's placeholder.

`npm run test:e2e -- e2e/search-everywhere.spec.ts e2e/features.spec.ts e2e/sidebar-project-label.spec.ts e2e/sidebar-connected-filter.spec.ts e2e/detached-project-window.spec.ts e2e/workspace-controls.spec.ts e2e/web-tab.spec.ts` exercises the modal, shortcut recording, scope switching, fuzzy highlights, recent destinations, composition handling and bidirectional cross-window navigation. The Search Everywhere spec selects a disconnected project hidden by the Sidebar filter, checks that the Connect button has focus and there are no active project tabs, then connects with a separate Enter. It also checks selection of a disconnected main-window project from a detached window and saves Recent and filtered screenshots for Catppuccin Mocha and Latte. Window focus is asserted in the main-process test with a mocked Electron window. OS foreground behavior requires a native-focus run.

On macOS the Search Everywhere spec invokes the installed Edit menu callback and checks the overlay in the focused main or detached renderer and the main-window fallback. The background fixture stubs Electron's focus query for these cases. The feature spec checks that the Sidebar header omits the Search Everywhere button.

The Search Everywhere spec clicks both window buttons, verifies focus in the invoking window, and jumps to tabs in the other window. It also opens the main overlay with the Sidebar hidden and the shortcut cleared, checks default and reassigned shortcut tooltips, and saves `main-search-bottom-bar.png` and `detached-search-toolbar.png`. The footer group and workspace control specs check button order and focus. The shell layout spec verifies that the footer fits with memory and download progress enabled at narrow native widths and saves `narrow-search-bottom-bar.png`.

The Search Everywhere unit tests cover fuzzy scoring, scoped runtime reports, stable destination IDs, stale jumps, focus after confirmation, activation without a connection request, and cancellation of outdated provider responses. The menu template unit test checks placement, callback invocation and the absence of an accelerator.

Search provider unit tests check compound token order, whitespace, missing tokens, single-token scoring, alias matches, Unicode highlight unions and Agent subtitle deduplication. The IPC unit test checks that Agent metadata reaches snapshots from main and detached owners. The Electron spec searches for a renamed Agent by project, provider and tab name, checks title and subtitle marks, saves `compound-agent-search.png` and confirms navigation to that live tab.

Settings bootstrap tests cover the shortcut default, versioned and unversioned settings, conflicts, custom bindings, and explicit clearing. The Search Everywhere spec captures `settings-search-shortcut.png` and checks recording and clearing through Shortcuts. The Web Tab spec sends keyboard events to a focused guest and checks that the standard shortcut opens the overlay and bare Shift taps leave it closed.

The recents store unit tests cover atomic file round-trips, independent project and tab limits, debouncing, immediate flush, canonical project filtering and removal, and empty fallback for missing or invalid files. The Search Everywhere spec quits Electron and relaunches the same isolated profile, then checks the order of the restored project options and the absence of old runtime tab IDs.


## Provider 停止後恢復

`npm run test:e2e -- e2e/codex-provider-flow.spec.ts e2e/agent-flows.spec.ts e2e/attention-queue.spec.ts e2e/agent-delegation.spec.ts` 涵蓋 Electron 的停止確認、恢復時立即排隊、再次中斷、設定對帳、dispatcher 斷線及 worker 派工失敗。Fake provider 以檔案 gate 控制中斷與恢復先後。各 provider unit test 以 native protocol fixture 驗證恢復邊界，真實帳號憑證與 provider CLI 行為需用對應環境驗證。

`e2e/agent-init-gate.spec.ts` 驗證 dispatcher 終止後的重連。`e2e/antigravity-provider.spec.ts` 使用 ACP fixture 驗證停止確認與停止後設定，`e2e/performance-metrics.spec.ts` 驗證 idle teardown 與喚醒過程的 lifecycle 記錄。

### 工作 Note 整合驗證

`npm run test:e2e -- e2e/worktree-manual-create.spec.ts e2e/agent-delegation.spec.ts e2e/notes.spec.ts e2e/notes-trash.spec.ts` 驗證實際 Electron renderer、Main IPC 與 app-tool。使用隔離 Git 工作樹、Notes root 與 fake provider。Worktree spec 驗證 root Work Note 與參考 Notes 選取、指派互斥、收回再派與過期指派拒絕。Finish／Abandon specs 使用實際隔離 checkout 核對舊附檔保護、Only merge、明確放棄及 Remove Project。用合成 Note 與圖片比對 child 關閉並重啟後的 root 資料。Finish spec 暫停 Agent 關閉確認後加入乾淨的新提交，驗證 Finish／Abandon 保留 checkout 與新 tip。它也保留 Remove Project 的舊目錄警示畫面。Main unit 用真實 Git 在條件式 ref 刪除前改動 tip。設定 `SHELF_WORKTREE_DOCKER_IMAGE` 時，舊目錄 unit 使用隔離 DockerConnector 核對附檔與無法讀取的盤點。Autopilot spec 覆蓋追加、退回續派、過期提交、同 Worker 多份工作及參考、重新啟動、指派驗收和離線收回。驗收復原 E2E 以測試資料重建 Done 已寫入且解除仍未完成的持久狀態，再走實際 IPC 重試。Main unit 則各自在寫入意圖、Markdown 與解除的失敗點注入錯誤。受測版本的 UI 截圖由 Playwright 保存。

The Work Note round acceptance regression in `e2e/agent-delegation.spec.ts` holds the fake provider after report submission. It checks real IPC and app-tool rejection during that round, compares both acceptance controls at 280px, and waits for automatic re-enablement. A second Note on the same Worker can run independently. The test holds a native confirmation across a newer round of the same Note, then checks that the old work ID is rejected after the newer round settles.

## Agent 睡眠與喚醒診斷

`npm run test:e2e -- e2e/agent-wake-diagnostics.spec.ts` 透過 Electron main 的 `powerMonitor` 模擬 suspend／resume。預設 dispatcher 執行隔離 profile 裡的兩個 fake-provider View，檢查實際 log 的 30／60 秒取樣、開始有進度的回合與安靜回合、手動 Stop 和後續獨立送出。輸出目錄保留去識別化 tag 行，供時間序和隱私對照。

`src/main/agent/wake-diagnostics.test.ts` 用假時鐘檢查未配對的 resume、重複週期、View 消失或重建、取樣取消、Worker 識別與有限的進度紀錄。驗證使用合成資料，真實 OS 睡眠交付及真實 provider／遠端主機行為需由實際重現觀測。
