import { createAttentionOrder } from '@shared/attention';
import { expect, it } from 'vitest';
import { AUTOPILOT, developmentGrants } from '@shared/autopilot';
import { AGENT_STOP_RECOVERY_PHASE } from '@shared/types';
import type { DelegationSnapshot } from '@shared/agent-delegation';
import { agentReconnectPresentation } from './agent-connection-recovery';
import { attentionShortcutAction } from './attention-navigation';
import { collectAttention, moveAttentionSelection } from './attention-queue';
import { decideCommandPickerKey } from './components/CommandPicker';
import type { ReadonlyProjectRuntime } from './store-projects';

function project(id: string): ReadonlyProjectRuntime {
  return {
    id, name: id, cwd: '/' + id, connection: { type: 'local' },
    maxTabs: 5, initScript: null, envPlain: {}, defaultTabs: [], quickCommands: [],
    featureNoteDir: null, parentProjectId: null, worktreeBranch: null, baseBranch: null,
    agentViews: {}, activeTabIndex: 0, splitTabId: null, folderInvalid: false,
    tabs: [{ id: id + '-tab', type: 'agent', provider: 'claude', label: 'Claude',
      sessionId: id + '-view', hasUnread: false, muted: false }],
  };
}

const ready = {
  authRequired: null, pendingPermission: null, pendingPicker: null,
  initStatus: 'ready', initPhase: null, initError: null, recoveringConnection: false,
} as const;
const permission = { toolUseId: 'request', toolName: 'Write', input: {} };
const picker = { id: 'question', prompts: [] };
const emptyDelegations = { entries: [], parents: [], tasks: [] };

function worker(projectId: string) {
  return {
    projectId, agentViewId: projectId + '-view', tabId: 'stale-slot',
    projectName: projectId, displayName: 'Claude', cwd: '/' + projectId,
    provider: 'claude', worktree: true, available: false,
  };
}

it('collects visible decisions in preference order and excludes auth and detached blockers', () => {
  const tabs = [project('decision'), project('auth'), project('detached'), project('disconnected')];
  const items = collectAttention(tabs, ['detached'], id => {
    if (id === 'auth-tab') return { ...ready, authRequired: { provider: 'claude' }, pendingPermission: permission };
    if (id === 'disconnected-tab') return ready;
    return { ...ready, pendingPermission: permission, pendingPicker: picker };
  }, id => id === 'disconnected-tab', emptyDelegations);
  expect(items.map(item => [item.kind, item.projectId])).toEqual([
    ['permission', 'decision'], ['reconnect', 'disconnected'],
  ]);
});

it('identifies worker by project and saved view, and requires an actionable registered parent for fallback', () => {
  const main = worker('parent'), spike = worker('worker');
  const entry: DelegationSnapshot = {
    id: 'delegation', main, spike, progress: '', delivery: null, resultState: null, intervening: false,
    autopilot: { initError: 'Offline', waiting: true, ended: false, paused: false,
      reports: [{ child: spike, reportId: 'derived', delegationId: 'delegation', summary: 'Offline' }] },
  };
  const state = {
    entries: [entry],
    parents: [{ parent: main, grants: developmentGrants(), parentAvailable: true, reportState: AUTOPILOT.REPORT_STATE.NORMAL }],
    tasks: [{ parent: main, active: true, goal: 'Respond', id: 'task',
      workers: [{ ...spike, delegationId: entry.id, label: 'Worker' }] }],
  };
  const read = (projects: ReadonlyProjectRuntime[], source = state, detached: string[] = []) =>
    collectAttention(projects, detached, () => ready, () => false, source).map(item => item.destination);
  expect(read([project('parent'), project('worker')])).toEqual([{ tabId: 'worker-tab' }]);
  expect(read([project('parent')])).toEqual([{ parent: { projectId: main.projectId, agentViewId: main.agentViewId }, delegationId: entry.id }]);
  expect(read([project('parent')], { ...state, tasks: [] })).toEqual([]);
  expect(read([project('parent')], state, ['worker'])).toEqual([{ parent: { projectId: main.projectId, agentViewId: main.agentViewId }, delegationId: entry.id }]);
  expect(read([project('parent')], { ...state, entries: [{ ...entry, autopilot: { ...entry.autopilot!, initError: undefined } }] })).toEqual([]);
});

it('sorts by priority then observed FIFO and assigns new identities when a source returns', () => {
  const projects = [project('early'), project('late'), project('offline')];
  const read = (first: boolean, second: boolean) => collectAttention(projects, [], id => ({
    ...ready,
    pendingPermission: (id === 'early-tab' && first) || (id === 'late-tab' && second) ? permission : null,
  }), id => id === 'offline-tab', emptyDelegations);
  const order = createAttentionOrder();
  const initial = order(read(true, false));
  const oldSelection = initial[0].occurrence;
  expect(order(read(true, true).reverse()).map(item => item.projectId)).toEqual(['early', 'late', 'offline']);
  order(read(false, true));
  const current = order(read(true, true));
  expect(current.map(item => item.projectId)).toEqual(['late', 'early', 'offline']);
  expect(current.some(item => item.occurrence === oldSelection)).toBe(false);
  expect(moveAttentionSelection(current, oldSelection, 1)).toBe(current[0].occurrence);
  expect(moveAttentionSelection(current, null, -1)).toBe(current[2].occurrence);
  expect(moveAttentionSelection(current, current[1].occurrence, -1)).toBe(current[0].occurrence);
  expect(moveAttentionSelection([], oldSelection, 1)).toBeNull();
});

it('defers navigation and toggling to IME and consumes shortcut repeats without toggling', () => {
  for (const key of ['ArrowUp', 'ArrowDown', 'Enter', 'Escape']) {
    expect(decideCommandPickerKey(key, true)).toBe('none');
  }
  expect(attentionShortcutAction({ isComposing: true, repeat: false }, false)).toBe('pass');
  expect(attentionShortcutAction({ isComposing: false, repeat: false }, true)).toBe('pass');
  expect(attentionShortcutAction({ isComposing: false, repeat: true }, false)).toBe('consume');
  expect(attentionShortcutAction({ isComposing: false, repeat: false }, false)).toBe('toggle');
});

it('matches the manual Reconnect button across loss, in-progress, failed and quiet automatic recovery', () => {
  expect(agentReconnectPresentation(ready, true)).toBe('manual');
  expect(agentReconnectPresentation({ ...ready, initStatus: 'starting', recoveringConnection: true }, true)).toBe('reconnecting');
  expect(agentReconnectPresentation({ ...ready, initStatus: 'failed', recoveringConnection: true }, false)).toBe('manual');
  const automatic = { ...ready, initStatus: 'starting', initPhase: AGENT_STOP_RECOVERY_PHASE, recoveringConnection: true } as const;
  expect(agentReconnectPresentation(automatic, false)).toBe('hidden');
  expect(agentReconnectPresentation(automatic, true)).toBe('manual');
  expect(agentReconnectPresentation({ ...ready, initStatus: 'failed' }, false)).toBe('initialization');
});
