import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { DelegationSnapshot, DelegationView } from '@shared/agent-delegation';
import { CLAUDE_PROVIDER } from '@shared/agent-providers';
import { AUTOPILOT, developmentGrants } from '@shared/autopilot';
import { setAutopilotSnapshot, setDelegations } from '../../delegationStore';
import { AutopilotPanel } from './AutopilotPanel';

vi.mock('../../delegationStore', async importOriginal => {
  const store = await importOriginal<typeof import('../../delegationStore')>();
  return { ...store, useDelegations: store.getDelegations };
});

afterEach(() => {
  setDelegations([]);
  setAutopilotSnapshot({ parents: [], tasks: [] });
});

const main: DelegationView = {
  projectId: 'parent', agentViewId: 'parent-view', tabId: 'parent-tab',
  displayName: 'Parent', projectName: 'Parent project', cwd: '/parent',
  provider: CLAUDE_PROVIDER, worktree: false, available: true,
};

function worker(id: string, available: boolean): DelegationSnapshot {
  return {
    id, main, intervening: false, progress: '', resultState: null, delivery: null,
    spike: {
      projectId: id, agentViewId: id + '-view', tabId: id + '-tab',
      displayName: 'Worker', projectName: id, cwd: '/' + id,
      provider: CLAUDE_PROVIDER, worktree: true, available,
    },
    autopilot: { waiting: false, paused: false, ended: false, reports: [] },
  };
}

function registerWorkers(active: boolean, ...entries: DelegationSnapshot[]) {
  setAutopilotSnapshot({ parents: [], tasks: [{
    id: 'task', goal: 'Test worker controls', parent: main, active,
    workers: entries.map(({ id, spike }) => ({
      projectId: spike.projectId, agentViewId: spike.agentViewId, label: spike.projectName, delegationId: id,
    })),
  }] });
}

function renderPanel(parentAvailable = true) {
  return renderToStaticMarkup(createElement(AutopilotPanel, {
    owner: { parent: main, parentAvailable, grants: developmentGrants(), reportState: AUTOPILOT.REPORT_STATE.NORMAL },
    projectName: main.projectName,
    onConfirmStop: vi.fn(),
  }));
}

function workerRow(markup: string, id: string) {
  const row = markup.split('</section>').find(section => section.includes(`data-delegation-id="${id}"`));
  expect(row).toBeDefined();
  return row;
}

it('hides Intervene only for the Unknown worker and restores it when the worker is available', () => {
  const disconnected = worker('disconnected', false);
  const connected = worker('connected', true);
  registerWorkers(true, disconnected, connected);
  setDelegations([disconnected, connected]);
  const unavailable = renderPanel();
  expect(workerRow(unavailable, 'disconnected')).toContain('Unknown');
  expect(workerRow(unavailable, 'disconnected')).not.toContain('aria-label="Intervene"');
  expect(workerRow(unavailable, 'disconnected')).toContain('aria-label="Stop delegation for disconnected"');
  expect(workerRow(unavailable, 'connected')).toContain('aria-label="Intervene"');

  setDelegations([{ ...disconnected, spike: { ...disconnected.spike, available: true } }, connected]);
  const recovered = renderPanel();
  expect(workerRow(recovered, 'disconnected')).toContain('aria-label="Intervene"');
  expect(workerRow(recovered, 'connected')).toContain('aria-label="Intervene"');
});

it('keeps release available for each registered status and leaves only report actions on ended history', () => {
  const saved = worker('saved', false);
  const disconnected = worker('disconnected', false);
  disconnected.spike.connectionDead = true;
  const errored = worker('errored', false);
  errored.autopilot!.initError = 'Provider failed';
  const waiting = worker('waiting', false);
  waiting.autopilot!.waiting = true;
  const idle = worker('idle', true);
  const running = worker('running', true);
  running.spike.running = true;
  const intervention = worker('intervention', true);
  intervention.intervening = true;
  const suspended = worker('suspended', false);
  suspended.autopilot!.ended = true;
  const report = worker('report', false);
  report.autopilot!.ended = true;
  report.autopilot!.reports = [{ reportId: 'retained', delegationId: report.id, child: report.spike, summary: 'Retained report' }];
  const observed = [disconnected, errored, waiting, idle, running, intervention, suspended];
  registerWorkers(true, saved, ...observed);
  setDelegations([...observed, report]);

  const connected = renderPanel();
  const unavailable = renderPanel(false);
  for (const [id, status] of [
    ['saved', 'Unknown'], ['disconnected', 'Disconnected'], ['errored', 'Error'], ['waiting', 'Waiting'],
    ['idle', 'Idle'], ['running', 'Running'], ['intervention', 'User intervention'], ['suspended', 'Unknown'],
  ]) {
    expect(workerRow(unavailable, id)).toContain('>' + status + '</span>');
    expect(workerRow(unavailable, id)).toContain('aria-label="Stop delegation for ' + id + '"');
    expect(workerRow(unavailable, id)).not.toContain('autopilot-intervention');
  }
  expect(workerRow(connected, 'waiting')).toContain('disabled=""');
  expect(workerRow(connected, 'intervention')).toContain('aria-label="End intervention"');
  expect(workerRow(unavailable, 'report')).toContain('Send this report');
  expect(workerRow(unavailable, 'report')).not.toContain('Stop delegation');
});

it('shows saved coordination and execution status in the worker row', () => {
  const connected = worker('connected', true);
  const saved = worker('saved', false);
  registerWorkers(false, connected, saved);
  setDelegations([connected]);

  const markup = renderPanel(false);
  expect(markup).not.toContain('Task actions');
  expect(markup.match(/Test worker controls/g)).toHaveLength(2);
  expect(workerRow(markup, 'connected')).toContain('>Awaiting resume</span>');
  expect(workerRow(markup, 'connected')).toContain('Execution status: Idle');
  expect(workerRow(markup, 'saved')).not.toContain('Execution status');
  expect(workerRow(markup, 'saved')).toContain('Resume coordination for 2 workers');
});
