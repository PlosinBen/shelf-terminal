import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { canAccessProjectFrame, hasRegisteredTab } from '../ipc/main-frame';
import { getProjectsRepository } from '../projects/repository-provider';
import type { ConsultationManager } from './consultation';

export function registerConsultationIpc(
  ipc: Pick<IpcMain, 'handle'>,
  consultations: Pick<ConsultationManager, 'listForTab' | 'ownersForProject' | 'history' | 'dismiss'>,
) {
  function requireTab(event: IpcMainInvokeEvent, tabId: unknown): asserts tabId is string {
    if (typeof tabId !== 'string' || !hasRegisteredTab(event, tabId)) throw new Error('Agent View belongs to another renderer');
  }

  ipc.handle(IPC.CONSULTATION_LIST, (event, tabId: unknown) => {
    requireTab(event, tabId);
    return consultations.listForTab(tabId);
  });
  ipc.handle(IPC.CONSULTATION_OWNERS, (event, projectId: unknown) => {
    if (typeof projectId !== 'string' || !canAccessProjectFrame(event, projectId)) {
      throw new Error('Project belongs to another renderer');
    }
    const project = getProjectsRepository().get(projectId);
    return project ? consultations.ownersForProject(project.id).filter(id => Object.hasOwn(project.agentViews, id)) : [];
  });
  ipc.handle(IPC.CONSULTATION_HISTORY, (event, tabId: unknown, id: unknown) => {
    requireTab(event, tabId);
    if (typeof id !== 'string') throw new Error('consultationId is required');
    return consultations.history(tabId, id);
  });
  ipc.handle(IPC.CONSULTATION_DISMISS, (event, tabId: unknown, id: unknown) => {
    requireTab(event, tabId);
    if (typeof id !== 'string') throw new Error('consultationId is required');
    return consultations.dismiss(tabId, id);
  });
}
