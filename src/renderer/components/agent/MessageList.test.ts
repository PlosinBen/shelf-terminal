// @vitest-environment jsdom
import { act, createElement, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentMessage, type AgentMsg } from '../AgentMessage';
import { alignLineDiff } from '../../utils/line-diff';
import {
  __resetStoreForTests as resetAgentTabs, appendChunk, initTab, setExecutionActive, setInitStatus, upsertMessage,
} from '../../agentTabStore';
import { __getSnapshotForTests, __resetStoreForTests, setProcessMemorySummary, setSettings } from '../../store';
import { MessageList } from './MessageList';

vi.mock('../../utils/line-diff', { spy: true });
vi.mock('../../storage/agent-history', () => ({
  loadAgentMessagesLatest: async () => [],
  saveAgentMessagesDelta: async () => {},
}));

const tabId = 'agent-tab';
const composerRef = { current: null };
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom provides DOM APIs without a layout engine.
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.useFakeTimers();
  __resetStoreForTests();
  initTab(tabId, { sessionId: 'agent-session', provider: 'codex' });
  setInitStatus(tabId, 'ready');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  resetAgentTabs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderList(visible: boolean, onRender = vi.fn()) {
  act(() => root.render(createElement(Profiler, {
    id: 'messages', onRender, children: createElement(MessageList, { tabId, visible, composerRef }),
  })));
  return onRender;
}

it('skips unchanged cards and their rebuilt nested arrays as a sibling streams', () => {
  const label = vi.fn(() => 'Nested tool');
  upsertMessage(tabId, { id: 'tool', type: 'fold_code', timestamp: 1, get label() { return label(); } });
  upsertMessage(tabId, { id: 'child', parentToolUseId: 'tool', type: 'note', content: 'Child', timestamp: 2 });
  upsertMessage(tabId, {
    id: 'diff', type: 'fold_diff', label: 'File Diff', timestamp: 3,
    body: { diff: { oldString: 'before', newString: 'after' } },
  });
  setExecutionActive(tabId, true);
  renderList(false);
  expect(container.querySelector('.agent-diff-sbs')).not.toBeNull();
  expect(alignLineDiff).toHaveBeenCalledTimes(1);
  const initialLabelReads = label.mock.calls.length;
  expect(initialLabelReads).toBeGreaterThan(0);

  act(() => {
    appendChunk(tabId, 'reply', 'New sibling text', 'text');
    vi.advanceTimersByTime(50);
  });
  expect(container.textContent).toContain('New sibling text');
  expect(label).toHaveBeenCalledTimes(initialLabelReads);
  expect(alignLineDiff).toHaveBeenCalledTimes(1);
});

it('reuses alignment on a card update with the same diff and recomputes for new diff content', () => {
  const message: AgentMsg = {
    id: 'diff', type: 'fold_diff', label: 'File Diff', timestamp: 1,
    body: { diff: { oldString: 'before', newString: 'after' } },
  };
  const render = (value: AgentMsg) => act(() => root.render(createElement(AgentMessage, { message: value })));
  render(message);
  expect(alignLineDiff).toHaveBeenCalledTimes(1);

  render({ ...message, subtitle: 'updated subtitle' });
  expect(container.textContent).toContain('updated subtitle');
  expect(alignLineDiff).toHaveBeenCalledTimes(1);

  render({ ...message, body: { diff: { oldString: 'before', newString: 'revised' } } });
  expect(container.textContent).toContain('revised');
  expect(alignLineDiff).toHaveBeenCalledTimes(2);
});

it('skips unrelated global publishes while applying relevant settings changes', () => {
  const onRender = renderList(false);
  onRender.mockClear();

  act(() => setProcessMemorySummary({
    summarizedAt: '2026-12-12T00:00:00Z',
    app: { availability: 'available', memoryKiB: 100, excludedSources: 0 },
    connections: {}, tabs: {}, excludedSourceCount: 0,
  }));
  expect(onRender).not.toHaveBeenCalled();

  act(() => setSettings({ ...__getSnapshotForTests().settings, agentMessageGap: 12 }));
  expect(onRender).toHaveBeenCalled();
  expect(container.querySelector<HTMLElement>('.agent-messages')?.style.getPropertyValue('--agent-message-gap')).toBe('12px');
});

it('mounts the running indicator only while the executing view is visible', () => {
  setExecutionActive(tabId, true);
  const onRender = renderList(false);
  expect(container.querySelector('.agent-loading-spinner')).toBeNull();

  renderList(true, onRender);
  expect(container.querySelector('.agent-loading-spinner')).not.toBeNull();

  renderList(false, onRender);
  expect(container.querySelector('.agent-loading-spinner')).toBeNull();
});
