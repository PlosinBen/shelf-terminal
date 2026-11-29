import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CLAUDE_PROVIDER, FAKE_PROVIDER } from '@shared/agent-providers';
import { AgentProviderIcon } from './AgentProviderIcon';

it('identifies Claude with plain text rather than brand artwork', () => {
  const markup = renderToStaticMarkup(createElement(AgentProviderIcon, { provider: CLAUDE_PROVIDER }));
  expect(markup).toContain('>C</span>');
  expect(markup).toContain('aria-hidden="true"');
  expect(markup).not.toContain('<svg');
  expect(markup).not.toContain('mask-image');
});

it.each([undefined, FAKE_PROVIDER, 'unregistered-provider', 'toString'])('uses a decorative generic Agent icon for %s', provider => {
  const markup = renderToStaticMarkup(createElement(AgentProviderIcon, { provider }));
  expect(markup).toContain('<svg');
  expect(markup).toContain('aria-hidden="true"');
  expect(markup).not.toContain('mask-image');
});
