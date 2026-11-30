import type { KeyboardEvent, MouseEvent } from 'react';

// These overlays can keep focus in the underlying pane while they own Escape.
export function hasRendererOverlay(): boolean {
  return Array.from(document.querySelectorAll(
    ':modal, [aria-modal="true"], .context-menu, .settings-overlay, .folder-picker-overlay, .quick-note-overlay, .command-picker-overlay, .web-perm-overlay, .worktree-scan-popover',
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
