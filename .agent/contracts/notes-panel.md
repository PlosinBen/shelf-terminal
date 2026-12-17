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

- [NotesData](../../src/renderer/components/notes-data.ts) is the renderer boundary. It passes the selected project ID and the note ID to the data service. The service resolves root ownership and authorizes the request. A list supplies summary data without the full body and can include a short excerpt. The editor loads the selected record separately.
- Change notifications refresh summaries and flag new IDs. An open editor retains its draft and base revision. Save, Done, Preview and panel exit share one write slot. A revision conflict stops further writes from that editor until the user explicitly reloads the latest revision. The editor stays bound to its project during workspace navigation.
- The adapter supplies individual Trash and blank-draft discard operations when their service is available. They receive the editor's current revision. The legacy adapter retains single-note confirmation for unversioned records. The old unconditional batch deletion has no panel entry.
- Trash and import subviews own their own reads and writes. Notes passes `projectId`, `onClose` and `onChanged` to both, plus `mode` for import. Notes renders the Trash and import entry points when the components are provided.

## Attachments

The editor loads images through the note-scoped reader and displays their Blob URLs. The shared Markdown renderer leaves image URLs inert. Versioned edits use `./images/<filename>` references. Removing the final reference updates the attachment list. File retention belongs to the note service. The compatibility reader uses project-scoped images for existing Quick Notes and unversioned notes.
