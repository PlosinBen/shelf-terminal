import { useLayoutEffect, type ComponentProps } from 'react';
import { SHELL_PORTAL } from '@shared/shelf-modal';
import { setActiveProjectById } from '../store';
import { ShellModalSurface } from './ShellModalSurface';
import { SelectionPanel } from './SelectionPanel';

export function GlobalRequestSurface({ projectId, requestId, activateProjectId = projectId, overlayClass = '', ...panel }: ComponentProps<typeof SelectionPanel> & {
  projectId?: string;
  requestId: string;
  overlayClass?: string;
  activateProjectId?: string | null;
}) {
  useLayoutEffect(() => {
    if (activateProjectId) setActiveProjectById(activateProjectId);
  }, [activateProjectId, requestId]);
  return <ShellModalSurface key={projectId} kind={SHELL_PORTAL.globalRequest} originProjectId={projectId}
    innerDialog initialFocus=".agent-permission" dismiss={() => panel.onCancel?.()}>
    <div className={`web-perm-overlay ${overlayClass}`.trimEnd()}>
      <SelectionPanel {...panel} modal key={requestId} />
    </div>
  </ShellModalSurface>;
}
