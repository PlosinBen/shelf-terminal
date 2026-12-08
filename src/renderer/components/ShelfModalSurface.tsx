import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { SHELF_MODAL_SURFACE_CLASS } from '@shared/shelf-modal';

export function ShelfModalSurface({ children, labelledBy, label, describedBy, initialFocus, dismiss, ready, localProject, workspaceShortcuts, innerDialog, className = '' }: {
  children: ReactNode;
  labelledBy?: string;
  label?: string;
  describedBy?: string;
  initialFocus: string;
  dismiss: () => void;
  ready?: () => void;
  localProject?: boolean;
  workspaceShortcuts?: boolean;
  innerDialog?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (localProject) window.shelfApi.shelfModal.local(true);
    dialog.querySelector<HTMLElement>(initialFocus)?.focus();
    ready?.();
    return () => {
      dialog.close();
      if (localProject) window.shelfApi.shelfModal.local(false);
    };
  }, [initialFocus, localProject, ready]);
  return <dialog ref={ref} className={`${SHELF_MODAL_SURFACE_CLASS} ${className}`} role={innerDialog ? 'presentation' : undefined} aria-modal={innerDialog ? undefined : true}
    aria-label={label} aria-labelledby={labelledBy} aria-describedby={describedBy}
    data-workspace-shortcuts={workspaceShortcuts || undefined} onCancel={event => {
    event.preventDefault();
    dismiss();
  }}>
    {children}
  </dialog>;
}
