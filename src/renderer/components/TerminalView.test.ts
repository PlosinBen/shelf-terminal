// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ITerminalOptions } from '@xterm/xterm';
import { PTY_INIT_PRESENTATION_PHASE as phase, type PtyInitPresentationPhase } from '@shared/types';
import { PTY_DATA_SOURCE, type PtyDataSource } from '@shared/terminal-shell-integration';
import { __getSnapshotForTests, __resetStoreForTests, getTerminalLifecycleSliceSnapshot, setSettings } from '../store';
import { disposeTerminal, TerminalView } from './TerminalView';

const { terminals, webglAddons, MockTerminal, MockWebglAddon } = vi.hoisted(() => {
  class MockTerminal {
    options: ITerminalOptions;
    unicode = { activeVersion: '6' };
    cols = 80;
    rows = 24;
    loadAddon = vi.fn();
    open = vi.fn();
    attachCustomKeyEventHandler = vi.fn();
    onData = () => ({ dispose() {} });
    onResize = () => ({ dispose() {} });
    onScroll = () => ({ dispose() {} });
    parser = { registerCsiHandler: this.onScroll, registerEscHandler: this.onScroll };
    buffer = { onBufferChange: this.onScroll };
    registerLinkProvider = this.onScroll;
    write = vi.fn((_data: string, parsed?: () => void) => { parsed?.(); });
    refresh = vi.fn();
    focus = vi.fn();
    dispose = vi.fn();

    constructor(options: ITerminalOptions) {
      this.options = { ...options };
      terminals.push(this);
    }
  }

  class MockWebglAddon {
    loseContext?: () => void;
    dispose = vi.fn();
    onContextLoss(callback: () => void) {
      this.loseContext = callback;
    }

    constructor() {
      webglAddons.push(this);
    }
  }

  const terminals: MockTerminal[] = [];
  const webglAddons: MockWebglAddon[] = [];
  return { terminals, webglAddons, MockTerminal, MockWebglAddon };
});

vi.mock('@xterm/xterm', () => ({ Terminal: MockTerminal }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: MockWebglAddon }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit = vi.fn(); dispose() {} } }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { dispose() {} } }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class {} }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('../hooks/useAttachmentPaste', () => ({ useAttachmentPaste() {} }));

function ptyEvent<Args extends unknown[]>() {
  const callbacks = new Set<(...args: Args) => void>();
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((callback: (...args: Args) => void) => {
    callbacks.add(callback);
    return () => {
      callbacks.delete(callback);
      unsubscribe();
    };
  });
  return { subscribe, unsubscribe, emit: (...args: Args) => callbacks.forEach(callback => callback(...args)) };
}

const data = ptyEvent<[string, string, PtyDataSource]>();
const exit = ptyEvent<[string, number]>();
const initSent = ptyEvent<[string]>();
const initPhase = ptyEvent<[string, PtyInitPresentationPhase]>();
const shellState = ptyEvent<[import('@shared/terminal-shell-integration').PtyShellStatePayload]>();
const events = [data, exit, initSent, initPhase, shellState];
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('shelfApi', {
    pty: {
      onData: data.subscribe, onExit: exit.subscribe,
      onInitSent: initSent.subscribe, onInitPhase: initPhase.subscribe,
      onShellState: shellState.subscribe,
      spawn: vi.fn(async () => {}),
    },
  });
  __resetStoreForTests();
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root.unmount());
  disposeTerminal('a');
  disposeTerminal('b');
  terminals.length = 0;
  webglAddons.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderTabs(visibility: Record<string, boolean>) {
  act(() => root.render(Object.entries(visibility).map(([tabId, visible]) =>
    createElement(TerminalView, {
      key: tabId, tabId, visible, projectId: 'project', cwd: '/tmp', connection: { type: 'local' },
    }))));
}

it('pauses cursor blink while hidden and restores it on reactivation', () => {
  renderTabs({ a: false });
  const [terminal] = terminals;
  expect(terminal.options.cursorBlink).toBe(false);
  renderTabs({ a: true });
  expect(terminal.options.cursorBlink).toBe(true);
  renderTabs({ a: false });
  expect(terminal.options.cursorBlink).toBe(false);
});

it('loads WebGL only when visible and cancels stale retries on hide and disposal', () => {
  renderTabs({ a: true, b: false });
  expect(webglAddons).toHaveLength(1);
  expect(terminals[0].loadAddon).toHaveBeenCalledWith(webglAddons[0]);
  renderTabs({ a: false, b: false });
  expect(webglAddons[0].dispose).toHaveBeenCalledTimes(1);
  webglAddons[0].loseContext?.();
  vi.advanceTimersByTime(100);
  expect(webglAddons).toHaveLength(1);

  renderTabs({ a: true, b: false });
  const second = webglAddons[1];
  second.loseContext?.();
  second.loseContext?.();
  expect(second.dispose).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(100);
  expect(webglAddons).toHaveLength(3);

  webglAddons[2].loseContext?.();
  renderTabs({ a: false, b: false });
  vi.advanceTimersByTime(100);
  expect(webglAddons).toHaveLength(3);

  renderTabs({ a: true, b: false });
  const fourth = webglAddons[3];
  act(() => disposeTerminal('a'));
  expect(fourth.dispose).toHaveBeenCalledTimes(1);
  fourth.loseContext?.();
  vi.advanceTimersByTime(100);
  expect(webglAddons).toHaveLength(4);

  renderTabs({ b: true });
  webglAddons[4].loseContext?.();
  act(() => disposeTerminal('b'));
  vi.advanceTimersByTime(100);
  expect(webglAddons).toHaveLength(5);
});

it('shares one PTY subscription per event and routes each event to its tab', () => {
  renderTabs({ a: true, b: false });
  for (const event of events) expect(event.subscribe).toHaveBeenCalledTimes(1);
  const [first, second] = terminals;

  act(() => {
    data.emit('b', 'output', PTY_DATA_SOURCE.live);
    data.emit('unknown', 'ignored', PTY_DATA_SOURCE.live);
    exit.emit('a', 42);
    initSent.emit('b');
  });
  expect(first.write.mock.calls).toEqual([['\r\n[Process exited with code 42]\r\n']]);
  expect(second.write.mock.calls).toEqual([['output', expect.any(Function)]]);
  expect(getTerminalLifecycleSliceSnapshot().terminalInitPhases).toEqual({ a: phase.initializing, b: phase.ready });
  act(() => initPhase.emit('a', phase.ready));
  expect(getTerminalLifecycleSliceSnapshot().terminalInitPhases).toEqual({ a: phase.ready, b: phase.ready });

  renderTabs({ b: true });
  for (const event of events) expect(event.unsubscribe).not.toHaveBeenCalled();
  data.emit('a', 'ignored', PTY_DATA_SOURCE.live);
  expect(first.write).toHaveBeenCalledTimes(1);
  renderTabs({});
  for (const event of events) expect(event.unsubscribe).toHaveBeenCalledTimes(1);

  renderTabs({ b: true });
  for (const event of events) expect(event.subscribe).toHaveBeenCalledTimes(2);
  data.emit('b', 'after remount', PTY_DATA_SOURCE.replay);
  expect(second.write.mock.calls).toEqual([['output', expect.any(Function)], ['after remount', expect.any(Function)]]);
});

it('applies settings to both terminals and schedules a fit only for the visible one', () => {
  renderTabs({ a: true, b: false });
  vi.advanceTimersByTime(100);
  const [first, second] = terminals;
  const visibleFit = first.loadAddon.mock.calls[0][0].fit;
  const hiddenFit = second.loadAddon.mock.calls[0][0].fit;
  visibleFit.mockClear();
  hiddenFit.mockClear();

  const settings = __getSnapshotForTests().settings;
  act(() => setSettings({ ...settings, fontSize: settings.fontSize + 1, unicode11: true }));
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersToNextFrame();
  for (const terminal of terminals) {
    expect(terminal.options.fontSize).toBe(settings.fontSize + 1);
    expect(terminal.unicode.activeVersion).toBe('11');
  }
  expect(visibleFit).toHaveBeenCalledTimes(1);
  expect(hiddenFit).not.toHaveBeenCalled();
});
