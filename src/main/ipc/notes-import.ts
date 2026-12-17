import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { NOTES_IMPORT_IPC, type NotesImportMode } from '@shared/notes-import';
import { createConnector } from '../connector';
import { getProjectsRepository } from '../projects/repository-provider';
import { createNotesImportSession, type CreateImportedNote } from '../notes-import';
import { remoteImportSource } from '../notes-import-sources';
import { canAccessProjectFrame } from './main-frame';

function requireProject(event: IpcMainInvokeEvent, id: string) {
  if (typeof id !== 'string' || !canAccessProjectFrame(event, id)) {
    throw new Error('Import requires the owning Shelf project window.');
  }
  const project = getProjectsRepository().get(id);
  if (!project) throw new Error('Project is unavailable.');
  return project;
}

export function registerNotesImportHandlers(create: CreateImportedNote): void {
  type Active = {
    projectId: string;
    frame: IpcMainInvokeEvent['senderFrame'];
    signature: string;
    session: ReturnType<typeof createNotesImportSession>;
    remote?: ReturnType<typeof remoteImportSource>;
    opening: boolean;
  };
  const active = new WeakMap<WebContents, Active>();

  function selection(event: IpcMainInvokeEvent, projectId: string, sessionId: string) {
    const project = requireProject(event, projectId);
    const current = active.get(event.sender);
    if (!current || current.projectId !== projectId || current.frame !== event.senderFrame
      || current.session.sessionId !== sessionId || current.opening
      || current.signature !== JSON.stringify([project.cwd, project.connection, project.parentProjectId])) {
      throw new Error('The import selection expired. Open the file picker again.');
    }
    return current;
  }

  ipcMain.handle(NOTES_IMPORT_IPC.start, async (event, projectId: string, mode: NotesImportMode) => {
    const project = requireProject(event, projectId);
    const previous = active.get(event.sender);
    if (previous?.opening || previous?.session.busy) throw new Error('An import operation is already running.');
    if (mode !== 'local' && mode !== 'remote') throw new Error('Unknown import mode.');
    if (mode === 'remote' && project.connection.type === 'local') throw new Error('This project has no remote connection.');

    const signature = JSON.stringify([project.cwd, project.connection, project.parentProjectId]);
    const frame = event.senderFrame;
    const session = createNotesImportSession(projectId);
    const current: Active = { projectId, frame, signature, session, opening: true };
    active.set(event.sender, current);
    try {
      if (mode === 'remote') {
        current.remote = remoteImportSource(createConnector(project.connection));
        return await session.remote(current.remote, project.cwd);
      }
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner) throw new Error('Project window is unavailable.');
      const chosen = await dialog.showOpenDialog(owner, {
        title: 'Import local files',
        properties: ['openFile', 'multiSelections', 'noResolveAliases'],
        filters: [{ name: 'Markdown and text files', extensions: ['md', 'txt'] }],
      });
      if (chosen.canceled) {
        active.delete(event.sender);
        return null;
      }
      return session.local(chosen.filePaths);
    } catch (error) {
      active.delete(event.sender);
      throw error;
    } finally {
      current.opening = false;
    }
  });

  ipcMain.handle(NOTES_IMPORT_IPC.browse, (event, projectId: string, sessionId: string, folderId: string) => {
    const current = selection(event, projectId, sessionId);
    if (!current.remote) throw new Error('Choose a remote folder first.');
    return current.session.browse(current.remote, folderId);
  });

  ipcMain.handle(NOTES_IMPORT_IPC.commit, (event, projectId: string, sessionId: string, ids: string[]) =>
    selection(event, projectId, sessionId).session.commit(ids, (id, input) => {
      selection(event, id, sessionId);
      return create(id, input);
    }));

  ipcMain.handle(NOTES_IMPORT_IPC.close, (event, projectId: string, sessionId: string) => {
    if (selection(event, projectId, sessionId).session.busy) throw new Error('Wait for the import to finish.');
    active.delete(event.sender);
  });
}
