---
type: context
title: Storage
related:
  - contracts/persistence-formats
  - context/projects
---

# Storage

> Per-project 檔案產物統一收在 `projects/<id>/`，Notes 附圖與各筆記一同保存。

## storage#1 — Per-project storage 統一在 `<userData>/projects/<id>/`  ·  [Decision]

**Decision**：以 Project 為單位的檔案產物（既有 Markdown 筆記、筆記附件等）放在 `<userData>/projects/<projectId>/`。共用 Notes 及 Project Board 由 root Project 保存。Project cleanup 清理經授權移除的 Project 私有目錄與舊紀錄。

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

## storage#2 — Notes 每筆保存獨立圖片附件  ·  [Decision]

每筆 Note 保存自己的圖片檔名與位元組。編輯器以 `projectId`、`noteId` 和檔名向 Main 讀取。Quick Note 在 renderer 保留未提交的圖片，建立時一次發布 Note 和附件。解除引用後保留已保存圖片，讓後續內容編輯或 Trash 還原可以保有附件。舊的 Project 共用圖片只供匯入讀取與 Project 清理。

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

Main serializes cutover and live Notes operations by root. The root service imports from legacy sources on first access and before a child is removed. Active Notes IPC and MCP mutations write through the root service. Legacy writes and legacy image GC have no production caller. Incomplete imports leave their sources in place and block access to the affected root. Once the root cutover marker is committed, Main never scans that root's sources again, including after a Note leaves the active list.

Before child deletion or scan reconciliation commits Project config, Main completes the cutover using the still-intact canonical ancestry and stages local cleanup intents. For whole-root removal, Main checks the complete authorized group and stages cleanup without importing data scheduled for deletion. Post-commit storage cleanup runs in the same root service queue. Startup replays intents only for IDs missing from a loaded, persisted Project configuration. A live ID indicates that cleanup cannot proceed. An orphan with missing ancestry can be cleaned only after checking that its Notes, images, Trash and legacy Project Board records are empty. Main checks this again when executing its persisted cleanup intent. An orphan with data retains its registration and sources. The intents cover local record and Project storage cleanup. Existing Agent history recovery owns its separate durable state. Target terminal cleanup still runs through the existing Project cleanup adapter.

The cutover is designed for one Main process per profile. A previously running build that still writes legacy data must exit before the upgraded profile is opened.

## storage#8 — Trash shares the root Notes queue · [Decision]

Main serializes Trash, ordinary Notes, migration, retention and Project cleanup through the same root service queue. The repository also serializes its directory operations. Retention only visits roots with a committed cutover marker. Moving a folder and recording its trash timestamp happen in the same rename. The source and attachment bytes, including unlinked images, move together. A restore advances the revision so a previously confirmed purge cannot delete a later Trash incarnation. Import retries inspect Trash for the original receipt before publishing.

The Main timer visits current root Projects and skips entries with uncertain ages. It compares the current session's retention days with the validated disk policy before each eligible deletion. A mismatch, a missing file after Main has observed or saved it, or an invalid configuration pauses expiry. The retained corrupt Config backup keeps absent policies paused on subsequent launches. The assignment checkpoint runs within the repository mutation queue. MCP authorization uses the current View binding, its persisted role and live delegation state. User confirmation happens outside the queue, followed by a queued revision check. See [the Trash contract](../contracts/persistence-formats.md#root-project-notes-trash).
