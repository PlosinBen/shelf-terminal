import { useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';

export function useDialogFocus(initial: string, enabled = true) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!enabled || !dialog) return;
    const doc = dialog.ownerDocument;
    const previous = doc.activeElement;
    const HTMLElementClass = doc.defaultView?.HTMLElement ?? HTMLElement;
    (dialog.querySelector<HTMLElement>(initial) ?? dialog).focus();
    return () => {
      const active = doc.activeElement;
      if ((active === doc.body || dialog.contains(active)) && previous instanceof HTMLElementClass && previous.isConnected) {
        previous.focus();
      }
    };
  }, [initial, enabled]);
  return ref;
}

export function isContextMenuKey(event: KeyboardEvent): boolean {
  return !event.nativeEvent.isComposing && !event.repeat
    && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'));
}

export function useKeyboardMenuFocus(ref: RefObject<HTMLDivElement | null>, trigger?: HTMLElement): void {
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu || !trigger) return;
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => {
      if (trigger.isConnected && (document.activeElement === document.body || menu.contains(document.activeElement))) {
        trigger.focus();
      }
    };
  }, [ref, trigger]);
}

export function moveMenuFocus(event: KeyboardEvent<HTMLElement>): void {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target !== event.currentTarget && !(event.target as Element | null)?.matches?.('button')) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(
    'button:not(:disabled, [popover]:not(:popover-open) *)',
  ));
  if (buttons.length === 0) return;
  const index = buttons.findIndex(button => button === event.currentTarget.ownerDocument.activeElement);
  let next: number;
  switch (event.key) {
    case 'ArrowDown': next = (index + 1) % buttons.length; break;
    case 'ArrowUp': next = (index - 1 + buttons.length) % buttons.length; break;
    case 'Home': next = 0; break;
    case 'End': next = buttons.length - 1; break;
    default: return;
  }
  event.preventDefault();
  buttons[next]?.focus();
}

// These overlays can keep focus in the underlying pane while they own Escape.
export function hasRendererOverlay(): boolean {
  return Array.from(document.querySelectorAll(
    ':modal, :popover-open, [aria-modal="true"], .context-menu, .settings-overlay, .folder-picker-overlay, .quick-note-overlay, .command-picker-overlay, .web-perm-overlay, .worktree-scan-popover',
  )).some(overlay => overlay.getClientRects().length > 0);
}

export function dismissOnBackdrop(event: MouseEvent, dismiss: () => void): void {
  if (event.button !== 0 || event.target !== event.currentTarget) return;
  // Keep the closing press from moving focus away from the intended owner.
  event.preventDefault();
  dismiss();
}

export function dismissOnEscape(event: KeyboardEvent, dismiss: () => void): void {
  if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) dismiss();
}
