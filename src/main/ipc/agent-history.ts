import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { AGENT_HISTORY_IMPORT_BATCH_SIZE, type AgentHistoryApi } from '@shared/agent-history';
import { IPC } from '@shared/ipc-channels';
import { getProjectsRepository } from '../projects/repository-provider';
import { getAgentHistoryStore } from '../storage/agent-history-store';
import { canAccessProjectFrame, detachedProjectForFrame, isMainWindowFrame, requireMainWindowFrame } from './main-frame';

function requireHistoryFrame(event: IpcMainInvokeEvent, sessionId: string): void {
  if (isMainWindowFrame(event)) return;
  const projectId = detachedProjectForFrame(event);
  const project = projectId && getProjectsRepository().get(projectId);
  if (!project || !canAccessProjectFrame(event, project.id) || !Object.hasOwn(project.agentViews, sessionId)) {
    throw new Error('IPC requires the Agent history owner frame');
  }
}

export function registerAgentHistoryHandlers(): void {
  ipcMain.handle(IPC.AGENT_HISTORY_LOAD_LATEST, (event, sessionId: string, limit: number) => {
    requireHistoryFrame(event, sessionId);
    if (!Number.isSafeInteger(limit)) throw new Error('Invalid Agent history limit');
    return getAgentHistoryStore().loadLatest(sessionId, limit);
  });
  ipcMain.handle(IPC.AGENT_HISTORY_SAVE_DELTA, (event, ...args: Parameters<AgentHistoryApi['saveDelta']>) => {
    requireHistoryFrame(event, args[0]);
    getAgentHistoryStore().saveDelta(...args);
  });
  ipcMain.handle(IPC.AGENT_HISTORY_CLEAR_SESSION, (event, sessionId: string) => {
    requireHistoryFrame(event, sessionId);
    getAgentHistoryStore().clearSession(sessionId);
  });
  ipcMain.handle(IPC.AGENT_HISTORY_MIGRATION_STATUS, event => {
    if (!isMainWindowFrame(event) && !detachedProjectForFrame(event)) requireMainWindowFrame(event);
    return getAgentHistoryStore().isIdbMigrated();
  });
  ipcMain.handle(IPC.AGENT_HISTORY_IMPORT_BATCH, (event, rows: Parameters<AgentHistoryApi['importLegacyBatch']>[0]) => {
    requireMainWindowFrame(event);
    if (!Array.isArray(rows) || rows.length > AGENT_HISTORY_IMPORT_BATCH_SIZE) throw new Error('Invalid Agent history import batch');
    getAgentHistoryStore().importIdbBatch(rows);
  });
  ipcMain.handle(IPC.AGENT_HISTORY_COMPLETE_MIGRATION, event => {
    requireMainWindowFrame(event);
    getAgentHistoryStore().markIdbMigrated();
  });
}
