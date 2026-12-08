import { isShelfSender, projectRuntimeSender, requireProjectOrShell } from '../project-windows';
import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { externalUrlIntentGate } from '../external-url-intent';
import { requestExternalUrlIntent } from '../external-url-intent';
import { LINK_OPEN, type LinkOpenInput, type LinkOpenResult } from '@shared/link-open-intent';
import { openLink } from '../link-open-intent';
import { readLinkFile, resolveLinkFile } from '../link-file-preview';
import { getProjectsRepository } from '../projects/repository-provider';
import { createConnector } from '../connector';
import { createLocalDocumentTab, isLocalDocument, tryCreateLocalImageTab } from '../local-document-web';

export function registerExternalUrlIntentHandlers(): void {
  async function handleLink(payload: unknown, document: boolean, presentationProjectId: string | null): Promise<LinkOpenResult> {
    const unsupported = () => { throw new Error('Only local HTML and Markdown can open in a document Web tab'); };
    try {
      return await openLink(payload, {
        external: document ? unsupported : input => requestExternalUrlIntent(input, presentationProjectId),
        web: projectId => {
          if (document) unsupported();
          if (!getProjectsRepository().get(projectId)) throw new Error('Source project is unavailable');
        },
        file: async input => {
          if (!('projectId' in input.source)) throw new Error('Source project is required');
          const project = getProjectsRepository().get(input.source.projectId);
          if (!project) throw new Error('Source project is unavailable');
          const local = project.connection.type === 'local';
          if (document && !local) unsupported();
          if (local && !document) {
            const image = await tryCreateLocalImageTab(project.id, resolveLinkFile(input, project).path);
            if (image) return { kind: 'document', tab: image };
          }
          const preview = await readLinkFile(input, project, local ? undefined : createConnector(project.connection));
          if (document) return { kind: 'document', tab: await createLocalDocumentTab(project.id, preview.path) };
          return local && isLocalDocument(preview.path) ? { ...preview, canOpenDocument: true } : preview;
        },
      });
    } catch (error) {
      const url = payload && typeof payload === 'object' && 'url' in payload && typeof payload.url === 'string'
        ? payload.url : '';
      return { kind: 'message', title: error instanceof Error ? error.message : 'Shelf could not open this link', url };
    }
  }
  const handleRendererLink = (event: Electron.IpcMainInvokeEvent, payload: unknown, document = false) => {
    const fromShell = isShelfSender(event);
    const projectId = projectRuntimeSender(event);
    if (!fromShell) {
      const input = payload as Partial<LinkOpenInput> | null;
      const source = input?.source;
      if (!projectId || source?.kind !== 'project-tab') throw new Error('Project link requires a tab source');
      requireProjectOrShell(event, source.projectId);
    }
    return handleLink(payload, document, projectId ?? null);
  };
  ipcMain.handle(LINK_OPEN.submit, (event, payload: unknown) => handleRendererLink(event, payload));
  ipcMain.handle(LINK_OPEN.openDocument, (event, payload: unknown) => handleRendererLink(event, payload, true));
  ipcMain.handle(IPC.EXTERNAL_URL_INTENT_SUBMIT, (event, payload: unknown) => (
    requestExternalUrlIntent(payload, projectRuntimeSender(event) ?? null)
  ));
  ipcMain.handle(IPC.EXTERNAL_URL_INTENT_RESOLVE, async (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid external URL decision payload');
    }
    const { requestId, decision } = payload as { requestId?: unknown; decision?: unknown };
    if (typeof requestId !== 'string' || requestId.length === 0) {
      throw new Error('Invalid external URL decision request id');
    }
    await externalUrlIntentGate.resolve(requestId, decision);
  });
}
