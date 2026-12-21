---
type: contract
title: Notes panel
related:
  - contracts/ipc-channels
  - contracts/persistence-formats
  - contracts/ui-styles
---

# Notes panel

[NotesView](../../src/renderer/components/NotesView.tsx) owns project selection, filters, editor navigation and the legacy App read-only entry. The project list uses root Notes summaries for both User and Agent records. Migrated Project Board records open in the common editor. Legacy App actions apply only to a record returned with App scope. Copy Markdown places the body on the clipboard for reuse in a new note. The list and its subviews use native Tab navigation. The editor uses the workspace field cycle.

## Data and entry points

- The [Notes IPC](ipc-channels.md#notes-shelfapinotes) takes the selected project ID and note ID. The service resolves root ownership and authorizes the request. A list supplies summary data and a bounded excerpt. The editor loads the selected record separately and shows the stored Agent View name when it can resolve the original View. Its fallback is User or Agent with a separate source project label.
- Root change notifications refresh the Notes list immediately and silently, keeping the current filters. An open editor retains its draft and base revision. Save, Done, Preview, Trash and panel exit share one write slot. Opening and leaving an existing note keeps its title and revision when the draft has no edits. Newly created notes derive a title from their draft. A revision conflict preserves the draft for copying or explicit reload. If the note disappears while saving, the editor allows copying the draft and leaving after explicit discard confirmation. The editor stays bound to its project during workspace navigation.
- The editor flushes the latest draft and pending image writes before individual Trash and passes the resulting revision. A blank new draft goes to Trash at its saved revision. The Done filter confirms the count and the visible selection before sending the snapshot of IDs and expected revisions. After a partial move, the panel shows failures and refreshes the root list.
- Trash and import subviews own their own reads and writes. Notes passes `projectId`, `onClose` and `onChanged` to both, plus `mode` for import. The Trash subview owns its Trash heading and Back control within the Notes shell. A detached Project Window exposes Notes in its toolbar. New offers Import local files on every project and Import remote files on remote project connections.

## Project list

The project list keeps the service's newest-first order and groups visible summaries by local update date. It uses Today and Yesterday for the two most recent dates. Active, Done and All stay in the toolbar. The anchored filter popover contains Source and Type, with an applied count and removable filter chips outside the popover.

Each row shows the stored title and local update time, or the Worker label for an assigned Note. The project rows use a 20px content line with `--space-3` block padding. A fixed status column, single-line truncation and soft group dividers keep narrow lists aligned. Hover and keyboard focus reveal the full title, status, Worker and update time. Returning from a Note restores focus to its row when visible.

## 內頁預覽

既有 Notes 先開啟預覽。完整標題與指派狀態隨正文捲動。來源與更新資訊在標頭 Details。編輯或預覽只影響當前模式。預覽解析文件起首有效的 YAML mapping，對以 Markdown 檔名作為儲存標題的 Note 優先顯示 metadata title 或純文字起首 H1。只有明確為純文字且與預覽標題相同的起首 H1 才去重。含連結、格式或其他 Markdown 語意的標題留在正文，由原有 Markdown renderer 及連結流程處理。標題欄、原始 Markdown 和檔名留在編輯資料及既有儲存契約。 編輯時標題維持單行高度，正文使用剩餘空間。附圖、警示與衝突處理保留在同一個可捲動內頁。

Details 顯示專案 Note 的完整 ID。預覽與編輯的底部操作列都提供 Copy Note ID。複製只寫入純 ID 字串，保留前導零，成功時短暫顯示勾號，失敗時顯示可重試的錯誤。此操作獨立於 Note 儲存與 Agent composer，也適用於空白或有附件的 Note。

## Attachments

The editor loads images through the note-scoped reader and displays their Blob URLs. The shared Markdown renderer leaves image URLs inert. Versioned edits use `./images/<filename>` references. Removing the final reference updates the attachment list. File retention belongs to the note service. Quick Note previews use staged Blobs before submitting attachment bytes with the new note.

## Work Note assignments

The Notes list and editor read the active assignment projection by project. An Assigned work Note stays in Active and shows the Worker label. The editor keeps its ordinary content and image save path. Assigned rows exclude ordinary Done and Trash actions, including Done batch selection. Explicit acceptance waits for the latest draft and image saves before opening the confirmation. It sends the resulting note revision, assignment ID, delegation ID and the work ID captured for confirmation. A reservation for this Note disables acceptance in Notes and Autopilot until settlement. Editing, attachment handling and reclaim remain available during the round. Main checks the current revision, assignment and authorization and applies the transition. A rejected acceptance leaves the editor and its draft available. An acceptance intent offers Retry acceptance in Notes and Worker details. A Done write with a pending intent stays visible under Active until the release succeeds. The retry completes release at the existing revision.

The Notes detail shows the Worker and current status under the reading title and in Details. Details stays available during editing and when the title collapses. The acceptance control exposes its unavailable reason on focus and hover. The Trash menu keeps its unavailable reason beside the action. Unknown round status and acceptance recovery surface an inline message.

Opening an assigned Note from a Worker is scoped to the assignment's root. Notes pins that scope while the detail is open and shows the root project name when the workspace belongs to another root. Switching to another Note uses the same draft and attachment flush as closing Notes. A failed flush leaves the original editor in place. The Worker name under the Note title opens the currently mounted Agent View after confirming the assignment identity again. An unavailable destination shows a warning in the current workspace. See [Worker and Note navigation](agent-delegation.md#worker-and-note-navigation).

The list uses a solid blue dot during an active round and an outlined green dot for an assigned Note with a known, ended round pending review. The latter describes round activity only. An assignment with unavailable round information keeps its Worker label and an empty status mark. Unassigned Active rows also leave the mark empty, and unassigned Done rows show a muted check.

The Worktree dialog uses root Notes and the current assignment projection for its development handoff. The selected Work Note and references carry their IDs and revisions. The dialog rechecks the selected revisions and availability before starting checkout. A late handoff failure keeps the existing worktree and surfaces the failure in the dialog without retrying creation.
## Assignment access in Main

[Root Notes service](../../src/main/records/root-notes-service.ts) accepts trusted Main queries for the active assignment by root and Note ID, the presence of active assignments during whole-root removal, and the round binding for a result. The assignment ID identifies one ownership period across rounds. The provider supplies a new ID after release and reassignment. A reference Note carries no grant.

Main resolves Agent identity and role from the live Project and View. An assigned Parent can send a standalone append with `expectedRevision`. The assigned Worker and the user can edit the Note. An assigned Note stays Active until acceptance, and Trash, permanent deletion and whole-root removal require prior release. Staging attachments uses the live author check. Publishing attachment references uses the versioned update. Assignment, acceptance, submission and Notes writes run under the same root queue. The acceptance intent reserves the Note for its Done write until completion or an explicit reclaim of the still-Active Note. [Work Note assignment](agent-delegation.md#work-note-assignment)

For a bound submission, `submitWithNote` checks the authenticated caller, delegation, round binding, assignment ID and current Note revision before synchronously recording the report inside the root queue. The round query must reject unknown work IDs and an omitted work ID for a bound submission. It returns no binding for a verified legacy submission only. The work snapshot's revision describes dispatch. `workNoteRevision` describes what the Worker last checked before submitting.
