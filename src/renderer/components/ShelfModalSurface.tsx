import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { SHELF_MODAL_SURFACE_CLASS } from '@shared/shelf-modal';

export function ShelfModalSurface({ children, labelledBy, initialFocus, dismiss, ready }: {
  children: ReactNode;
  labelledBy: string;
  initialFocus: string;
  dismiss: () => void;
  ready?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>(initialFocus)?.focus();
    ready?.();
    return () => { dialog.close(); };
  }, [initialFocus, ready]);
  return <dialog ref={ref} className={SHELF_MODAL_SURFACE_CLASS} aria-modal="true" aria-labelledby={labelledBy} onCancel={event => {
    event.preventDefault();
    dismiss();
  }}>
    {children}
  </dialog>;
}
