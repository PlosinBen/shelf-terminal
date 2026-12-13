import { GlobalRequestSurface } from './GlobalRequestSurface';
import type { WebPermissionMeta } from '@shared/web-session';

// Resource-level Web session authorization. Main owns the request and its deadline.

type PendingReq = WebPermissionMeta & { requestId: string; projectName: string };

export function WebPermissionPrompt({ current, resolve }: {
  current: PendingReq;
  resolve: (requestId: string, decision: 'once' | 'always' | 'deny') => void;
}) {
  return (
      <GlobalRequestSurface projectId={current.projectId} requestId={current.requestId} activateProjectId={null}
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
