import { useLayoutEffect, useRef } from 'react';
import type { ProjectWindowBounds } from '@shared/project-windows';
import { PROJECT_ACTIONS_MENU_CLASS } from '../menu-position';

export function ProjectWindowSlot({ projectId }: { projectId: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current;
    if (!slot) return;
    let last: string | undefined;
    const sync = () => {
      // The Project actions menu stays within the sidebar, beside the native view.
      const blocked = [...document.querySelectorAll(`.context-menu:not(.${PROJECT_ACTIONS_MENU_CLASS}), dialog:modal, [role="dialog"], .app-exit-overlay, [class$="-overlay"]`)]
        .some(el => !slot.contains(el) && el.getClientRects().length > 0);
      let bounds: ProjectWindowBounds | null = null;
      if (!blocked && projectId) {
        const rect = slot.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          bounds = {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        }
      }
      const next = JSON.stringify(bounds);
      if (next === last) return;
      last = next;
      window.shelfApi.projectWindow.layout(projectId, bounds);
    };
    const resize = new ResizeObserver(sync);
    resize.observe(slot);
    const mutation = new MutationObserver(sync);
    mutation.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
    window.addEventListener('resize', sync);
    sync();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, [projectId]);
  return <div className="project-window-slot" ref={ref} hidden={projectId === null} />;
}
