// These overlays can keep focus in the underlying pane while they own Escape.
export function hasRendererOverlay(): boolean {
  return Array.from(document.querySelectorAll(
    ':modal, [aria-modal="true"], .context-menu, .settings-overlay, .folder-picker-overlay, .quick-note-overlay, .command-picker-overlay, .web-perm-overlay, .worktree-scan-popover',
  )).some(overlay => overlay.getClientRects().length > 0);
}
