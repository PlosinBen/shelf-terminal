import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PtyShellStatePayload } from '../src/shared/terminal-shell-integration';
import { connectToProject, expect, test } from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });
test.skip(process.platform === 'win32', 'Uses a real zsh prompt');
test.skip(!fs.existsSync('/bin/zsh'), 'Requires /bin/zsh');

test('tracks live zsh command completion and cwd independently of init script controls', async ({ shelfApp: { page, userDataDir } }) => {
  const cwd = fs.realpathSync(userDataDir);
  const child = path.join(cwd, '新 #100%');
  fs.mkdirSync(child);
  const host = os.hostname().toLowerCase();
  await page.evaluate(({ cwd, host }) => window.shelfApi.project.add({
    name: 'OSC project', cwd, maxTabs: 4, connection: { type: 'local' }, terminalShell: '/bin/zsh',
    initScript: `printf '\\033]7;file://${host}/init-only\\007\\033]133;A\\007\\033]133;B\\007\\033]133;C\\007\\033]133;D;9\\007'`,
  }), { cwd, host });
  await page.reload();
  const stateEvents = 'phase2aShellStates';
  await page.evaluate(key => {
    const states: PtyShellStatePayload[] = [];
    Reflect.set(window, key, states);
    window.shelfApi.pty.onShellState(payload => states.push(payload));
  }, stateEvents);
  const runtime = await connectToProject(page);
  const states = () => runtime.evaluate(key => Reflect.get(window, key) as PtyShellStatePayload[], stateEvents);
  await expect.poll(async () => (await states()).at(-1)?.state).toMatchObject({ phase: 'input', cwd });
  expect(await states()).not.toContainEqual(expect.objectContaining({ state: expect.objectContaining({ cwd: '/init-only' }) }));
  expect((await states()).some(({ state }) => state.lastCommand || state.phase === 'running')).toBe(false);

  const terminal = runtime.locator('.xterm-helper-textarea:visible');
  await terminal.focus();
  await runtime.keyboard.insertText(`cd "${child}"; false`);
  await terminal.press('Enter');
  await expect.poll(async () => (await states()).at(-1)?.state).toMatchObject({
    phase: 'input', cwd: child, timing: 'command-start',
    lastCommand: { startedAt: expect.any(Number), endedAt: expect.any(Number), exitCode: 1 },
  });
  const completion = (await states()).at(-1)!.state.lastCommand!;
  expect(completion.endedAt).toBeGreaterThanOrEqual(completion.startedAt);

  await runtime.keyboard.insertText(
    `printf '\\033]133;D;5;aid=inner\\007\\033]133;A;aid=inner\\007\\033]7;file://${host}/nested-only\\007\\033]133;B;aid=inner\\007'`,
  );
  await terminal.press('Enter');
  await expect.poll(async () => (await states()).at(-1)?.state).toMatchObject({
    phase: 'input', cwd: child, lastCommand: { exitCode: 0 },
  });
  expect((await states()).some(({ state }) => state.cwd === '/nested-only' || state.lastExitCode === 5)).toBe(false);
});
