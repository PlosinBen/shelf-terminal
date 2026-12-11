import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeMessageResize } from './agent-message-resize';

const observe = vi.fn();
const unobserve = vi.fn();
const disconnect = vi.fn();
const createObserver = vi.fn(function (this: ResizeObserver, notify: ResizeObserverCallback) {
  deliverResize = (...targets) => notify(targets.map(target => ({ target }) as ResizeObserverEntry), this);
  return { observe, unobserve, disconnect };
});
let deliverResize: (...targets: Element[]) => void;
const cleanups: Array<() => void> = [];

function register(measure: () => void, ...elements: Element[]) {
  const cleanup = observeMessageResize(measure, ...elements);
  cleanups.push(cleanup);
  return cleanup;
}

describe('observeMessageResize', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', createObserver);
  });

  afterEach(() => {
    cleanups.splice(0).forEach(cleanup => cleanup());
    vi.unstubAllGlobals();
  });

  it('shares an observer across cards and measures each card once per batch', () => {
    const viewport = {} as Element;
    const content = {} as Element;
    const output = {} as Element;
    const measureReading = vi.fn();
    const measureOutput = vi.fn();

    register(measureReading, viewport, content);
    register(measureOutput, output);

    expect(createObserver).toHaveBeenCalledTimes(1);
    expect(observe.mock.calls).toEqual([[viewport], [content], [output]]);
    deliverResize(viewport, content, output);
    expect(measureReading).toHaveBeenCalledTimes(1);
    expect(measureOutput).toHaveBeenCalledTimes(1);
    deliverResize(content);
    expect(measureReading).toHaveBeenCalledTimes(2);
    expect(measureOutput).toHaveBeenCalledTimes(1);
  });

  it('unobserves a target after its last subscriber leaves and disconnects when empty', () => {
    const viewport = {} as Element;
    const content = {} as Element;
    const measureReading = vi.fn();
    const measureContent = vi.fn();
    const stopReading = register(measureReading, viewport, content);
    const stopContent = register(measureContent, content);
    expect(observe.mock.calls).toEqual([[viewport], [content]]);

    stopReading();
    expect(unobserve.mock.calls).toEqual([[viewport]]);
    expect(disconnect).not.toHaveBeenCalled();
    deliverResize(viewport, content);
    expect(measureReading).not.toHaveBeenCalled();
    expect(measureContent).toHaveBeenCalledTimes(1);

    stopContent();
    stopContent();
    expect(unobserve.mock.calls).toEqual([[viewport], [content]]);
    expect(disconnect).toHaveBeenCalledTimes(1);

    register(vi.fn(), viewport);
    expect(createObserver).toHaveBeenCalledTimes(2);
    expect(observe).toHaveBeenLastCalledWith(viewport);
  });

  it('allows registration and cleanup without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const stop = register(vi.fn(), {} as Element);
    expect(() => stop()).not.toThrow();
    expect(createObserver).not.toHaveBeenCalled();
  });
});
