import { useEffect, useState } from 'react';
import { GlobalRequestSurface } from './GlobalRequestSurface';
import type { WebPermissionMeta } from '@shared/web-session';
import { getProjectById, projectDisplayLabel } from '../store';

// App-global popup for web.fetch authorization. Driven by the main-side
// web-permission channel (WEB_PERMISSION_REQUEST), NOT the agent tool-permission
// path — so it's provider-agnostic and the agent timeline never branches on
// tool semantics. Requests queue (rare concurrency) and are shown one at a time.

type PendingReq = WebPermissionMeta & { requestId: string; projectName: string };

export function useWebPermissionQueue() {
  const [queue, setQueue] = useState<PendingReq[]>([]);

  useEffect(() => {
    const offReq = window.shelfApi.web.onPermissionRequest((req) => {
      const project = getProjectById(req.projectId);
      if (!project) {
        console.warn(`[web.fetch] permission request ${req.requestId} for unknown project ${req.projectId}`);
        window.shelfApi.web.resolvePermission(req.requestId, 'deny');
        return;
      }
      setQueue((q) => [...q, { ...req, projectName: projectDisplayLabel(project) }]);
    });
    // Resolved elsewhere (Telegram while Away, or timed out) → drop it locally.
    const offClose = window.shelfApi.web.onPermissionClose((requestId) => {
      setQueue((q) => q.filter((r) => r.requestId !== requestId));
    });
    return () => { offReq(); offClose(); };
  }, []);

  const resolve = (requestId: string, decision: 'once' | 'always' | 'deny') => {
    void window.shelfApi.web.resolvePermission(requestId, decision);
    setQueue(q => q.filter(item => item.requestId !== requestId));
  };
  return { current: queue[0], resolve };
}

export function WebPermissionPrompt({ current, resolve }: {
  current: PendingReq;
  resolve: (requestId: string, decision: 'once' | 'always' | 'deny') => void;
}) {
  return (
      <GlobalRequestSurface projectId={current.projectId} requestId={current.requestId}
        ignoreRepeatedEnter
        cancellable
        onCancel={() => resolve(current.requestId, 'deny')}
        title={<>Let the agent use <strong>your logged-in browser session</strong>?</>}
        description={
          <div className="web-perm-desc">
            <div className="project-requester">Requested by: {current.projectName}</div>
            {/* Authoritatively-parsed origin — never the agent's raw URL string,
                so a spoofed host (userinfo / IDN / subdomain) can't sneak past. */}
            <div className="web-perm-origin">
              {current.method} <strong>{current.origin}</strong>
            </div>
            {current.registrableDomain && (
              <div className="web-perm-domain">domain: {current.registrableDomain}</div>
            )}
            <div className="web-perm-note">Sends requests with your identity at this origin (reads and writes).</div>
          </div>
        }
        options={[
          { value: 'once',   label: 'Allow once',               kind: 'allow' },
          { value: 'always', label: 'Always allow this origin', kind: 'allow' },
          { value: 'deny',   label: 'Deny',                     kind: 'deny'  },
        ]}
        onSelect={(value) => resolve(current.requestId, value as 'once' | 'always' | 'deny')}
      />
  );
}
