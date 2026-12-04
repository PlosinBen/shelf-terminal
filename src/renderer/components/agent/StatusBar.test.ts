import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CLAUDE_PROVIDER } from '@shared/agent-providers';
import { StatusBar } from './StatusBar';

// The client stores omit server snapshots. Supply them at the hook boundary
// while rendering the real status fields and history action.
vi.mock('../../agentTabStore', () => ({ useAgentTab: () => undefined }));
vi.mock('../../store', () => ({ useStore: () => ({ settings: { showMemoryUsage: false } }) }));

it('renders status fields in their own wrapping group beside Clear History', () => {
  const html = renderToStaticMarkup(createElement(StatusBar, {
    tabId: 'status-bar-test',
    provider: CLAUDE_PROVIDER,
    visible: true,
    focusComposer: () => {},
  }));

  expect(html).toMatch(
    /<div class="agent-status-bar"><div class="agent-status-fields">.*agent-status-state.*agent-status-seg.*<\/div><span class="agent-clear-history-trigger"/,
  );
  expect(html).toContain('>Clear History</button>');
});
