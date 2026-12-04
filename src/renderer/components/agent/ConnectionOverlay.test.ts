import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ConnectionOverlay } from './ConnectionOverlay';

const { useAgentTab, useStore } = vi.hoisted(() => ({
  useAgentTab: vi.fn(),
  useStore: vi.fn(() => ({ connectionHealth: {} })),
}));
vi.mock('../../agentTabStore', () => ({ useAgentTab }));
vi.mock('../../store', () => ({ useStore }));
vi.mock('../../events', () => ({ emitAgent: vi.fn() }));

function renderOverlay() {
  return renderToStaticMarkup(createElement(ConnectionOverlay, {
    tabId: 'agent',
    onRetry: vi.fn(),
  }));
}

it.each([
  ['recovering', 'Recovering…'],
  ['connecting', 'Reconnecting…'],
])('renders the %s phase as an inline loading status', (initPhase, label) => {
  useAgentTab.mockReturnValue({
    initStatus: 'starting',
    initPhase,
    recoveringConnection: true,
    initError: 'Previous connection failure',
  });

  const html = renderOverlay();
  expect(html).toContain('class="agent-loading" role="status"');
  expect(html).toContain('class="agent-loading-spinner"');
  expect(html).toContain(`class="agent-loading-text">${label}</span>`);
  expect(html).not.toMatch(/role="alert"|<strong|<button|Previous connection failure/);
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
