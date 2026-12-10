import { connectToProject, modalDismissed, projectContents, shelfModalPanel, test, expect } from './helpers';
import type { Page } from '@playwright/test';
import { IPC } from '../src/shared/ipc-channels';
import { PROJECT_MUTATION } from '../src/shared/project-mutations';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
async function setup(page: Page) {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await expect(page.locator('.fp-browser-path')).toContainText('/');
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible();
  await expect(page.locator('.sidebar-item')).toHaveCount(1);
  return (await page.evaluate(() => window.shelfApi.project.getAll()))[0];
}
async function edit(page: Page) {
  await page.locator('.sidebar-item').first().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit', exact: true }).click();
  const panel = await shelfModalPanel(page, '.project-edit-panel');
  await expect(panel).toBeVisible();
  return panel;
}

test('Project Edit persists and revokes read-only consultation grants', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const project = await setup(page);
  const panel = await edit(page);
  const group = panel.getByRole('group', { name: 'Read-only consultation' });
  const codex = group.getByRole('checkbox', { name: 'Codex', exact: true });
  const claude = group.getByRole('checkbox', { name: 'Claude', exact: true });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  const persisted = async () => {
    const doc = JSON.parse(await readFile(join(userDataDir, 'projects.json'), 'utf8'));
    return doc.projects.find((entry: { id: string }) => entry.id === project.id).consultationProviders;
  };
  await expect(group.getByRole('checkbox', { checked: true })).toHaveCount(0);
  expect(await persisted()).toBeUndefined();
  await codex.check();
  await claude.check();
  await group.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('project-consultation.png') });
  await save.click();
  await modalDismissed(panel);
  expect(await persisted()).toEqual(['codex', 'claude']);

  await edit(page);
  await expect(codex).toBeChecked();
  await expect(claude).toBeChecked();
  await codex.uncheck();
  await claude.uncheck();
  await save.click();
  await modalDismissed(panel);
  expect(await persisted()).toEqual([]);
  await edit(page);
  await expect(group.getByRole('checkbox', { checked: true })).toHaveCount(0);
});

test('background unread updates preserve the Project editing draft', async ({ shelfApp: { app, page: shell } }) => {
  await setup(shell);
  const page = await connectToProject(shell);
  await expect(page.locator('.tab-bar .tab')).toHaveCount(1);
  await page.keyboard.press(`${modifier}+t`);
  await expect(page.locator('.tab-bar .tab')).toHaveCount(2);
  await page.waitForTimeout(500);
  await page.locator('.tab-bar .tab').first().click();
  await page.locator('.tab-bar .tab').nth(1).click();
  const tabId = await page.evaluate(() => [...(window as any).__shelfTerminalCache__.keys()][0] as string);
  const panel = await edit(shell);
  await panel.locator('.settings-input').first().fill('keep my draft');
  await (await projectContents(app, page)).evaluate((contents, { channel, tabId }) => {
    contents.send(channel, { tabId, data: 'background output\r\n' });
  }, { channel: IPC.PTY_DATA, tabId });
  await expect(page.locator('.tab-bar .tab').first().locator('.tab-badge')).toHaveCount(1);
  await expect(panel.locator('.settings-input').first()).toHaveValue('keep my draft');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(panel);
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0].name).toBe('keep my draft');
});

test('saving one editor field preserves background preferences and untouched fields', async ({ shelfApp: { page } }) => {
  const project = await setup(page);
  const created = await page.evaluate(({ id, kind }) => window.shelfApi.project.update(id, { kind, provider: 'claude' }), { id: project.id, kind: PROJECT_MUTATION.CREATE_AGENT_VIEW });
  if (!created.ok || !created.sessionId) throw new Error('Missing test Agent View');
  const panel = await edit(page);
  await panel.locator('.settings-input').first().fill('edited name');
  await page.evaluate(async ({ id, edit, report, sessionId }) => {
    await window.shelfApi.project.update(id, { kind: report, sessionId, report: { currentModel: 'background-model' } });
    await window.shelfApi.project.update(id, { kind: edit, edits: [{ field: 'initScript', before: null, value: 'background init' }] });
  }, { id: project.id, edit: PROJECT_MUTATION.EDIT, report: PROJECT_MUTATION.AGENT_REPORT, sessionId: created.sessionId });
  await expect(panel.locator('.settings-input').first()).toHaveValue('edited name');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).not.toBeVisible();
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0]).toMatchObject({
    name: 'edited name', initScript: 'background init', agentViews: { [created.sessionId]: { provider: 'claude', prefs: { model: 'background-model' } } },
  });
});

test('a cancelled pre-commit failure keeps the draft and permits retry', async ({ shelfApp: { app, page } }) => {
  const project = await setup(page);
  const panel = await edit(page);
  await panel.locator('.settings-input').first().fill('retry my draft');
  await app.evaluate(({ ipcMain, dialog }, channel) => {
    const update = (ipcMain as any)._invokeHandlers.get(channel);
    if (!update) throw new Error('Missing real update handler');
    let fail = true;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (...args) => {
      if (fail) {
        fail = false;
        await new Promise<void>(resolve => { (globalThis as any).__releaseEditFailure = resolve; });
        throw new Error('simulated pre-commit failure');
      }
      return update(...args);
    });
    (dialog as any).showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, IPC.PROJECT_UPDATE);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
  await expect(panel.locator('.settings-input').first()).toBeDisabled();
  await expect(panel.locator('.settings-close')).toBeDisabled();
  await expect(panel.locator('fieldset')).toHaveAttribute('inert', '');
  await expect.poll(() => app.evaluate(() => typeof (globalThis as any).__releaseEditFailure)).toBe('function');
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  await app.evaluate(() => (globalThis as any).__releaseEditFailure());
  await expect(panel.getByRole('alert')).toContainText('draft was kept');
  await expect(panel.getByRole('alert')).toContainText('simulated pre-commit failure');
  await expect(panel.locator('.settings-input').first()).toHaveValue('retry my draft');
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0].name).toBe(project.name);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).not.toBeVisible();
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0].name).toBe('retry my draft');
});

test('post-commit refresh retry does not resend the mutation', async ({ shelfApp: { app, page } }) => {
  await setup(page);
  const panel = await edit(page);
  await panel.locator('.settings-input').first().fill('saved once');
  await app.evaluate(({ ipcMain, dialog }, channels) => {
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, (...args: any[]) => any>;
    const update = handlers.get(channels.update)!;
    const getAll = handlers.get(channels.getAll)!;
    if (!update || !getAll) throw new Error('Missing real IPC handlers');
    let failRefresh = false;
    (globalThis as any).__editMutationCount = 0;
    ipcMain.removeHandler(channels.update);
    ipcMain.handle(channels.update, async (...args) => {
      (globalThis as any).__editMutationCount++;
      const result = await update(...args);
      failRefresh = true;
      return result;
    });
    ipcMain.removeHandler(channels.getAll);
    ipcMain.handle(channels.getAll, (...args) => {
      if (failRefresh) { failRefresh = false; throw new Error('research refresh failure'); }
      return getAll(...args);
    });
    (dialog as any).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, { update: IPC.PROJECT_UPDATE, getAll: IPC.PROJECT_GET_ALL });
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).not.toBeVisible();
  expect(await app.evaluate(() => (globalThis as any).__editMutationCount)).toBe(1);
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0].name).toBe('saved once');
});

test('same-field conflict keeps the draft and rejects the whole edit', async ({ shelfApp: { page } }, testInfo) => {
  const project = await setup(page);
  const panel = await edit(page);
  const fieldGap = () => panel.locator('fieldset').evaluate(node =>
    node.children[1].getBoundingClientRect().top - node.children[0].getBoundingClientRect().bottom);
  const initialFieldGap = await fieldGap();
  await panel.locator('.settings-input').first().fill('my draft');
  await panel.locator('.project-edit-textarea').first().fill('must not partially save');
  expect(await page.evaluate(({ id, kind, before }) => window.shelfApi.project.update(id, {
    kind, edits: [{ field: 'name', before, value: 'external name' }],
  }), { id: project.id, kind: PROJECT_MUTATION.EDIT, before: project.name })).toEqual({ ok: true });
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('changed');
  await expect(panel.getByRole('alert')).toBeVisible();
  expect(await fieldGap()).toBeCloseTo(initialFieldGap);
  const alertBox = await panel.getByRole('alert').boundingBox();
  const footerBox = await panel.locator('.project-edit-footer').boundingBox();
  const panelBox = await panel.boundingBox();
  expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(footerBox!.y + 1);
  expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(panelBox!.y + panelBox!.height);
  await panel.screenshot({ path: testInfo.outputPath('conflict.png') });
  await expect(panel.locator('.settings-input').first()).toHaveValue('my draft');
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0]).toMatchObject({ name: 'external name', initScript: null });
  await panel.getByRole('button', { name: 'Reset Changes', exact: true }).click();
  await expect(panel.locator('.settings-input').first()).toHaveValue('external name');
  await panel.locator('.settings-input').first().fill('reviewed name');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).not.toBeVisible();
});

test('invalid environment rows block Save and retain the draft until corrected', async ({ shelfApp: { page } }) => {
  const project = await setup(page);
  const panel = await edit(page);
  await panel.locator('.settings-input').first().fill('env draft');
  const add = panel.getByRole('button', { name: '+ Add Variable', exact: true });
  const keys = panel.getByPlaceholder('NAME', { exact: true });
  const values = panel.getByPlaceholder('value', { exact: true });
  for (let i = 0; i < 6; i++) await add.click();
  await keys.nth(0).fill('invalid-name');
  await keys.nth(1).fill('SHELF_RESERVED');
  await keys.nth(2).fill(' DUPLICATE ');
  await values.nth(2).fill(' first ');
  await keys.nth(3).fill('DUPLICATE');
  await values.nth(3).fill('second');
  await values.nth(4).fill('value without a name');

  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(panel).toBeVisible();
  await expect(keys.nth(0)).toBeFocused();
  await expect(keys.nth(0)).toHaveAccessibleDescription('Invalid variable name');
  await expect(keys.nth(1)).toHaveAccessibleDescription('Reserved by Shelf');
  await expect(keys.nth(2)).toHaveAccessibleDescription('Duplicate variable');
  await expect(keys.nth(3)).toHaveAccessibleDescription('Duplicate variable');
  await expect(keys.nth(4)).toHaveAccessibleDescription('Variable name is required');
  await expect(keys.nth(5)).not.toHaveAttribute('aria-invalid', 'true');
  await expect(keys.nth(2)).toHaveValue(' DUPLICATE ');
  await expect(values.nth(2)).toHaveValue(' first ');
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0]).toEqual(project);

  await keys.nth(0).fill('EMPTY_VALUE');
  await panel.getByTitle('Remove variable').nth(1).click();
  await keys.nth(2).fill('ANOTHER');
  await keys.nth(3).fill('NAMED');
  await save.click();
  await expect(panel).not.toBeVisible();
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0]).toMatchObject({
    name: 'env draft',
    envPlain: { EMPTY_VALUE: '', DUPLICATE: ' first ', ANOTHER: 'second', NAMED: 'value without a name' },
  });
});

test('incomplete quick commands block Save and preserve existing commands and draft text', async ({ shelfApp: { page } }) => {
  const project = await setup(page);
  const existing = { label: ' Existing ', command: ' echo old ', target: 'Old Terminal' };
  const existingEnv = { PATH: ' /existing/bin ', EMPTY: '' };
  expect(await page.evaluate(({ id, kind, before, existing }) => window.shelfApi.project.update(id, {
    kind, edits: [
      { field: 'quickCommands', before: before.quickCommands, value: [existing.command] },
      { field: 'envPlain', before: before.envPlain, value: existing.env },
    ],
  }), { id: project.id, kind: PROJECT_MUTATION.EDIT, before: project, existing: { command: existing, env: existingEnv } })).toEqual({ ok: true });
  await page.reload();
  const panel = await edit(page);
  const add = panel.getByRole('button', { name: '+ Add Command', exact: true });
  const labels = panel.getByPlaceholder('Label', { exact: true });
  const commands = panel.getByPlaceholder('command', { exact: true });
  await expect(labels.first()).toHaveValue(existing.label);
  for (let count = 2; count <= 5; count++) {
    await add.press('Enter');
    await expect(labels).toHaveCount(count);
  }
  await labels.nth(1).fill(' new command ');
  await commands.nth(2).fill(' echo new ');
  await panel.locator('.quick-command-target').nth(3).selectOption('Terminal');

  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(panel).toBeVisible();
  await expect(commands.nth(1)).toBeFocused();
  await expect(commands.nth(1)).toHaveAccessibleDescription('Command is required');
  await expect(labels.nth(2)).toHaveAccessibleDescription('Label is required');
  await expect(labels.nth(3)).toHaveAccessibleDescription('Label is required');
  await expect(commands.nth(3)).toHaveAccessibleDescription('Command is required');
  await expect(labels.nth(4)).not.toHaveAttribute('aria-invalid', 'true');
  await expect(labels.nth(1)).toHaveValue(' new command ');
  await expect(commands.nth(2)).toHaveValue(' echo new ');
  expect((await page.evaluate(() => window.shelfApi.project.getAll()))[0].quickCommands).toEqual([existing]);

  await commands.nth(1).fill('echo label');
  await labels.nth(2).fill('New');
  await panel.getByTitle('Remove command').nth(3).click();
  await save.click();
  await expect(panel).not.toBeVisible();
  const saved = (await page.evaluate(() => window.shelfApi.project.getAll()))[0];
  expect(saved.envPlain).toEqual(existingEnv);
  expect(saved.quickCommands).toEqual([
    existing,
    { label: ' new command ', command: 'echo label', target: 'current' },
    { label: 'New', command: ' echo new ', target: 'current' },
  ]);
});

test('Project Edit saves worker authorization independently of consultation', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  await page.setViewportSize({ width: 1100, height: 950 });
  const project = await setup(page);
  const panel = await edit(page);
  const toggle = panel.getByRole('checkbox', { name: 'Allow Autopilot to create worktrees' });
  const workers = panel.getByRole('group', { name: 'Allowed Autopilot worker providers' });
  const consultation = panel.getByRole('group', { name: 'Read-only consultation' });
  const workerCodex = workers.getByRole('checkbox', { name: 'Codex', exact: true });
  const consultClaude = consultation.getByRole('checkbox', { name: 'Claude', exact: true });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await expect(workers).toBeHidden();
  await toggle.check();
  await expect(workers.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await workerCodex.check();
  await consultClaude.check();
  await expect(consultation.getByRole('checkbox', { name: 'Codex', exact: true })).not.toBeChecked();
  await consultation.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: testInfo.outputPath('project-autopilot-providers.png') });
  await save.click();
  await modalDismissed(panel);
  const stored = async () => {
    const { projects } = JSON.parse(await readFile(join(userDataDir, 'projects.json'), 'utf8'));
    return projects.find((entry: { id: string }) => entry.id === project.id);
  };
  expect(await stored()).toMatchObject({
    autopilotCreateWorktrees: true, autopilotProviders: ['codex'], consultationProviders: ['claude'],
  });

  await edit(page);
  await expect(workerCodex).toBeChecked();
  await expect(consultClaude).toBeChecked();
  await toggle.uncheck();
  await expect(workers).toBeHidden();
  await save.click();
  await modalDismissed(panel);

  await edit(page);
  await expect(workers).toBeHidden();
  await toggle.check();
  await expect(workerCodex).toBeChecked();
  await workerCodex.uncheck();
  await save.click();
  await modalDismissed(panel);
  expect(await stored()).toMatchObject({
    autopilotCreateWorktrees: true, autopilotProviders: [], consultationProviders: ['claude'],
  });
});
