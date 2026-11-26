import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { getRecordRepository } from '../records/repository';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import { getProjectsRepository } from '../projects/repository-provider';

export function registerAgentBoardHandlers(): void {
  const requireProject = (id: unknown): string => {
    if (typeof id !== 'string' || !getProjectsRepository().get(id)) throw new Error('Unknown Project');
    return id;
  };
  ipcMain.handle(IPC.AGENT_BOARD_LIST, (_event, projectId: unknown, scope: unknown) =>
    getRecordRepository().list({ scope }, requireProject(projectId), RECORD_ORIGIN.AGENT));
  ipcMain.handle(IPC.AGENT_BOARD_GET, (_event, projectId: unknown, id: unknown) =>
    getRecordRepository().get({ id }, requireProject(projectId), RECORD_ORIGIN.AGENT));
}
