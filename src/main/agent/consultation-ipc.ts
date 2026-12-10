import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { hasRegisteredTab } from '../ipc/main-frame';
import type { ConsultationManager } from './consultation';

export function registerConsultationIpc(
  ipc: Pick<IpcMain, 'handle'>,
  consultations: Pick<ConsultationManager, 'listForTab' | 'history' | 'dismiss'>,
) {
  function requireTab(event: IpcMainInvokeEvent, tabId: unknown): asserts tabId is string {
    if (typeof tabId !== 'string' || !hasRegisteredTab(event, tabId)) throw new Error('Agent View belongs to another renderer');
  }

  ipc.handle(IPC.CONSULTATION_LIST, (event, tabId: unknown) => {
    requireTab(event, tabId);
    return consultations.listForTab(tabId);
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
