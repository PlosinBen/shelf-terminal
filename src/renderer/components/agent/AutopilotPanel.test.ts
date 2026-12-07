import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { DelegationSnapshot, DelegationView } from '@shared/agent-delegation';
import { CLAUDE_PROVIDER } from '@shared/agent-providers';
import { AUTOPILOT, developmentGrants } from '@shared/autopilot';
import { setDelegations } from '../../delegationStore';
import { AutopilotPanel } from './AutopilotPanel';

vi.mock('../../delegationStore', async importOriginal => {
  const store = await importOriginal<typeof import('../../delegationStore')>();
  return { ...store, useDelegations: store.getDelegations };
});

afterEach(() => setDelegations([]));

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

function renderPanel() {
  return renderToStaticMarkup(createElement(AutopilotPanel, {
    owner: { parent: main, parentAvailable: true, grants: developmentGrants(), reportState: AUTOPILOT.REPORT_STATE.NORMAL },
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
  setDelegations([disconnected, connected]);
  const unavailable = renderPanel();
  expect(workerRow(unavailable, 'disconnected')).toContain('Unknown');
  expect(workerRow(unavailable, 'disconnected')).not.toContain('>Intervene</button>');
  expect(workerRow(unavailable, 'disconnected')).toContain('aria-label="Stop delegation for disconnected"');
  expect(workerRow(unavailable, 'connected')).toContain('>Intervene</button>');

  setDelegations([{ ...disconnected, spike: { ...disconnected.spike, available: true } }, connected]);
  const recovered = renderPanel();
  expect(workerRow(recovered, 'disconnected')).toContain('>Intervene</button>');
  expect(workerRow(recovered, 'connected')).toContain('>Intervene</button>');
});
