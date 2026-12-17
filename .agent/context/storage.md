---
type: context
title: Storage
related:
  - contracts/persistence-formats
  - context/projects
---

# Storage

> Per-project 檔案產物統一收在 `projects/<id>/`，Notes 圖片走 file storage + auto-GC。

## storage#1 — Per-project storage 統一在 `<userData>/projects/<id>/`  ·  [Decision]

**Decision**：以 Project 為單位的檔案產物（既有 Markdown 筆記、筆記附件等）放在 `<userData>/projects/<projectId>/`。共用紀錄使用 App 內唯一短 ID，因此新 Notes 和 Agent Board 由同一個 App 層 repository 保存。Project cleanup 同時清理該 Project 的私有紀錄和目錄。

**Reason**：
- 新功能（Notes, 之後可能有更多）每個都自選位置 = 每加一個就要記得改 removeProject 邏輯，必然會漏
- 改成統一目錄後，新加 per-project feature 只要寫進 `projectDir(id)`，移除是免費的
- ProjectId 不會跨 instance 共用，加上層 `projects/` 資料夾不會跟 sessionId-keyed 的東西（agent context）混

**Mechanism**：
- `src/main/project-storage.ts` 提供 `projectDir(id)` / `ensureProjectDir(id)` / `removeProjectStorage(id)`
- Main project repository 在 config delete durable commit 後呼叫 project-level cleanup；cleanup adapter
  先 teardown sessions 與清理 target history，再嘗試清理 SQLite Agent history、私有紀錄與 removeProjectStorage(id)；失敗回報
  pending，供 caller 透過 retryCleanup(id) 重試。

**Out of scope**：
- Agent context（`~/.shelf/agent-context/{sessionId}.json`）跟 SQLite agent UI history 是 sessionId-keyed 不是 projectId-keyed，多 session 共用一個 project，硬塞進來反而扭曲關係——維持現狀
- App-global 檔案（settings、ssh-servers、logs）不要動

**Do not change casually because**：
- 不要在新 per-project feature 自己 `<userData>/foo-<id>.md`，直接用 `projectDir(id)`
- 不要從 IPC handler 或 renderer 另起 cleanup 路徑；Main project repository 的 post-commit cleanup
  是單一入口，且 config commit 與 cleanup failure 必須維持可區分

## storage#2 — Notes 走 file storage + auto-GC，不用 base64 inline  ·  [Decision]

**Decision**：使用者貼進 Notes 的圖片存成獨立檔案（`projects/<id>/images/<uuid>.<ext>`），紀錄只保存附件檔名。Renderer 透過 `notes.readImage(projectId, filename)` 取得 bytes，並在 `NoteImage` 建立及回收 Blob URL。

**Reason**：附件獨立存放能保持筆記本文精簡。Main 透過共用圖片讀取入口處理儲存路徑。

**Mechanism**：Notes 更新或刪除後，`garbageCollectImages` 從 repository 查閱該 Project 的使用者紀錄，包括既有 Markdown 筆記，刪除未被引用的圖片。掃描失敗時停止 GC，避免把讀不到的引用當成不存在。Renderer 貼圖先經 `notes:save-image` 儲存，隨後把檔名寫入筆記。

## storage#3 — Shelf JSON stores 共用 VersionedFile · [Decision]

**Decision**：由 `src/main/storage/versioned-file.ts` 統一讀取錯誤分類、JSON 版本封套與原子寫入。各 store 提供 codec，在記憶體中驗證資料並轉換舊格式。各 store 管理領域規則與寫入時機。

**Mechanism**：

- Projects 載入後保留供備份使用的去密碼來源文件。清空非空集合時由 persistence 層備份來源，再寫入空集合。
- Record 以硬連結原子建立新檔。目標已存在時由 repository 換 ID 重試。更新使用 rename，舊 Markdown 筆記則沿用既有 codec 和原檔格式。
- Autopilot、Web grants、Backup binding 與 Backup intent 使用同步原子替換。呼叫端在寫入成功後才繼續處理，Autopilot 也在這時才發布新的權限與任務狀態。
- VersionedFile 的讀取不會修改磁碟。成功寫入時才發布目前版本。完整格式見 [persistence-formats](../contracts/persistence-formats.md#versioned-json-files)。

## storage#4 — Agent UI history 由 main 管理 SQLite  ·  [Decision]

Renderer 依 `agentHistorySaveThrottleMs` 批次傳送 dirty snapshots，main 依 session/message ID 交易式 upsert。正常退出先等待 renderer flush 確認，再於 `will-quit` 關閉資料庫。共用 SQLite helper 管理 WAL 和 `user_version`。

舊 Chromium profile 的資料由主視窗讀取。SQLite 每批提交後才能繼續讀下一批，重試可跳過已經寫入的 message ID。完整匯入後提交遷移標記，接著關閉並刪除舊資料庫。資料格式與 Project 清理復原見 [persistence formats](../contracts/persistence-formats.md#userdata-agent-historysqlite--shelf-ui-history)。

## storage#5 — Local Performance Metrics use a dedicated SQLite database · [Decision]

**Decision**. Main stores timing, outcome, and memory aggregates in a separate WAL database under the active user-data profile. Startup prunes records older than 180 days. Reset Metrics deletes all three metric categories in one transaction and discards records from turns already running when the reset commits.

**Reason**. Performance comparisons need independent retention and reset. The separate database keeps telemetry writes outside the conversation history transaction stream.

**Privacy**. The persisted dimensions are provider, bundled runtime version, model and effort identifiers, connection type, role, and app version. Records carry durations, counts, fixed outcome categories, and provider-level memory totals. Prompts, response content, project names, paths, credentials, and environment variables stay outside the metrics data path. See [the metrics schema](../contracts/persistence-formats.md#userdata-metricssqlite--performance-metrics).

## storage#6 — Search Everywhere recents persist stable project IDs · [Decision]

Main loads project recents after the canonical repository is ready and prunes removed IDs after the canonical project save succeeds. Runtime tab IDs expire with the process. The store debounces project order changes for 300 ms and flushes pending changes synchronously during shutdown. Atomic replacement keeps a partially written list from becoming visible. Read or write failures log warnings and leave Search Everywhere available. See [the recents format](../contracts/persistence-formats.md#userdata-search-recentsjson).

## storage#7 — Legacy Project records migrate by root · [Decision]

Root IDs are storage owners. The record's source Project remains its creator even after a worktree is removed. Main resolves ancestry from its canonical Project snapshot. Request authorization belongs to the caller. See the [legacy import contract](../contracts/persistence-formats.md#legacy-project-record-import).

The opt-in cleanup adapter captures Project identities before config deletion. Before removing child storage it checks the root still exists, confirms migration for the captured root group, and checks the root again. If storage removal fails, the next attempt reruns migration because the remaining sources may have changed. Missing identity, broken ancestry or failed import leave storage cleanup pending while independent terminal and history cleanup can proceed. An isolated integration test connects the adapter to the Markdown repository and exercises the normal Project delete and retry paths. The current app still uses its existing record repository for Notes, IPC and MCP.

Before enabling migration in the app:

- Coordinate legacy record and image writes, image GC, migration, and child cleanup per root. The Markdown repository's write queue only serializes destination writes. A source can otherwise change after validation or while its attachments are copied.
- Define whole-root deletion for the full removal group. Child-only cleanup requires a live root, while deleting the root removes that identity and can remove the destination. Whole-root removal needs an explicit group policy before any root storage is removed.
- Persist sufficient trusted ancestry and pending-cleanup state, or provide a safe recovery path. Capture and pending cleanup are currently in memory. A restart after the Project config deletion can leave the child source on disk without recoverable ownership.

## storage#8 — Trash shares the root Notes queue · [Decision]

Trash, updates, attachments and import retries resolve a single repository queue keyed by the canonical user-data location and root ID. Moving a folder and recording its trash timestamp happen in the same rename. The source and attachment bytes, including unlinked images, move together. A restore advances the revision so a previously confirmed purge cannot delete a later Trash incarnation. Import retries inspect Trash for the original receipt before publishing.

The Main timer visits current root Projects and skips entries with uncertain ages. It compares the current session's retention days with the validated disk policy before each eligible deletion. A mismatch, a missing file after Main has observed or saved it, or an invalid configuration pauses expiry. The retained corrupt Config backup keeps absent policies paused on subsequent launches. The assignment checkpoint runs within the repository mutation queue. MCP authorization uses the current View binding, its persisted role and live delegation state. User confirmation happens outside the queue, followed by a queued revision check. See [the Trash contract](../contracts/persistence-formats.md#root-project-notes-trash).
