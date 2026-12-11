const callbacksByElement = new WeakMap<Element, Set<() => void>>();
let observer: ResizeObserver | undefined;
let observedElementCount = 0;

export function observeMessageResize(measure: () => void, ...elements: Element[]): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};

  observer ??= new ResizeObserver(entries => {
    const pending = new Set<() => void>();
    for (const { target } of entries) {
      callbacksByElement.get(target)?.forEach(callback => pending.add(callback));
    }
    for (const callback of pending) callback();
  });

  for (const element of elements) {
    const callbacks = callbacksByElement.get(element);
    if (callbacks) {
      callbacks.add(measure);
    } else {
      callbacksByElement.set(element, new Set([measure]));
      observer.observe(element);
      observedElementCount++;
    }
  }

  return () => {
    for (const element of elements) {
      const callbacks = callbacksByElement.get(element);
      if (!callbacks?.delete(measure) || callbacks.size > 0) continue;
      callbacksByElement.delete(element);
      observer?.unobserve(element);
      observedElementCount--;
    }
    if (observedElementCount === 0) {
      observer?.disconnect();
      observer = undefined;
    }
  };
}
