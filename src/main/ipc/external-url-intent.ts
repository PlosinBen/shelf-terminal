import { requireMainWindowFrame } from './main-frame';
import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { externalUrlIntentGate } from '../external-url-intent';
import { requestExternalUrlIntent } from '../external-url-intent';
import { DOCUMENT_SOURCE, LINK_OPEN, type LinkOpenResult } from '@shared/link-open-intent';
import { openLink } from '../link-open-intent';
import { readLinkFile, resolveLinkFile } from '../link-file-preview';
import { getProjectsRepository } from '../projects/repository-provider';
import { createConnector } from '../connector';
import { createDocumentTab, isWebDocument, tryCreateImageTab } from '../local-document-web';

export function registerExternalUrlIntentHandlers(): void {
  async function handleLink(payload: unknown, document: boolean): Promise<LinkOpenResult> {
    const unsupported = () => { throw new Error('Only HTML and Markdown can open in a document Web tab'); };
    try {
      return await openLink(payload, {
        external: document ? unsupported : input => requestExternalUrlIntent(input),
        web: projectId => {
          if (document) unsupported();
          if (!getProjectsRepository().get(projectId)) throw new Error('Source project is unavailable');
        },
        file: async input => {
          if (!('projectId' in input.source)) throw new Error('Source project is required');
          const project = getProjectsRepository().get(input.source.projectId);
          if (!project) throw new Error('Source project is unavailable');
          const documentSource = document ? input.documentSource : undefined;
          const { path } = resolveLinkFile(input, project, { documentSource });
          const runtime = project.connection.type === 'local' || documentSource === DOCUMENT_SOURCE.local
            ? undefined : createConnector(project.connection);
          if (document) return { kind: 'document', tab: await createDocumentTab(project.id, path, runtime) };
          const image = await tryCreateImageTab(project.id, path, runtime);
          if (image) return { kind: 'document', tab: image };
          const preview = await readLinkFile(input, project, runtime);
          return isWebDocument(path) ? { ...preview, canOpenDocument: true } : preview;
        },
      });
    } catch (error) {
      const url = payload && typeof payload === 'object' && 'url' in payload && typeof payload.url === 'string'
        ? payload.url : '';
      return { kind: 'message', title: error instanceof Error ? error.message : 'Shelf could not open this link', url };
    }
  }
  const handleRendererLink = (event: Electron.IpcMainInvokeEvent, payload: unknown, document = false) => {
    requireMainWindowFrame(event);
    return handleLink(payload, document);
  };
  ipcMain.handle(LINK_OPEN.submit, (event, payload: unknown) => handleRendererLink(event, payload));
  ipcMain.handle(LINK_OPEN.openDocument, (event, payload: unknown) => handleRendererLink(event, payload, true));
  ipcMain.handle(IPC.EXTERNAL_URL_INTENT_SUBMIT, (event, payload: unknown) => {
    requireMainWindowFrame(event);
    return requestExternalUrlIntent(payload);
  });
  ipcMain.handle(IPC.EXTERNAL_URL_INTENT_RESOLVE, async (event, payload: unknown) => {
    requireMainWindowFrame(event);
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
