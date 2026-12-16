---
type: context
title: Settings & Config
related:
  - contracts/persistence-formats
  - context/keybindings-shell
  - context/storage
---

# Settings & Config

> userData 隔離、settings/keybindings merge、開窗前 bootstrap 載 config，以及 DEFAULT_SETTINGS 該放哪。

Settings → General → Appearance 共用一份本機字型清單（`queryLocalFonts()`）。Interface Font 寫入 `interfaceFontFamily`，套用到 Shelf 介面與對話正文。Monospace Font 沿用 `fontFamily`，供 Terminal、程式碼、Diff 與日誌使用。兩者都支援自訂 CSS font stack。

## settings-config#1 — userData 隔離靠 Electron 內建訊號  ·  [Decision]

**Decision**：`src/main/user-data-path.ts` 的 `applyUserDataIsolation()` 在 `index.ts` top-level 呼叫一次（idempotent guard）。判斷邏輯：
- `app.isPackaged === true` → packaged 安裝版 → 保留 OS-default 路徑（prod）
- `app.commandLine.hasSwitch('user-data-dir')` → E2E tempdir 自己指定 → 不動
- `SHELF_DEV_USER_DATA_DIR` 指向絕對路徑 → unpackaged dev 啟動使用獨立資料目錄
- 其他（dev、`npx electron .`、`npm run pack`）→ OS-default 路徑加 `-dev` 後綴

E2E 測試在 `e2e/helpers.ts` 每個 worker `mkdtempSync` 一個 tempdir，啟動帶 `--user-data-dir=<tempdir>`，結束 `rm -rf`。**NODE_ENV 不參與 userData 決策**。

**Reason**：舊版靠 `NODE_ENV` 當 gate，本地 `npx electron .` / `npm run pack` 沒帶就寫進正式 userData（`projects.json` 遺失事件）。`app.isPackaged` 是 Electron 原生訊號，packaged runtime 直接讀，不需要 build-time inline。Safe-by-default：任何 unpackaged 啟動都自動掛 `-dev`。

**Do not change because**：
- 把 gate 換回 `NODE_ENV` → 回到舊版 bug。
- 把 fallback 拿掉變成「isPackaged 以外都寫 OS-default」→ safe-by-default 失效。
- 把 `applyUserDataIsolation()` 搬進 `whenReady` → 晚於 Electron 內部初始化（Cookies、Cache），部分資料寫錯路徑。
- E2E 改回 `NODE_ENV=test` 推算路徑 → worker 無法併行、會刪到 dev userData。

**Related**：`src/main/user-data-path.ts`、`src/main/index.ts`、`e2e/helpers.ts`。

## settings-config#2 — Settings Shallow Merge with Defaults + Deep Merge Keybindings  ·  [Decision]

**Decision**：`loadSettings()` 用 `{ ...DEFAULT_SETTINGS, ...saved }` merge，新增 setting key 時舊的 settings.json 自動補預設值。`keybindings` 額外做 deep merge（`{ ...DEFAULT_KEYBINDINGS, ...saved.keybindings }`），確保新增的快捷鍵不會被舊設定覆蓋掉。

Search Everywhere 缺少設定或仍使用舊的 `double-shift` 值時，載入改用 `mod+shift+f`。若其他動作已指派該組合，Search Everywhere 留空。明確停用與自訂組合依原值載入。版本化與未版本化的設定共用此載入流程，遷移後的值在下一次儲存設定時才落盤。

**Reason**：向前相容。用戶升級版本後不需要手動加新欄位。keybindings 是巢狀物件，shallow merge 會讓舊存檔整個覆蓋 defaults，導致新快捷鍵消失。

Settings 以 `VersionedFile` 讀取 v1 envelope 與無版號舊檔。舊 PM Agent 與 Telegram 設定、快捷鍵和模型目錄項目在載入時排除，首度儲存才原子替換舊檔。主程序依序合併與寫入同時提交的草稿，成功後更新記憶體並廣播。未知版號保留原檔並停止啟動，損壞檔依使用者確認先備份。格式見 [persistence-formats](../contracts/persistence-formats.md#userdatasettingsjson)。

**Do not change because**：如果直接讀 saved 不 merge，舊版 settings.json 缺少新欄位會 crash。如果 keybindings 不 deep merge，每次新增快捷鍵都要手動刪 settings.json 才能生效。

## settings-config#3 — Bootstrap 在開窗前先載入 config，失敗時 blocking dialog  ·  [Decision]

**Decision**：`app.whenReady()` 裡先呼叫 `bootstrap()` 同步建立 ready project repository 並載入 settings，再 `createWindow()`。Project persistence 會區分 decode/parse/schema/format 與 read/permission failures；bootstrap 對無法載入的 project document 跳 blocking `dialog.showMessageBoxSync`：format/schema 類錯誤提供「Quit / Backup & Continue」，read/permission 只給 Quit。Continue 只有在原檔成功移到 `.corrupt.*` 後才建立 empty repository。

**Reason**：
- 過去 config 損毀時 silent 退回 default，使用者不會意識到自己的 project 列表「不見了」直到下次儲存覆寫。
- Sync dialog 在 ready 階段是少數能 block 的時機；window 都還沒開，renderer 不可能讀到未初始化 repository。
- E2E 測試用 `SHELF_BOOTSTRAP_DIALOG_RESPONSE=quit|continue` env 變數 mock dialog 回應，避免測試卡在 native 對話框。

**Do not change because**：把 dialog 推到 createWindow 之後 / 用 async dialog 會讓 renderer 可能在 repository ready 前發 query。Backup 失敗時直接以空集合繼續則可能讓下次儲存覆蓋唯一可復原的損毀原檔。

## settings-config#4 — DEFAULT_SETTINGS 不能放在 types.ts  ·  [Gotcha]

**Symptom**：Renderer 啟動時報 `settings is not defined`，白屏。

**Root cause**：`types.ts` 通常只有 type export，vite 在 production build 時可能對 runtime value export 處理不一致。`DEFAULT_SETTINGS` 放在 `types.ts` 裡，store.ts import 它時在 bundle 中變成 undefined。

**Fix**：Runtime value 獨立放在 `shared/defaults.ts`，type 留在 `types.ts`。

**注意**：搬 runtime value 出 `types.ts` 後，vite build cache 可能因「內容沒變、只是 import source 不同」而不重建，問題依舊 → `rm -rf dist` 強制清除再 build。

## settings-config#5 — Settings 每次開啟持有獨立草稿

Settings 開啟時從主程序讀取最新設定，作為這次編輯的基準。背景設定寫入可繼續進行，面板保留目前分頁、焦點與草稿。Cancel 關閉面板後捨棄草稿，下次開啟重新讀取。

Save 在 renderer 完成路徑驗證後，由主程序比較草稿與開啟時的基準，再把變更套到寫入當下的設定。巢狀欄位逐項比對，例如快捷鍵 action、worker 的 provider／model／effort。同欄衝突採用提交值，清除欄位也算變更。主程序持有設定權威值，能保留驗證期間抵達的背景更新。

## settings-config#6 — Settings 表單驗證

Save 先驗證草稿，再檢查本機路徑並提交。驗證失敗時打開對應分頁、聚焦欄位並顯示修正方式。數值輸入保留清空狀態，只有明確輸入的 0 可通過允許 0 的欄位。數值驗證比對開啟時的基準，使舊版已儲存的值在編輯其他欄位時得以保留。

## settings-config#7 — Local Windows Default Terminal

Settings → General 的 Local Windows Default Terminal 儲存在本機 Settings。主程序在儲存前驗證選項，讀取缺少欄位或值無效的舊檔時採用 Auto。只有之後新開且沒有 Project 覆寫的 Local Windows Terminal 分頁讀取此設定。Config Backup 的可攜內容涵蓋 Skill 與 MCP。
