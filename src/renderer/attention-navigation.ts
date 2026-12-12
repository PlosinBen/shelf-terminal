export const ATTENTION_SURFACE = 'attention-queue-surface';
export const TOGGLE_ATTENTION_EVENT = 'toggle-attention-queue';
export const AUTOPILOT_OWNER_ATTRIBUTES = {
  project: 'data-autopilot-project-id',
  view: 'data-autopilot-view-id',
} as const;

export function attentionShortcutAction(
  event: Pick<KeyboardEvent, 'isComposing' | 'repeat'>,
  blocked: boolean,
) {
  if (event.isComposing || blocked) return 'pass';
  return event.repeat ? 'consume' : 'toggle';
}
