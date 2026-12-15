type ComboKey = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

export function isModifierKey(key: string): boolean {
  return ['Meta', 'Control', 'Shift', 'Alt'].includes(key);
}

export function keyCombo(event: ComboKey, isMac: boolean): string {
  const parts: string[] = [];
  if (isMac ? event.metaKey : event.ctrlKey) parts.push('mod');
  if (event.shiftKey) parts.push('shift');
  if (event.altKey) parts.push('alt');
  if (!isModifierKey(event.key)) parts.push(event.key.length === 1 ? event.key.toLowerCase() : event.key);
  return parts.join('+');
}
