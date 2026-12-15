const TAP_WINDOW_MS = 350;

type ShiftEvent = Pick<KeyboardEvent, 'key' | 'code' | 'repeat' | 'isComposing' | 'altKey' | 'ctrlKey' | 'metaKey'> & { keyCode?: number };

export function createDoubleShift() {
  let pressed: { code: string; time: number } | undefined;
  let previous: number | undefined;
  const held = new Set<string>();

  function clearTaps() {
    pressed = undefined;
    previous = undefined;
  }

  function reset() {
    clearTaps();
    held.clear();
  }

  function input(event: ShiftEvent, down: boolean, now: number): boolean {
    if (event.key !== 'Shift') {
      const key = event.code || event.key;
      if (down) held.add(key);
      else held.delete(key);
      clearTaps();
      return false;
    }
    if (held.size || event.repeat || event.isComposing || event.keyCode === 229
      || event.altKey || event.ctrlKey || event.metaKey) {
      clearTaps();
      return false;
    }
    if (down) {
      if (pressed) reset();
      else pressed = { code: event.code, time: now };
      return false;
    }
    const tap = pressed;
    pressed = undefined;
    if (!tap || tap.code !== event.code || now - tap.time > TAP_WINDOW_MS) {
      reset();
      return false;
    }
    if (previous !== undefined && now - previous <= TAP_WINDOW_MS) {
      reset();
      return true;
    }
    previous = now;
    return false;
  }

  return { input, reset };
}
