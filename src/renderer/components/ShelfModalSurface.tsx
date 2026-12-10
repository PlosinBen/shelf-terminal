import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { OPEN_SHELF_MODAL_SURFACE, SHELF_MODAL_SURFACE_CLASS } from '@shared/shelf-modal';

const listeners = new Set<() => void>();

function subscribeToModalChanges(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notifyModalChange() {
  queueMicrotask(() => listeners.forEach(listener => listener()));
}

export function useShelfModalBlocked(surfaceClass: string): boolean {
  return useSyncExternalStore(subscribeToModalChanges, () =>
    !document.querySelector(`${OPEN_SHELF_MODAL_SURFACE}.${surfaceClass}`)
    && !!document.querySelector(OPEN_SHELF_MODAL_SURFACE));
}

export function ShelfModalSurface({ children, labelledBy, label, describedBy, initialFocus, dismiss, workspaceShortcuts, innerDialog, className = '' }: {
  children: ReactNode;
  labelledBy?: string;
  label?: string;
  describedBy?: string;
  initialFocus: string;
  dismiss: () => void;
  workspaceShortcuts?: boolean;
  innerDialog?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = dialog.ownerDocument.activeElement;
    const field = previous instanceof HTMLInputElement || previous instanceof HTMLTextAreaElement ? previous : null;
    const selection = field && field.selectionStart !== null && field.selectionEnd !== null
      ? { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection, value: field.value }
      : null;
    dialog.showModal();
    notifyModalChange();
    dialog.querySelector<HTMLElement>(initialFocus)?.focus();
    return () => {
      dialog.close();
      notifyModalChange();
      // Chromium can restore the field with its caret at the start.
      if (field && selection && dialog.ownerDocument.activeElement === field && field.value === selection.value) {
        field.setSelectionRange(selection.start, selection.end, selection.direction ?? undefined);
      }
    };
  }, [initialFocus]);
  return <dialog ref={ref} className={`${SHELF_MODAL_SURFACE_CLASS} ${className}`} role={innerDialog ? 'presentation' : undefined} aria-modal={innerDialog ? undefined : true}
    aria-label={label} aria-labelledby={labelledBy} aria-describedby={describedBy}
    data-workspace-shortcuts={workspaceShortcuts || undefined} onCancel={event => {
    event.preventDefault();
    dismiss();
  }}>
    {children}
  </dialog>;
}
