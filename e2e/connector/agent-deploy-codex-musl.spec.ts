import { connectToProject } from '../helpers';
import { makeShelfAppFixture, openCodexAgentTab, expect } from './agent-deploy-helpers';

const test = makeShelfAppFixture('shelf-agent-test-musl', { testMode: false });
test.setTimeout(120_000);

test('codex: musl remote fails loudly before transfer or spawn', async ({ shelfApp: { page } }) => {
  const runtime = await connectToProject(page);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 10_000 });

  await openCodexAgentTab(runtime);
  const overlay = runtime.locator('.agent-conn-overlay:visible');
  await expect(overlay).toContainText('Failed to start agent', { timeout: 60_000 });
  await expect(overlay).toContainText('Codex requires a glibc host');
});
