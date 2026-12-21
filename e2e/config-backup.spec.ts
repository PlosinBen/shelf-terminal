import { test, expect, selectTheme, stubLocalFonts } from './helpers';
import fs from 'fs';
import path from 'path';
import { simpleGit } from 'simple-git';
import { expectPanelContrast, withPanelThemes } from './fixtures/panel-contrast';

test.use({ isolatedLocalHome: true, homeProjectDirectories: false });

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function pushBackupBranch(
  remote: string,
  workingDirectory: string,
  branch: string,
  files: Record<string, string>,
): Promise<void> {
  await simpleGit().clone(remote, workingDirectory);
  const git = simpleGit(workingDirectory);
  await git.addConfig('user.name', 'Backup E2E');
  await git.addConfig('user.email', 'backup-e2e@shelf.local');
  await git.checkout(['-b', branch]);
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(workingDirectory, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  await git.add(['-A']);
  await git.commit('seed backup source');
  await git.push(['-u', 'origin', branch]);
}

test('backup operation panel opens from the footer and resets to Back up after close', async ({ shelfApp: { page } }) => {
  const toggle = page.locator('.right-tab-btn[title="Backup"]');
  await expect(toggle).toBeVisible();

  await toggle.click();
  const panel = page.locator('.backup-view');
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveClass(/active/);

  const backupTab = panel.getByRole('tab', { name: 'Back up' });
  const importTab = panel.getByRole('tab', { name: 'Import' });
  await expect(backupTab).toHaveAttribute('aria-selected', 'true');
  await expect(panel.locator('.backup-config-form')).toBeVisible();

  await importTab.click();
  await expect(importTab).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByRole('heading', { name: 'Find a backup' })).toBeVisible();

  await panel.getByRole('button', { name: 'Close Backup' }).click();
  await expect(panel).toBeHidden();
  await expect(toggle).not.toHaveClass(/active/);

  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(backupTab).toHaveAttribute('aria-selected', 'true');
  await expect(panel.locator('.backup-config-form')).toBeVisible();
});

test('Settings no longer exposes a Backup tab', async ({ shelfApp: { page } }) => {
  await stubLocalFonts(page);
  await page.keyboard.press(`${modifier}+,`);
  const settings = page.locator('.settings-panel');
  await expect(settings).toBeVisible();
  await expect(settings.locator('.settings-tab', { hasText: 'Backup' })).toHaveCount(0);
});

test('Back up config saves, cancels edits, and clears through its single form', async ({ shelfApp }) => {
  const { page, userDataDir } = shelfApp;
  const bindingPath = path.join(userDataDir, 'config-backup.json');

  await page.locator('.right-tab-btn[title="Backup"]').click();
  const panel = page.locator('.backup-view');
  const form = panel.locator('.backup-config-form');
  await expect(form).toBeVisible();

  const remoteInput = form.getByLabel('Backup URL');
  const labelInput = form.getByLabel('Backup name');
  await expect(labelInput).not.toHaveValue('');

  // A label-only partial setting may persist for compatibility, but it remains
  // unconfigured and never enters the ready summary state.
  await labelInput.fill('partial-machine');
  await form.getByRole('button', { name: 'Save settings' }).click();
  await expect(form).toBeVisible();
  await expect(panel.locator('.backup-config-summary')).toHaveCount(0);
  expect(JSON.parse(fs.readFileSync(bindingPath, 'utf-8'))).toEqual({
    schemaVersion: 1,
    binding: { remoteUrl: '', machineLabel: 'partial-machine' },
  });

  await remoteInput.fill('/tmp/shelf-backup.git');
  await form.getByRole('button', { name: 'Save settings' }).click();
  const summary = panel.locator('.backup-config-summary');
  await expect(summary).toBeVisible();
  await expect(summary.getByText('/tmp/shelf-backup.git', { exact: true })).toHaveCount(0);
  expect(JSON.parse(fs.readFileSync(bindingPath, 'utf-8'))).toEqual({
    schemaVersion: 1,
    binding: { remoteUrl: '/tmp/shelf-backup.git', machineLabel: 'partial-machine' },
  });

  // Cancel restores the saved values without touching persistence.
  await summary.getByRole('button', { name: 'Edit backup settings' }).click();
  await form.getByLabel('Backup URL').fill('/tmp/unsaved.git');
  await form.getByLabel('Backup name').fill('unsaved-machine');
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(summary.getByText('/tmp/shelf-backup.git', { exact: true })).toHaveCount(0);
  await expect(summary).toContainText('partial-machine');
  expect(JSON.parse(fs.readFileSync(bindingPath, 'utf-8'))).toEqual({
    schemaVersion: 1,
    binding: { remoteUrl: '/tmp/shelf-backup.git', machineLabel: 'partial-machine' },
  });

  // Clear uses the same Save boundary; there is no independent Unbind action.
  await summary.getByRole('button', { name: 'Edit backup settings' }).click();
  await form.getByLabel('Backup URL').fill('');
  await form.getByLabel('Backup name').fill('');
  await form.getByRole('button', { name: 'Save settings' }).click();
  await expect(form).toBeVisible();
  expect(fs.existsSync(bindingPath)).toBe(false);
});

test('Back up preselects intent, blocks invalid Skills, and preserves unselected remote items', async ({ shelfApp }) => {
  const { page, userDataDir } = shelfApp;
  await selectTheme(page, 'catppuccin-latte');
  const remote = path.join(userDataDir, 'backup-remote.git');
  await simpleGit().raw(['init', '--bare', remote]);

  const seedSkill = (name: string, declaredName = name) => {
    const directory = path.join(userDataDir, 'skills', 'skills', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, 'SKILL.md'),
      `---\nname: ${declaredName}\ndescription: ${name} description\n---\n# ${name}\n`,
    );
    return directory;
  };
  const alpha = seedSkill('alpha');
  const beta = seedSkill('beta');
  seedSkill('broken', 'different-name');
  fs.writeFileSync(path.join(alpha, 'version.txt'), 'alpha-one');
  fs.writeFileSync(path.join(alpha, '.locked'), '');
  fs.writeFileSync(path.join(alpha, '.disabled'), '');
  fs.writeFileSync(path.join(beta, 'version.txt'), 'beta-one');
  fs.writeFileSync(
    path.join(userDataDir, 'mcp-servers.json'),
    JSON.stringify({ fs: { type: 'stdio', command: 'node' } }, null, 2),
  );
  fs.writeFileSync(
    path.join(userDataDir, 'config-backup.json'),
    JSON.stringify({ remoteUrl: remote, machineLabel: 'e2e-machine' }, null, 2),
  );
  fs.writeFileSync(
    path.join(userDataDir, 'config-backup-intent.json'),
    JSON.stringify(['skill:alpha', 'skill:broken'], null, 2),
  );

  await page.locator('.right-tab-btn[title="Backup"]').click();
  const panel = page.locator('.backup-view');
  const selection = panel.getByRole('region', { name: 'Backup selection' });
  await expect(selection).toContainText('Skills');
  await expect(selection).toContainText('MCP servers');
  await expect(panel.locator('.backup-totals')).toHaveText('1 selected · 1 will change');
  const alphaCheck = selection.getByRole('checkbox', { name: 'alpha', exact: true });
  const betaCheck = selection.getByRole('checkbox', { name: 'beta', exact: true });
  const brokenRow = selection.locator('.backup-item', { has: page.getByRole('checkbox', { name: 'broken' }) });
  await expect(alphaCheck).toBeChecked();
  await expect(betaCheck).not.toBeChecked();
  await expect(brokenRow.locator('input')).toBeDisabled();
  await expect(brokenRow).toContainText('Invalid');
  await expect.soft(brokenRow.getByText('Invalid', { exact: true })).toHaveCSS('color', 'rgb(76, 79, 105)');
  await expect(brokenRow).toContainText('does not match folder');

  await panel.getByRole('button', { name: 'Back up now' }).click();
  await expect(panel.locator('.backup-status-ok')).toHaveText('Backed up 1 item.');
  await expect.soft(panel.locator('.backup-status-ok')).toHaveCSS('color', 'rgb(49, 93, 37)');

  const appInstanceId = fs.readFileSync(path.join(userDataDir, 'app-instance-id'), 'utf-8').trim();
  const branch = `refs/heads/backup/${appInstanceId}`;
  const git = simpleGit(remote);
  const listFiles = async () => (await git.raw([
    'ls-tree', '-r', '--name-only', branch,
  ])).trim().split('\n').filter(Boolean);
  const firstFiles = await listFiles();
  expect(firstFiles).toEqual(expect.arrayContaining([
    'machine.json',
    'skills/alpha/SKILL.md',
    'skills/alpha/version.txt',
  ]));
  expect(firstFiles).not.toContain('skills/alpha/.locked');
  expect(firstFiles).not.toContain('skills/alpha/.disabled');
  expect(firstFiles).not.toContain('skills/beta/SKILL.md');

  await alphaCheck.uncheck();
  await betaCheck.check();
  fs.writeFileSync(path.join(alpha, 'version.txt'), 'alpha-two-not-selected');
  await panel.getByRole('button', { name: 'Back up now' }).click();
  await expect(panel.locator('.backup-status-ok')).toHaveText('Backed up 1 item.');

  expect(await git.raw(['show', `${branch}:skills/alpha/version.txt`])).toBe('alpha-one');
  expect(await git.raw(['show', `${branch}:skills/beta/version.txt`])).toBe('beta-one');
  expect(JSON.parse(fs.readFileSync(path.join(userDataDir, 'config-backup-intent.json'), 'utf-8')))
    .toEqual({ schemaVersion: 1, ids: ['skill:beta'] });

  await panel.getByRole('button', { name: 'Close Backup' }).click();
  await page.locator('.right-tab-btn[title="Backup"]').click();
  await expect(alphaCheck).not.toBeChecked();
  await expect(betaCheck).toBeChecked();
  await expect(brokenRow.locator('input')).toBeDisabled();
});

test('Import discovers pinned sources from an unsaved URL and labels selectable impact', async ({ shelfApp }) => {
  const { page, userDataDir } = shelfApp;
  const remote = path.join(userDataDir, 'import-remote.git');
  await simpleGit().raw(['init', '--bare', remote]);

  const appInstanceFile = path.join(userDataDir, 'app-instance-id');
  if (!fs.existsSync(appInstanceFile)) fs.writeFileSync(appInstanceFile, 'e2e-self-id\n');
  const appInstanceId = fs.readFileSync(appInstanceFile, 'utf-8').trim();

  const localAlpha = path.join(userDataDir, 'skills', 'skills', 'alpha');
  fs.mkdirSync(localAlpha, { recursive: true });
  fs.writeFileSync(
    path.join(localAlpha, 'SKILL.md'),
    '---\nname: alpha\ndescription: local alpha\n---\n',
  );

  await pushBackupBranch(
    remote,
    path.join(userDataDir, 'seed-source'),
    'backup/source-id',
    {
      'machine.json': JSON.stringify({ appInstanceId: 'source-id', machineLabel: 'source-machine' }),
      'skills/alpha/SKILL.md': '---\nname: alpha\ndescription: remote alpha\n---\n',
      'skills/beta/SKILL.md': '---\nname: beta\ndescription: remote beta\n---\n',
      'skills/broken/SKILL.md': '---\nname: wrong-name\n---\n',
      'mcp-servers.json': '{broken',
    },
  );
  await pushBackupBranch(
    remote,
    path.join(userDataDir, 'seed-self'),
    `backup/${appInstanceId}`,
    {
      'machine.json': JSON.stringify({ appInstanceId, machineLabel: 'self-machine' }),
      'skills/self-restore/SKILL.md': '---\nname: self-restore\ndescription: restore me\n---\n',
    },
  );

  expect(fs.existsSync(path.join(userDataDir, 'config-backup.json'))).toBe(false);
  await page.locator('.right-tab-btn[title="Backup"]').click();
  const panel = page.locator('.backup-view');
  await panel.getByRole('tab', { name: 'Import' }).click();
  const remoteInput = panel.getByLabel('Backup URL');
  await expect(remoteInput).toHaveValue('');
  await remoteInput.fill(remote);
  await panel.getByRole('button', { name: 'Find backups' }).click();

  const sourcePicker = panel.getByLabel('Backup source');
  await expect(sourcePicker.locator('option')).toContainText([
    'Choose a backup…',
    'self-machine (this machine)',
    'source-machine',
  ]);
  await sourcePicker.selectOption({ label: 'source-machine' });

  const selection = panel.locator('.backup-config-summary');
  // Materializing the pinned Git commit can exceed Playwright's 5s default on
  // a cold filesystem; wait for the completed import surface explicitly.
  await expect(selection).toBeVisible({ timeout: 15_000 });
  const alpha = selection.locator('.backup-item', { hasText: 'alpha' });
  const beta = selection.locator('.backup-item', { hasText: 'beta' });
  const broken = selection.locator('.backup-item', { hasText: 'broken' });
  await expect(alpha).toContainText('Modified');
  await expect(beta).toContainText('New');
  await expect(alpha.locator('input')).not.toBeChecked();
  await expect(beta.locator('input')).not.toBeChecked();
  await expect(broken.locator('input')).toBeDisabled();
  await expect(broken).toContainText('does not match folder');
  await expect(selection.locator('.import-category-issue')).toContainText(
    'mcp-servers.json is not valid JSON',
  );

  await selection.getByRole('button', { name: 'Select all' }).click();
  await expect(alpha.locator('input')).toBeChecked();
  await expect(beta.locator('input')).toBeChecked();
  await expect(broken.locator('input')).toBeDisabled();
  await expect(selection.locator('.backup-totals')).toHaveText('2 selected · 2 will change');

  await panel.getByRole('button', { name: 'Change backup source' }).click();
  await remoteInput.fill(`${remote}-edited`);
  await expect(sourcePicker).toHaveCount(0);
  await expect(panel.locator('.backup-config-summary')).toHaveCount(0);
});

test('Import replaces selected whole items, refreshes impact, and preserves failed selection', async ({ shelfApp }) => {
  const { page, userDataDir } = shelfApp;
  const remote = path.join(userDataDir, 'apply-import-remote.git');
  await simpleGit().raw(['init', '--bare', remote]);

  const seedLocalSkill = (name: string, description: string) => {
    const directory = path.join(userDataDir, 'skills', 'skills', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${description}\n---\n`,
    );
    return directory;
  };
  const shared = seedLocalSkill('shared', 'local shared');
  fs.writeFileSync(path.join(shared, 'old-only.txt'), 'remove me');
  fs.writeFileSync(path.join(shared, '.locked'), '');
  fs.writeFileSync(path.join(shared, '.disabled'), '');
  seedLocalSkill('unrelated', 'leave local');
  const mcpFile = path.join(userDataDir, 'mcp-servers.json');
  fs.writeFileSync(mcpFile, JSON.stringify({
    existing: { type: 'stdio', command: 'old' },
    untouched: { type: 'http', url: 'https://local.example' },
  }, null, 2));

  await pushBackupBranch(
    remote,
    path.join(userDataDir, 'seed-apply-source'),
    'backup/apply-source',
    {
      'machine.json': JSON.stringify({ appInstanceId: 'apply-source', machineLabel: 'apply-source' }),
      'skills/shared/SKILL.md': '---\nname: shared\ndescription: source shared\n---\n',
      'skills/shared/new-only.txt': 'source file',
      'skills/shared/.locked': 'source marker ignored',
      'skills/beta/SKILL.md': '---\nname: beta\ndescription: source beta\n---\n',
      'skills/beta/.disabled': 'source marker ignored',
      'mcp-servers.json': JSON.stringify({
        existing: { type: 'stdio', command: 'new' },
        'remote-extra': { type: 'stdio', command: 'extra' },
      }),
    },
  );

  await page.locator('.right-tab-btn[title="Backup"]').click();
  const panel = page.locator('.backup-view');
  await panel.getByRole('tab', { name: 'Import' }).click();
  await panel.getByLabel('Backup URL').fill(remote);
  await panel.getByRole('button', { name: 'Find backups' }).click();
  await panel.getByLabel('Backup source').selectOption({ label: 'apply-source' });

  const selection = panel.locator('.backup-config-summary');
  const row = (name: string) => selection.locator('.backup-item', { hasText: name });
  await row('shared').locator('input').check();
  await row('beta').locator('input').check();
  await row('existing').locator('input').check();
  await panel.getByRole('button', { name: 'Import 3 items' }).click();
  await expect(panel.locator('.backup-status-ok')).toHaveText('Imported 3 items; 3 changed.');

  await expect(selection.locator('.backup-totals')).toHaveText('0 selected');
  await expect(selection.getByRole('button', { name: /Skills/ })).toHaveAttribute('aria-expanded', 'false');
  await selection.getByRole('button', { name: /Skills/ }).click();
  await expect(row('shared').locator('input')).not.toBeChecked();
  await expect(row('beta')).not.toContainText(/New|Modified/);
  expect(fs.readFileSync(path.join(shared, 'new-only.txt'), 'utf-8')).toBe('source file');
  expect(fs.existsSync(path.join(shared, 'old-only.txt'))).toBe(false);
  expect(fs.existsSync(path.join(shared, '.locked'))).toBe(true);
  expect(fs.existsSync(path.join(shared, '.disabled'))).toBe(true);
  const beta = path.join(userDataDir, 'skills', 'skills', 'beta');
  expect(fs.existsSync(path.join(beta, '.locked'))).toBe(false);
  expect(fs.existsSync(path.join(beta, '.disabled'))).toBe(false);
  expect(fs.readFileSync(path.join(userDataDir, 'skills', 'skills', 'unrelated', 'SKILL.md'), 'utf-8'))
    .toContain('leave local');
  expect(JSON.parse(fs.readFileSync(mcpFile, 'utf-8'))).toEqual({
    existing: { type: 'stdio', command: 'new' },
    untouched: { type: 'http', url: 'https://local.example' },
  });

  await row('remote-extra').locator('input').check();
  fs.writeFileSync(mcpFile, '{broken local json');
  await panel.getByRole('button', { name: 'Import 1 item' }).click();
  const failure = panel.locator('.import-failure');
  await expect(failure).toContainText('Validation failed');
  await expect(failure).toContainText('Item: mcp:remote-extra');
  await expect(failure).toContainText('Rollback: Not needed');
  await expect(row('remote-extra').locator('input')).toBeChecked();
});

test.describe('custom command restore', () => {
  test('Import restores legacy skill command identity and editable instructions', async ({ shelfApp: { page, userDataDir } }) => {
    const remote = path.join(userDataDir, 'command-restore.git');
    await simpleGit().raw(['init', '--bare', remote]);
    const command = { version: 1, registrationId: 'ad1b0c23-6789-4123-8123-123456789abc', alias: 'restored-work', description: 'Restored workflow' };
    await pushBackupBranch(remote, path.join(userDataDir, 'seed-command'), 'backup/command-source', {
      'machine.json': JSON.stringify({ appInstanceId: 'command-source', machineLabel: 'command-source-machine' }),
      'skills/restored-flow/SKILL.md': '---\nname: restored-flow\ndescription: Restored fixture\n---\nRestored body',
      'skills/restored-flow/.shelf-command.json': JSON.stringify(command),
    });
    await page.locator('.right-tab-btn[title="Backup"]').click();
    const panel = page.locator('.backup-view');
    await panel.getByRole('tab', { name: 'Import' }).click();
    await panel.getByLabel('Backup URL').fill(remote);
    await panel.getByRole('button', { name: 'Find backups' }).click();
    await panel.getByLabel('Backup source').selectOption({ label: 'command-source-machine' });
    await panel.getByRole('checkbox', { name: 'restored-flow', exact: true }).check();
    await panel.getByRole('button', { name: 'Import 1 item' }).click();
    await expect(panel.locator('.backup-status-ok')).toHaveText('Imported 1 item; 1 changed.');
    const source = path.join(userDataDir, 'skills', 'skills', 'restored-flow');
    expect(JSON.parse(fs.readFileSync(path.join(source, '.shelf-command.json'), 'utf8'))).toEqual(command);
    await panel.getByRole('button', { name: 'Close Backup' }).click();
    await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await page.locator('.skills-list-item').click();
    await page.getByRole('complementary', { name: 'Skills' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByLabel('Add to slash command menu')).toHaveCount(0);
    await expect(page.locator('.skills-view .notes-textarea')).toHaveValue(/Restored body/);
  });
});

test('Backup A compares on open, previews both directions and retries without losing selection', async ({
  shelfApp: { page, app, userDataDir },
}, testInfo) => {
  test.setTimeout(60_000);
  await selectTheme(page, 'tokyo-night');
  const remote = path.join(userDataDir, 'comparison.git');
  const source = path.join(userDataDir, 'comparison-source');
  await simpleGit().raw(['init', '--bare', remote]);
  const idFile = path.join(userDataDir, 'app-instance-id');
  if (!fs.existsSync(idFile)) fs.writeFileSync(idFile, 'comparison-self\n');
  const appInstanceId = fs.readFileSync(idFile, 'utf8').trim();
  const branch = `backup/${appInstanceId}`;
  const skill = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n`;
  const addLocal = (name: string, description: string) => {
    const directory = path.join(userDataDir, 'skills', 'skills', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'SKILL.md'), skill(name, description));
    return directory;
  };
  const alpha = addLocal('alpha', 'Local workflow with a longer description that wraps in the panel.');
  addLocal('same', 'Same in both copies');
  addLocal('new-local-skill-with-a-long-name', 'Only local');
  addLocal('broken', 'Invalid locally');
  fs.writeFileSync(path.join(userDataDir, 'skills', 'skills', 'broken', 'SKILL.md'), skill('wrong', 'Invalid'));
  fs.writeFileSync(path.join(alpha, 'local-only.txt'), 'Local helper\n');
  fs.writeFileSync(path.join(userDataDir, 'mcp-servers.json'), JSON.stringify({
    docs: { type: 'http', url: 'https://local.example/?token=local-secret', headers: { Authorization: 'local-secret' } },
  }));
  await pushBackupBranch(remote, source, branch, {
    'machine.json': JSON.stringify({ appInstanceId, machineLabel: 'comparison-mac' }),
    'skills/alpha/SKILL.md': skill('alpha', 'Remote workflow'),
    'skills/alpha/remote-only.txt': 'Remote helper\n',
    'skills/same/SKILL.md': skill('same', 'Same in both copies'),
    'skills/new-remote/SKILL.md': skill('new-remote', 'Only remote'),
    'mcp-servers.json': JSON.stringify({
      docs: { type: 'stdio', command: 'remote-secret', args: ['remote-secret'], env: { TOKEN: 'remote-secret' } },
    }),
  });
  fs.writeFileSync(path.join(userDataDir, 'config-backup.json'), JSON.stringify({ remoteUrl: remote, machineLabel: 'comparison-mac' }));
  fs.writeFileSync(path.join(userDataDir, 'config-backup-intent.json'), JSON.stringify(['skill:alpha', 'skill:same']));
  const panel = page.getByRole('complementary', { name: 'Backup', exact: true });
  const screenshot = (name: string, area = panel) =>
    area.screenshot({ path: testInfo.outputPath(name + '.png'), animations: 'disabled', scale: 'css' });
  await page.locator('.right-tab-btn[title="Backup"]').click();
  const refresh = panel.getByRole('button', { name: 'Refresh comparison' });
  const alphaCheck = panel.getByRole('checkbox', { name: 'alpha', exact: true });
  const sameCheck = panel.getByRole('checkbox', { name: 'same', exact: true });
  const backupRun = panel.getByRole('button', { name: 'Back up now' });
  const backupDiff = panel.getByRole('button', { name: 'Modified · View diff for alpha' });
  await expect(backupDiff).toBeVisible({ timeout: 15_000 });
  await expect(panel.locator('.backup-totals')).toHaveText('2 selected · 1 will change');
  const resize = panel.getByRole('separator', { name: 'Resize Backup' });
  await expect(panel).toHaveCSS('width', '400px');
  const modified = backupDiff.getByText('Modified', { exact: true });
  await expect(modified).toBeVisible();
  const invalid = panel.getByText('Invalid', { exact: true });
  const newItem = panel.getByText('New', { exact: true });
  const selectedTab = panel.getByRole('tab', { selected: true });
  await withPanelThemes(page, async label => {
    await selectedTab.hover();
    await expectPanelContrast(selectedTab, label + ' hovered Backup tab');
    await expectPanelContrast(selectedTab, label + ' hovered Backup tab', 'selection');
    await backupDiff.hover();
    await expectPanelContrast(modified, label + ' hovered Modified');
    await expectPanelContrast(modified, label + ' hovered Modified', 'dot');
    for (const badge of [invalid, newItem]) {
      await expectPanelContrast(badge, label + ' Backup status');
      await expectPanelContrast(badge, label + ' Backup status', 'dot');
    }
    const invalidCheckbox = panel.getByRole('checkbox', { name: 'broken' });
    await expect(invalidCheckbox).toBeDisabled();
    await expect(invalidCheckbox).toHaveCSS('opacity', '0.5');
    await expect(invalidCheckbox).toHaveCSS('cursor', 'default');
  });
  await page.mouse.move(1, 1);
  await screenshot('backup-400');
  const modifiedBackground = await backupDiff.evaluate(button => getComputedStyle(button).backgroundColor);
  await backupDiff.hover();
  await expect(backupDiff).not.toHaveCSS('background-color', modifiedBackground);
  await page.mouse.move(0, 0);
  await resize.dispatchEvent('mousedown', { button: 0, clientX: 400 });
  await page.dispatchEvent('body', 'mousemove', { clientX: 460 });
  await page.dispatchEvent('body', 'mouseup', { clientX: 460 });
  await expect(panel).toHaveCSS('width', '340px');
  await screenshot('backup-340');
  await resize.press('Home');
  await expect(panel).toHaveCSS('width', '280px');
  await screenshot('backup-280');
  await panel.getByRole('button', { name: 'Show details for alpha' }).press('Enter');
  await expect(panel.getByText('Local workflow with a longer description that wraps in the panel.')).toBeVisible();
  await screenshot('backup-description-280');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 400));
  await expect(backupRun).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole('checkbox', { name: 'docs', exact: true })).toBeInViewport();
  await screenshot('backup-short-280');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 760));

  await backupDiff.press('Enter');
  let dialog = page.getByRole('dialog', { name: 'Diff for alpha' });
  await expect(dialog).toContainText('Backup before');
  await expect(dialog).toContainText('Replacing this whole Skill removes');
  await expect(dialog.getByRole('heading', { name: /remote-only.txt removed/ })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: /local-only.txt added/ })).toBeVisible();
  await screenshot('backup-diff-unified', dialog);
  const unified = dialog.getByRole('button', { name: 'Unified' });
  await unified.focus();
  await expect(unified).toBeFocused();
  const removed = dialog.getByText('removed', { exact: true });
  const previewModified = dialog.getByText('modified', { exact: true });
  await withPanelThemes(page, async label => {
    await unified.hover();
    await expectPanelContrast(unified, label + ' hovered Backup Unified');
    await expectPanelContrast(unified, label + ' hovered Backup Unified', 'selection');
    await expectPanelContrast(unified, label + ' focused Backup Unified', 'focus');
    for (const badge of [removed, previewModified]) {
      await expectPanelContrast(badge, label + ' preview status');
      await expectPanelContrast(badge, label + ' preview status', 'dot');
    }
    if (label === 'Catppuccin Latte') await screenshot('backup-diff-latte-focus', dialog);
  });
  await page.keyboard.press('Escape');
  await expect(backupDiff).toBeFocused();

  const remoteSkill = path.join(source, 'skills', 'alpha', 'SKILL.md');
  fs.writeFileSync(remoteSkill, skill('alpha', 'Remote workflow changed during review'));
  const git = simpleGit(source);
  await git.add(['-A']);
  await git.commit('change destination during review');
  await git.push(['origin', branch]);
  await backupRun.click();
  await expect(panel.getByRole('alert')).toContainText('changed since comparison');
  await alphaCheck.uncheck();
  addLocal('added-during-refresh', 'Must not be preselected');
  const mcpGroup = panel.getByRole('button', { name: /MCP servers/ });
  await mcpGroup.click();
  await refresh.click();
  await expect(refresh).toBeEnabled({ timeout: 15_000 });
  await expect(panel.getByRole('checkbox', { name: 'added-during-refresh', exact: true })).not.toBeChecked();
  await expect(alphaCheck).not.toBeChecked();
  await expect(sameCheck).toBeChecked();
  await expect(mcpGroup).toHaveAttribute('aria-expanded', 'false');
  await expect(mcpGroup).toContainText('1 modified');

  const moved = remote + '-unavailable';
  fs.renameSync(remote, moved);
  try {
    await refresh.click();
    await expect(panel.getByRole('alert')).toContainText('Could not compare with the backup');
    await expect(backupRun).toBeDisabled();
    await expect(sameCheck).toBeChecked();
    await screenshot('backup-comparison-failed');
  } finally {
    fs.renameSync(moved, remote);
  }
  await refresh.click();
  await expect(backupRun).toBeEnabled();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(alphaCheck).not.toBeChecked();
  await expect(sameCheck).toBeChecked();

  await panel.getByRole('tab', { name: 'Import' }).click();
  await panel.getByRole('button', { name: 'Find backups' }).click();
  await panel.getByLabel('Backup source').selectOption({ label: 'comparison-mac (this machine)' });
  await expect(panel.getByRole('region', { name: 'Import selection' })).toBeVisible();
  await expect(alphaCheck).not.toBeChecked();
  await screenshot('import-280');
  const importDiff = panel.getByRole('button', { name: 'Modified · View diff for alpha' });
  await expect(importDiff.getByText('Modified', { exact: true })).toBeVisible();
  await alphaCheck.check();
  const localOnly = path.join(alpha, 'local-only.txt');
  fs.writeFileSync(localOnly, 'Local edit before preview\n');
  fs.writeFileSync(remoteSkill, skill('alpha', 'Remote revision after choosing source'));
  await git.add(['-A']);
  await git.commit('advance pinned source branch');
  await git.push(['origin', branch]);

  await importDiff.click();
  dialog = page.getByRole('dialog', { name: 'Diff for alpha' });
  await expect(dialog.getByRole('alert')).toContainText('Preview unavailable');
  await screenshot('import-preview-stale', dialog);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  const review = panel.getByRole('button', { name: 'Review current comparison' });
  await expect(review).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Import 1 item' })).toBeDisabled();

  const cacheConfig = path.join(userDataDir, 'config-backup-repo', '.git', 'config');
  const savedConfig = fs.readFileSync(cacheConfig);
  fs.writeFileSync(cacheConfig, '[broken git config');
  try {
    await review.click();
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(panel.getByRole('alert')).not.toContainText('Preview unavailable');
    await expect(review).toBeEnabled();
    await alphaCheck.uncheck();
    await alphaCheck.check();
    await expect(review).toBeEnabled();
    await expect(panel.getByRole('button', { name: 'Import 1 item' })).toBeDisabled();
    await expect(panel.locator('.backup-totals')).toHaveText('1 selected · Changes unknown');
    await screenshot('import-review-failed');
  } finally {
    fs.writeFileSync(cacheConfig, savedConfig);
  }

  await review.click();
  await expect(review).toBeHidden();
  await expect(alphaCheck).toBeChecked();
  await expect(importDiff).toBeEnabled();
  expect(fs.readFileSync(localOnly, 'utf8')).toBe('Local edit before preview\n');
  await importDiff.press('Enter');
  await expect(dialog).toContainText('Local edit before preview');
  await expect(dialog).toContainText('Remote workflow changed during review');
  await expect(dialog).not.toContainText('Remote revision after choosing source');
  await screenshot('import-review-recovered', dialog);
  await expect(dialog).toContainText('Local before');
  await expect(dialog.getByRole('heading', { name: /local-only.txt removed/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Split', exact: true }).click();
  await expect(dialog.getByLabel('Before').first()).toBeVisible();
  await screenshot('import-diff-split', dialog);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(importDiff).toBeFocused();
  await panel.getByRole('button', { name: 'Modified · View diff for docs' }).click();
  const mcpDiff = page.getByRole('dialog', { name: 'Diff for docs' });
  await expect(mcpDiff).toContainText('[redacted]');
  await expect(mcpDiff).not.toContainText(/remote-secret|local-secret/);
  await screenshot('import-mcp-diff-masked', mcpDiff);
  await mcpDiff.getByRole('button', { name: 'Close', exact: true }).click();

  await alphaCheck.check();
  fs.writeFileSync(path.join(alpha, 'local-only.txt'), 'Changed after preview\n');
  const importRun = panel.getByRole('button', { name: 'Import 1 item' });
  await importRun.click();
  await expect(panel.getByRole('alert')).toContainText('changed since comparison');
  expect(fs.readFileSync(path.join(alpha, 'local-only.txt'), 'utf8')).toBe('Changed after preview\n');
  await panel.getByRole('button', { name: 'Review current comparison' }).click();
  await expect(importRun).toBeEnabled();
  await expect(alphaCheck).toBeChecked();
  await importRun.click();
  await expect(panel.getByRole('status')).toContainText('Imported 1 item; 1 changed.');
  expect(fs.existsSync(path.join(alpha, 'local-only.txt'))).toBe(false);
});
