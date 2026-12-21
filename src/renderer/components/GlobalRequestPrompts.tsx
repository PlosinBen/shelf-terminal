import { WEB_DOWNLOAD_AUTHORIZATION_KIND } from '@shared/web-session';
import { useEffect, useState } from 'react';
import type { AuthorizationRequest } from '@shared/authorization';
import { GLOBAL_REQUEST_SURFACE_CLASS } from '@shared/shelf-modal';
import { useShelfModalBlocked } from './ShelfModalSurface';
import { getProjectById, projectDisplayLabel, useStore } from '../store';
import { BrowserOpenPrompt } from './BrowserOpenPrompt';
import { WebPermissionPrompt } from './WebPermissionPrompt';
import { ExternalUrlIntentPrompt } from './ExternalUrlIntentPrompt';
import { DelegationTargetDialog, WORKER_AUTHORIZATION_SURFACE_CLASS } from './agent/DelegationPanel';

export function GlobalRequestPrompts() {
  const { externalUrlIntents } = useStore();
  const [requests, setRequests] = useState<AuthorizationRequest[]>([]);
  const external = externalUrlIntents[0];
  const request = requests.find(item => item.kind === 'browser-open')
    ?? requests.find(item => item.kind === 'web-fetch' || item.kind === WEB_DOWNLOAD_AUTHORIZATION_KIND) ?? requests[0];
  // Both authorization surfaces belong to this coordinator. Other modals keep precedence.
  const blockedForWeb = useShelfModalBlocked(GLOBAL_REQUEST_SURFACE_CLASS);
  const blockedForWorker = useShelfModalBlocked(WORKER_AUTHORIZATION_SURFACE_CLASS);
  useEffect(() => {
    const api = window.shelfApi.authorization;
    let version = 0;
    const refresh = () => {
      const current = ++version;
      void api.current().then(requests => {
        if (current === version) setRequests(requests);
      }).catch(error => console.error('[authorization] Could not read pending requests', error));
    };
    const off = api.onChanged(refresh);
    refresh();
    return () => { version++; off(); };
  }, []);

  if (blockedForWeb && blockedForWorker) return null;
  if (external) return <ExternalUrlIntentPrompt current={external} />;
  if (!request) return null;
  if (request.kind === 'worker-authorization') {
    return <DelegationTargetDialog key={request.requestId} request={request.picker}
      choose={index => window.shelfApi.workerAuthorization.choose(request.requestId, index)} />;
  }

  const project = getProjectById(request.projectId);
  const current = { requestId: request.requestId,
    projectName: project ? projectDisplayLabel(project) : request.projectId };
  if (request.kind === 'browser-open') return <BrowserOpenPrompt
    current={{ ...request.meta, ...current }} resolve={(id, decision) => { void window.shelfApi.web.resolveBrowserOpen(id, decision); }} />;
  return <WebPermissionPrompt current={{ ...request.meta, ...current }}
    resolve={(id, decision) => { void window.shelfApi.web.resolvePermission(id, decision); }} />;
}
