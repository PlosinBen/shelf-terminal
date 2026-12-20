import { useLayoutEffect, type ComponentProps } from 'react';
import { GLOBAL_REQUEST_SURFACE_CLASS } from '@shared/shelf-modal';
import { setActiveProjectById } from '../store';
import { ShelfModalSurface } from './ShelfModalSurface';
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
  return <ShelfModalSurface key={projectId} className={GLOBAL_REQUEST_SURFACE_CLASS}
    innerDialog initialFocus=".agent-permission" dismiss={() => panel.onCancel?.()}>
    <div className={`web-perm-overlay modal-centered ${overlayClass}`.trimEnd()}>
      <SelectionPanel {...panel} modal key={requestId} />
    </div>
  </ShelfModalSurface>;
}
