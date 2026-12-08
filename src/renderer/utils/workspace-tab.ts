const FIELD_SCOPE_ATTRIBUTE = 'data-tab-fields';
export const WORKTREE_MODAL_KEY_EVENT = 'worktree-modal-keydown';
const FIELD_SCOPE = `[${FIELD_SCOPE_ATTRIBUTE}]`;
export const tabFieldScope = { [FIELD_SCOPE_ATTRIBUTE]: true };
const EDITABLE_FIELD = 'input:not([type=button], [type=submit], [type=reset], [type=image], [type=hidden]), select, textarea';

// Run after the focused content has handled the key. This leaves xterm,
// completion and other component shortcuts in control of their own input.
export function handleWorkspaceTab(event: KeyboardEvent, ownerDocument = document): void {
  if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing
    || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;

  event.preventDefault();
  const active = ownerDocument.activeElement;
  const scope = active?.closest(FIELD_SCOPE);
  if (!scope) return;

  const fields = Array.from(scope.querySelectorAll<HTMLElement>(EDITABLE_FIELD)).filter(field =>
    field.closest(FIELD_SCOPE) === scope && field.tabIndex >= 0
    && !field.matches(':disabled, [readonly]') && !field.closest('[inert], [aria-hidden="true"]')
    && field.getClientRects().length > 0 && getComputedStyle(field).visibility === 'visible');
  if (fields.length < 2) return;

  const current = fields.findIndex(field => field === active);
  if (current < 0) return;
  const step = event.shiftKey ? -1 : 1;
  fields[(current + step + fields.length) % fields.length].focus();
}
