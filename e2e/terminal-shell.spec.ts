import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { launchElectron } from './launch-electron';
import { closeTestApp, connectToProject, readActiveTerminalText } from './helpers';

test.describe('canonical terminal shell', () => {
  test.skip(process.platform === 'win32', 'Fixture executable and commands require a Unix host');

  for (const scenario of ['default', 'override', 'missing', 'init failure'] as const) {
    test(`starts the selected interpreter or displays its startup error (${scenario})`, async () => {
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-shell-e2e-'));
      const executable = path.join(userDataDir, 'custom shell');
      if (scenario === 'override') {
        fs.writeFileSync(executable, '#!/bin/sh\nprintf "__OVERRIDE_STARTED__\\n"\nexec /bin/sh "$@"\n', { mode: 0o755 });
      }
      fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify({
        schemaVersion: 6,
        projects: [{
          id: 'shell-test', name: 'Shell test', cwd: userDataDir, connection: { type: 'local' },
          maxTabs: 4, initScript: scenario === 'init failure' ? 'false' : null,
          envPlain: {}, quickCommands: [], featureNoteDir: null,
          parentProjectId: null, worktreeBranch: null, baseBranch: null, agentViews: {},
          defaultTabs: [{ kind: 'terminal', name: 'Shell', cmd: "printf '__TAB_STARTED_%s__\\n' OK" }],
          ...(scenario === 'default' ? {} : { terminalShell: scenario === 'init failure' ? '/bin/bash' : executable }),
        }],
      }));
      const app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`] });
      try {
        const page = await connectToProject(await app.firstWindow());
        await expect(page.locator('.tab-bar .tab')).toHaveCount(1);
        await expect(page.locator('.terminal-loading')).toBeHidden();
        const terminal = () => readActiveTerminalText(page);
        if (scenario === 'missing') {
          await expect.poll(terminal).toContain('target executable is missing');
          const output = await terminal();
          expect(output).toContain('custom shell');
          expect(output).toContain('Project Edit');
          expect(output).toContain('Process exited with code 1');
          expect(output).not.toContain('__TAB_STARTED_OK__');
        } else if (scenario === 'init failure') {
          await expect.poll(terminal).toContain('project init script failed');
          await page.locator('.xterm-helper-textarea:visible').press('e');
          await page.keyboard.type('xit 7');
          await page.keyboard.press('Enter');
          await expect.poll(terminal).toContain('Process exited with code 7');
          expect(await terminal()).not.toContain('__TAB_STARTED_OK__');
        } else {
          await expect.poll(terminal).toContain('__TAB_STARTED_OK__');
          const output = await terminal();
          expect(output.match(/__TAB_STARTED_OK__/g)).toHaveLength(1);
          expect(output.includes('__OVERRIDE_STARTED__')).toBe(scenario === 'override');
        }
      } finally {
        try {
          await closeTestApp(app);
        } finally {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        }
      }
    });
  }
});
