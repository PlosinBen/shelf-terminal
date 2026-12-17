import { app } from 'electron';
import { rootNotesRecipients } from '../ipc/notes-frame';
import { IPC } from '@shared/ipc-channels';
import { log } from '@shared/logger';
import { getProjectsRepository } from '../projects/repository-provider';
import { removeProjectStorage } from '../project-storage';
import { getRecordRepository } from './repository';
import { createRootNotesCleanup } from './root-notes-cleanup';
import { createRootNotesService } from './root-notes-service';

let service: ReturnType<typeof createRootNotesService> | undefined;

export function getRootNotes() {
  return service ??= createRootNotesService(app.getPath('userData'), () => getProjectsRepository().getAll(), rootId => {
    try {
      for (const recipient of rootNotesRecipients(rootId, getProjectsRepository().getAll())) {
        if (!recipient.isDestroyed()) recipient.send(IPC.ROOT_NOTES_CHANGED, rootId);
      }
    } catch (error) {
      log.warn('root-notes', `Could not notify windows of Notes change for ${rootId}`, error);
    }
  });
}

export function getRootNotesCleanup() {
  return createRootNotesCleanup(app.getPath('userData'), getRootNotes(), async id => {
    await getRecordRepository().removeProject(id);
    await removeProjectStorage(id);
  });
}
