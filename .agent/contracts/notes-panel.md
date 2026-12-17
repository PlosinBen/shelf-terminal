---
type: contract
title: Notes panel
related:
  - contracts/ipc-channels
  - contracts/persistence-formats
  - contracts/ui-styles
---

# Notes panel

[NotesView](../../src/renderer/components/NotesView.tsx) owns project selection, filters, editor navigation and the legacy App read-only entry. The compatibility adapter shows legacy project Board records in the project list as read-only until the root Notes service supplies their migrated records. Legacy App actions apply only to a record returned with App scope. Copy Markdown places the body on the clipboard for reuse in a new note. The list and its subviews use native Tab navigation. The editor uses the workspace field cycle.

## Data and entry points

- [NotesData](../../src/renderer/components/notes-data.ts) is the renderer boundary. It passes the selected project ID and the note ID to the data service. The service resolves root ownership and authorizes the request. A list supplies summary data without the full body. The root service supplies a bounded excerpt from the same list request. The renderer shows the stored Agent View name when it can resolve the original View. Its fallback is User or Agent with a separate source project label. The editor loads the selected record separately.
- Change notifications refresh summaries and flag new IDs. An open editor retains its draft and base revision. Save, Done, Preview, Trash and panel exit share one write slot. Opening and leaving an existing note keeps its title and revision when the draft has no edits. Newly created notes derive a title from their draft. A revision conflict preserves the draft for copying or explicit reload. If the note disappears while saving, the editor allows copying the draft and leaving after explicit discard confirmation. The editor stays bound to its project during workspace navigation.
- The adapter supplies individual Trash and blank-draft discard operations when their service is available. The editor flushes the latest draft and pending image writes before individual Trash and sends the resulting revision. The Done filter can send a batch to Trash when the adapter implements `moveBatchToTrash`. It confirms the count and passes a snapshot of the visible Done IDs with their expected revisions. The legacy adapter retains single-note confirmation for unversioned records.
- Trash and import subviews own their own reads and writes. Notes passes `projectId`, `onClose` and `onChanged` to both, plus `mode` for import. Notes renders the Trash and import entry points when the components are provided. The Trash subview owns its Trash heading and Back control within the Notes shell. New offers Import local files on every project and Import remote files on remote project connections.

## Attachments

The editor loads images through the note-scoped reader and displays their Blob URLs. The shared Markdown renderer leaves image URLs inert. Versioned edits use `./images/<filename>` references. Removing the final reference updates the attachment list. File retention belongs to the note service. The compatibility reader uses project-scoped images for existing Quick Notes and unversioned notes.
