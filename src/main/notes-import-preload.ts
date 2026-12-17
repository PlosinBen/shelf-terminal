import { NOTES_IMPORT_IPC, type NotesImportApi } from '@shared/notes-import';

export function createNotesImportApi(ipcRenderer: Pick<typeof import('electron').ipcRenderer, 'invoke'>): NotesImportApi {
  return {
    start: (projectId, mode) => ipcRenderer.invoke(NOTES_IMPORT_IPC.start, projectId, mode),
    browse: (projectId, sessionId, folderId) => ipcRenderer.invoke(NOTES_IMPORT_IPC.browse, projectId, sessionId, folderId),
    commit: (projectId, sessionId, ids) => ipcRenderer.invoke(NOTES_IMPORT_IPC.commit, projectId, sessionId, ids),
    close: (projectId, sessionId) => ipcRenderer.invoke(NOTES_IMPORT_IPC.close, projectId, sessionId),
  };
}
