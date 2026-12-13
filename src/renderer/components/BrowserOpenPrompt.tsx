import { GlobalRequestSurface } from './GlobalRequestSurface';
import type { BrowserOpenMeta } from '@shared/web-session';

// Each browser_open request gets a separate Open/Deny decision.

type PendingReq = BrowserOpenMeta & { requestId: string; projectName: string };

export function BrowserOpenPrompt({ current, resolve }: {
  current: PendingReq;
  resolve: (requestId: string, decision: 'open' | 'deny') => void;
}) {
  return (
      <GlobalRequestSurface projectId={current.projectId} requestId={current.requestId} activateProjectId={null}
        ignoreRepeatedEnter
        cancellable
        onCancel={() => resolve(current.requestId, 'deny')}
        title={<>Let the agent open a <strong>Web tab</strong> for you to log in?</>}
        description={
          <div className="web-perm-desc">
            <div className="project-requester">Requested by: {current.projectName}</div>
            {/* Agent's (non-authoritative) explanation — shown FIRST because the
                popup hides the chat where it would otherwise say why. Quoted so
                it reads as the agent's words, not a system statement. */}
            {current.reason && (
              <div className="browser-open-reason">“{current.reason}”</div>
            )}
            {/* Authoritatively-parsed origin highlighted; full URL shown muted so
                the user sees the exact page (and a spoofed host can't hide). */}
            <div className="web-perm-origin">
              <strong>{current.origin}</strong>
            </div>
            <div className="web-perm-domain browser-open-url">{current.url}</div>
            <div className="web-perm-note">Opens a visible tab. Nothing loads in the background — you approve each open.</div>
          </div>
        }
        options={[
          { value: 'open', label: 'Open', kind: 'allow' },
          { value: 'deny', label: 'Deny', kind: 'deny' },
        ]}
        onSelect={(value) => resolve(current.requestId, value as 'open' | 'deny')}
      />
  );
}
