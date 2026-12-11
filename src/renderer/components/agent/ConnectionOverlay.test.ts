import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AGENT_STOP_RECOVERY_PHASE } from '@shared/types';
import { ConnectionOverlay } from './ConnectionOverlay';

const { useAgentTab, useTabConnectionHealth } = vi.hoisted(() => ({
  useAgentTab: vi.fn(),
  useTabConnectionHealth: vi.fn(),
}));
vi.mock('../../agentTabStore', () => ({ useAgentTab }));
vi.mock('../../store', () => ({ useTabConnectionHealth }));
vi.mock('../../events', () => ({ emitAgent: vi.fn() }));

function renderOverlay() {
  return renderToStaticMarkup(createElement(ConnectionOverlay, {
    tabId: 'agent',
    onRetry: vi.fn(),
  }));
}

it('renders manual reconnect as an inline loading status', () => {
  useAgentTab.mockReturnValue({
    initStatus: 'starting',
    initPhase: 'connecting',
    recoveringConnection: true,
    initError: 'Previous connection failure',
  });

  const html = renderOverlay();
  expect(html).toContain('class="agent-loading" role="status"');
  expect(html).toContain('class="agent-loading-spinner"');
  expect(html).toContain('class="agent-loading-text">Reconnecting…</span>');
  expect(html).not.toMatch(/role="alert"|<strong|<button|Previous connection failure/);
});

it('keeps automatic stop recovery quiet while dispatcher health is available', () => {
  useAgentTab.mockReturnValue({
    initStatus: 'starting',
    initPhase: AGENT_STOP_RECOVERY_PHASE,
    recoveringConnection: true,
  });
  expect(renderOverlay()).toBe('');
});

it('keeps the failure reason and Reconnect action in the connection alert', () => {
  useAgentTab.mockReturnValue({
    initStatus: 'failed',
    recoveringConnection: true,
    initError: 'Connection could not be restored',
  });

  const html = renderOverlay();
  expect(html).toContain('class="agent-connection-banner" role="alert"');
  expect(html).toContain('<strong>Connection lost</strong>');
  expect(html).toContain('Connection could not be restored');
  expect(html).toContain('>Reconnect</button>');
});
