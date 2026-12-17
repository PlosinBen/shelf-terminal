import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { getBoardRecord, listBoardRecords } from '../records/root-board';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import { requireNotesProjectFrame } from './notes-frame';

export function registerAgentBoardHandlers(): void {
  ipcMain.handle(IPC.AGENT_BOARD_LIST, (event, projectId: unknown, scope: unknown) =>
    listBoardRecords({ scope }, requireNotesProjectFrame(event, projectId), RECORD_ORIGIN.AGENT));
  ipcMain.handle(IPC.AGENT_BOARD_GET, (event, projectId: unknown, id: unknown) =>
    getBoardRecord({ id }, requireNotesProjectFrame(event, projectId), RECORD_ORIGIN.AGENT));
}
