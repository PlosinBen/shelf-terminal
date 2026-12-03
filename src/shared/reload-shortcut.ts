export const WEB_ADDRESS_CLASS = 'web-tab-address';

export function isOrdinaryReloadKey(
  input: { key: string; meta?: boolean; control?: boolean; shift?: boolean; alt?: boolean },
  isMac: boolean,
): boolean {
  const primaryOnly = isMac ? input.meta && !input.control : input.control && !input.meta;
  return !!primaryOnly && !input.shift && !input.alt && input.key.toLowerCase() === 'r';
}

export function isOrdinaryReloadDomKey(event: KeyboardEvent, isMac: boolean): boolean {
  return isOrdinaryReloadKey({
    key: event.key,
    meta: event.metaKey,
    control: event.ctrlKey,
    shift: event.shiftKey,
    alt: event.altKey,
  }, isMac);
}
