---
type: context
title: Storage
related:
  - contracts/persistence-formats
  - context/pm-agent
  - context/projects
---

# Storage

> Per-project 檔案產物統一收在 `projects/<id>/`，Notes 圖片走 file storage + auto-GC。

## storage#1 — Per-project storage 統一在 `<userData>/projects/<id>/`  ·  [Decision]

**Decision**：以 Project 為單位的檔案產物（PM note、既有 Markdown 筆記、筆記附件等）放在 `<userData>/projects/<projectId>/`。共用紀錄使用 App 內唯一短 ID，因此新 Notes 和 Agent Board 由同一個 App 層 repository 保存。Project cleanup 同時清理該 Project 的私有紀錄和目錄。

**Reason**：
- 之前 PM note 自己一個 top-level `pm-notes/<id>.md` 目錄，且 project 移除時根本沒清——orphan 檔案累積
- 新功能（Notes, 之後可能有更多）每個都自選位置 = 每加一個就要記得改 removeProject 邏輯，必然會漏
- 改成統一目錄後，新加 per-project feature 只要寫進 `projectDir(id)`，移除是免費的
- ProjectId 不會跨 instance 共用，加上層 `projects/` 資料夾不會跟 sessionId-keyed 的東西（agent context）混

**Mechanism**：
- `src/main/project-storage.ts` 提供 `projectDir(id)` / `ensureProjectDir(id)` / `removeProjectStorage(id)`
- `src/main/migrations/migrate-pm-notes.ts` 啟動時 idempotent 搬家：copy → verify → unlink，partial run 安全 resume
- Main project repository 在 config delete durable commit 後呼叫 project-level cleanup；cleanup adapter
  先 teardown sessions 與清理 target history，再嘗試清理私有紀錄與 removeProjectStorage(id)；失敗回報
  pending，供 caller 透過 retryCleanup(id) 重試。

**Out of scope**：
- Agent context（`~/.shelf/agent-context/{sessionId}.json`）跟 IndexedDB agent UI history 是 sessionId-keyed 不是 projectId-keyed，多 session 共用一個 project，硬塞進來反而扭曲關係——維持現狀
- App-global 檔案（settings、pm-history、pm-global-note、ssh-servers、logs）不要動

**Do not change casually because**：
- 不要在新 per-project feature 自己 `<userData>/foo-<id>.md`，直接用 `projectDir(id)`
- 不要從 IPC handler 或 renderer 另起 cleanup 路徑；Main project repository 的 post-commit cleanup
  是單一入口，且 config commit 與 cleanup failure 必須維持可區分

## storage#2 — Notes 走 file storage + auto-GC，不用 base64 inline  ·  [Decision]

**Decision**：使用者貼進 Notes 的圖片存成獨立檔案（`projects/<id>/images/<uuid>.<ext>`），紀錄只保存附件檔名。Renderer 透過 `notes.readImage(projectId, filename)` 取得 bytes，並在 `NoteImage` 建立及回收 Blob URL。

**Reason**：附件獨立存放能保持筆記本文精簡。Main 透過共用圖片讀取入口處理儲存路徑。

**Mechanism**：Notes 更新或刪除後，`garbageCollectImages` 從 repository 查閱該 Project 的使用者紀錄，包括既有 Markdown 筆記，刪除未被引用的圖片。掃描失敗時停止 GC，避免把讀不到的引用當成不存在。Renderer 貼圖先經 `notes:save-image` 儲存，隨後把檔名寫入筆記。

## storage#3 — Projects 與 Record 共用 VersionedFile · [Decision]

**Decision**：由 `src/main/storage/versioned-file.ts` 統一讀取錯誤分類、JSON 版本封套與原子寫入。Projects 與 Record 各自提供 codec，驗證資料並在記憶體中轉換舊格式。各 repository 繼續管理領域規則與寫入時機。

**Mechanism**：

- Projects 載入後保留供備份使用的去密碼來源文件。清空非空集合時由 persistence 層備份來源，再寫入空集合。
- Record 以硬連結原子建立新檔。目標已存在時由 repository 換 ID 重試。更新使用 rename，舊 Markdown 筆記則沿用既有 codec 和原檔格式。
- VersionedFile 的讀取不會修改磁碟。成功寫入時才發布目前版本。完整格式見 [persistence-formats](../contracts/persistence-formats.md#versioned-json-files)。
