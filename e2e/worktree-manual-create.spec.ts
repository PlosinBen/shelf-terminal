import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import { ANTIGRAVITY_PROVIDER, CLAUDE_PROVIDER, CODEX_PROVIDER, COPILOT_PROVIDER } from '../src/shared/agent-providers';
import { execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { closeTestApp, shelfModalPanel, modalDismissed, stubLocalFonts, connectToProject, openAgentFromProject, openAgentTab, projectPage, selectedProjectPage, sendAgentPrompt, stopDelegationDialog, worktreePanel, globalRequestPanel, openAttentionAuthorization } from './helpers';
import { FAKE_TEST_ENV, FAKE_WORKTREE_MODEL } from '../src/agent-server/providers/fake/test-env';
import { DELEGATION } from '../src/shared/agent-delegation';
import { AUTOPILOT, developmentGrants } from '../src/shared/autopilot';
import { NOTE_ASSIGNMENT } from '../src/shared/note-assignment';
import { IPC } from '../src/shared/ipc-channels';
import { LINK_OPEN } from '../src/shared/link-open-intent';
import { CODEX_WORKER_PERMISSION } from '../src/shared/codex-worker-permission';
import { getTheme } from '../src/renderer/themes';

/**
 * User-initiated worktree create (the #entry pivot) — sidebar "New Worktree" →
 * WorktreeDialog with a feature-note picker. Proves: the picker lists configured
 * notes with their statuses; creating with a note migrates it into the worktree and
 * auto-connects; creating with "No note" leaves the base note untouched.
 *
 * A real temp git repo backs the base project so worktreeAdd cuts a real
 * worktree; the note-picker + migrate + auto-connect wiring is what this proves.
 * These assertions protect the user-visible cross-process handoff rather than
 * dialog implementation details. If they change, review the Worktree dialog,
 * proposal-tool contract, child-config boundary, and durable worktree context.
 */

const PROJECT_ID = 'wt-base-project';
const BASE_BRANCH = 'main';
const WORKER_FOCUS_CASE = 'background worker creation preserves the parent composer focus';
const NATIVE_WORKER_FOCUS_CASE = WORKER_FOCUS_CASE + ' in a native window';

async function blockAutopilotReplacement(app: ElectronApplication) {
  const restore = await app.evaluateHandle(({ app }) => {
    const mainRequire = process.getBuiltinModule('node:module')!.createRequire(app.getAppPath() + '/package.json');
    const mainFs: typeof import('node:fs') = mainRequire('node:fs');
    const mainPath: typeof import('node:path') = mainRequire('node:path');
    const filePath = mainPath.join(app.getPath('userData'), 'autopilot-tasks.json');
    const rename = mainFs.renameSync;
    mainFs.renameSync = (source, destination) => {
      if (destination === filePath) throw new Error('Injected Autopilot atomic replacement failure');
      rename(source, destination);
    };
    return () => { mainFs.renameSync = rename; };
  });

  return async () => {
    try {
      await restore.evaluate(unblock => unblock());
    } finally {
      await restore.dispose();
    }
  };
}

async function expectReadableTooltip(tooltip: Locator, label: string) {
  await expect(tooltip).toHaveText(label);
  await expect(tooltip).toBeVisible();
  const obstructions = await tooltip.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return Array.from(range.getClientRects()).flatMap(({ left, right, top, bottom }) => {
      const obstructions = new Set<string>();
      for (const x of [left + 0.5, (left + right) / 2, right - 0.5]) {
        for (const y of [top + 0.5, (top + bottom) / 2, bottom - 0.5]) {
          const topmost = document.elementFromPoint(x, y);
          if (!element.contains(topmost)) {
            obstructions.add(topmost ? topmost.tagName + '.' + topmost.className : 'outside viewport');
          }
        }
      }
      return [...obstructions];
    });
  });
  expect(obstructions, label + ' text is covered or clipped').toEqual([]);
}

async function resizeAutopilot(page: Page, width: number) {
  const sidebar = page.getByRole('complementary', { name: 'Autopilot' });
  const handle = (await sidebar.locator('.right-panel-resize-handle').boundingBox())!;
  const current = (await sidebar.boundingBox())!.width;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 25);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + current - width, handle.y + 25);
  await page.mouse.up();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(width);
}

function makeRepo(): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-wtm-repo-'));
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'e2e',
        GIT_AUTHOR_EMAIL: 'e2e@example.com',
        GIT_COMMITTER_NAME: 'e2e',
        GIT_COMMITTER_EMAIL: 'e2e@example.com',
      },
    });
  git(['init', '-b', BASE_BRANCH]);
  git(['commit', '--allow-empty', '-m', 'init']);
  return repo;
}

function seedNote(repo: string, rel: string, frontmatter: string) {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, frontmatter, 'utf-8');
}

function seedProject(
  userDataDir: string,
  repo: string,
  featureNoteDir?: string,
  includeDistractor = false,
  richParent = false,
) {
  const project = {
    id: PROJECT_ID,
    name: 'WT Base',
    cwd: repo,
    connection: { type: 'local' },
    maxTabs: 5,
    defaultAgentProvider: CLAUDE_PROVIDER,
    featureNoteDir,
    ...(richParent ? {
      defaultTabs: [{ name: 'Parent shell', cmd: 'echo parent' }, { name: 'Parent second shell' }],
      agentSessionIds: { [CLAUDE_PROVIDER]: 'parent-startup-session' },
      agentPrefs: { [CLAUDE_PROVIDER]: { model: 'parent-model' } },
    } : {}),
  };
  const projects = includeDistractor
    ? [project, {
        id: 'other-project',
        name: 'Other Project',
        cwd: path.dirname(repo),
        connection: { type: 'local' },
        maxTabs: 5,
      }]
    : [project];
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects), 'utf-8');
}

const NEW_WORKTREE_DIALOG = '.worktree-dialog:has(.worktree-dialog-body)';

async function dismissFixtureLoginPrompt(shell: Page) {
  const prompt = await globalRequestPanel(shell, '.external-url-intent-overlay');
  await expect(prompt).toBeVisible();
  await prompt.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
  await modalDismissed(prompt);
}

async function openNewWorktreeDialog(page: Page, { showLegacy = true } = {}): Promise<ReturnType<Page['locator']>> {
  await page.locator('.sidebar-item').first().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'New Worktree' }).click();
  const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
  await expect(dialog).toBeVisible({ timeout: 5_000 });
  const legacy = dialog.locator('summary').filter({ hasText: 'Legacy files' });
  if (showLegacy && await legacy.isVisible()) await legacy.click();
  return dialog;
}

function readLogText(userDataDir: string): string {
  const root = path.join(userDataDir, 'logs');
  if (!fs.existsSync(root)) return '';
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else files.push(abs);
    }
  };
  walk(root);
  return files.map((file) => fs.readFileSync(file, 'utf-8')).join('\n');
}

test.describe('user-initiated worktree create', () => {
  test.describe.configure({ timeout: 60_000 });

  let userDataDir: string;
  let repo: string;
  let app: ElectronApplication;
  let page: Page;
  const activeProject = () => selectedProjectPage(page);

  test.beforeEach(async ({}, testInfo) => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-wtm-e2e-'));
    repo = makeRepo();
    // Two notes of different status — BOTH must be pickable (status is shown, not
    // filtered): one in-progress + one cancelled.
    seedNote(repo, '.agent/features/demo.md', '---\ntype: feature\ntitle: Demo Feature\nstatus: in-progress\n---\n\n# Demo\n');
    seedNote(repo, '.agent/features/old.md', '---\ntype: feature\ntitle: Old Feature\nstatus: cancelled\n---\n');
    const title = testInfo.titlePath.join(' ');
    if (title.includes('Autopilot keeps') || title.includes('hides Intervene for an unavailable worker') ||
        title.includes('Autopilot stop confirmation')) {
      seedNote(repo, '.agent/features/next.md', '---\ntype: feature\ntitle: Next Feature\nstatus: in-progress\n---\n');
    }
    const featureNoteDir = title.includes('without configured directory')
      ? undefined
      : title.includes('empty configured directory')
        ? 'notes/features'
        : title.includes('unlistable configured directory')
          ? 'outside-notes'
        : '.agent/features';
    if (title.includes('unlistable configured directory')) {
      fs.symlinkSync(os.tmpdir(), path.join(repo, 'outside-notes'));
    }
    seedProject(userDataDir, repo, featureNoteDir, title.includes('agent proposal') || title.includes('Autopilot stop confirmation'),
      title.includes('startup selections') || title.includes('clear inherited'));
    if (title.includes('same-project Autopilot parents') || title.includes('Autopilot sidebar across projects') ||
        title.includes('restart retains a task') || title.includes('releases only the confirmed saved worker')) {
      const projectsPath = path.join(userDataDir, 'projects.json');
      const [parent] = JSON.parse(fs.readFileSync(projectsPath, 'utf8'));
      fs.writeFileSync(projectsPath, JSON.stringify([{ ...parent, defaultAgentProvider: undefined, defaultTabs: [{ name: 'Terminal' }] }]));
    }
    if (testInfo.title.startsWith(WORKER_FOCUS_CASE)) {
      const projectsPath = path.join(userDataDir, 'projects.json');
      const [parent] = JSON.parse(fs.readFileSync(projectsPath, 'utf8'));
      fs.writeFileSync(projectsPath, JSON.stringify([{ ...parent, autopilotCreateWorktrees: true, autopilotProviders: [CLAUDE_PROVIDER, CODEX_PROVIDER] }]));
    }
    if (title.includes('Autopilot sidebar across projects') || title.includes('Autopilot stop confirmation') ||
        title.includes('same-project Autopilot parents')) {
      execFileSync('git', ['branch', 'base-target'], { cwd: repo });
      const otherRepo = path.join(repo, 'other');
      fs.mkdirSync(otherRepo);
      execFileSync('git', ['clone', '--quiet', repo, otherRepo]);
      const projectsPath = path.join(userDataDir, 'projects.json');
      const [base] = JSON.parse(fs.readFileSync(projectsPath, 'utf8'));
      fs.writeFileSync(projectsPath, JSON.stringify([
        { ...base, autopilotCreateWorktrees: true, autopilotProviders: [CLAUDE_PROVIDER] },
        { ...base, id: 'second-parent', name: title.includes('same-project Autopilot parents') ? 'market-backend-go' : 'Second Parent',
          cwd: otherRepo, autopilotCreateWorktrees: true, autopilotProviders: [CLAUDE_PROVIDER] },
      ]));
    }
    if (title.includes('unavailable preferences clear')) {
      const projectsPath = path.join(userDataDir, 'projects.json');
      const projects = JSON.parse(fs.readFileSync(projectsPath, 'utf8'));
      projects[0].defaultAgentProvider = COPILOT_PROVIDER;
      projects[0].agentSessionIds = { [COPILOT_PROVIDER]: 'source-copilot' };
      projects[0].agentPrefs = { [COPILOT_PROVIDER]: { model: 'inherited-model', effort: 'high' } };
      fs.writeFileSync(projectsPath, JSON.stringify(projects));
    }
    if (title.includes('uses the configured worker model') || title.includes('retired worker preference') || title.includes('confirmed only after child sign-in')) {
      fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({
        workerDefaults: { [title.includes('confirmed only after child sign-in') ? COPILOT_PROVIDER : CLAUDE_PROVIDER]: { model: FAKE_WORKTREE_MODEL.PRO, effort: 'max' } },
      }));
    }
    if (title.includes('Autopilot stop confirmation')) {
      fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({
        interfaceFontFamily: '"Georgia", serif',
        themeName: 'catppuccin-mocha',
      }));
    }
    const forceCreateFailure = title.includes('migration rollback failure');
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        SHELF_TEST_MODE: '1',
        ...(testInfo.title.startsWith('Autopilot ') ? { [FAKE_TEST_ENV.AUTOPILOT_RELEASE]: path.join(userDataDir, 'release-a') } : {}),
        NODE_ENV: 'test',
        ...(title.includes('preference inheritance') ? { [FAKE_TEST_ENV.NATIVE_PERMISSIONS]: '1', [FAKE_TEST_ENV.NATIVE_APPROVAL]: '1', LOG_LEVEL: 'info' } : {}),
        ...(title.includes('worktree auth') ? { [FAKE_TEST_ENV.WORKTREE_AUTH]: COPILOT_PROVIDER, [FAKE_TEST_ENV.LOGIN_SUCCESS]: '1' } : {}),
        ...(title.includes('unavailable preferences clear') ? { [FAKE_TEST_ENV.WORKTREE_AUTH]: COPILOT_PROVIDER } : {}),
        ...(title.includes('retired worker preference') ? { [FAKE_TEST_ENV.RETIRED_MODEL_CWD]: '-feature-retired' } : {}),
        ...(title.includes('delegated initialization retry') ? {
          [FAKE_TEST_ENV.RETIRED_MODEL_CWD]: '-feature-recover-worker',
          [FAKE_TEST_ENV.CAPS_DELAY]: '800',
        } : {}),
        ...(title.includes('worker capabilities timeout') ? {
          [FAKE_TEST_ENV.WORKER_CAPS_ATTEMPTS]: path.join(userDataDir, 'worker-caps-attempts'),
          [FAKE_TEST_ENV.WORKER_CAPS_TIMEOUT]: title.includes('twice') ? '2' : '1',
          ...(title.includes('manual Retry takes precedence') ? { LOG_LEVEL: 'debug' } : {}),
        } : {}),
        ...(title.includes('confirmed only after child sign-in') ? {
          [FAKE_TEST_ENV.WORKTREE_AUTH]: COPILOT_PROVIDER, [FAKE_TEST_ENV.LOGIN_SUCCESS]: '1',
        } : {}),
        ...(forceCreateFailure
          ? {
              SHELF_TEST_GIT_MIGRATE_NOTE_ERROR: 'FULL MIGRATION ERROR\ncopy failed: demo.md',
              SHELF_TEST_GIT_WORKTREE_REMOVE_ERROR: 'FULL ROLLBACK ERROR\nworktree busy',
              LOG_LEVEL: 'info',
            }
          : {}),
      } as Record<string, string>,
    }, testInfo.title === NATIVE_WORKER_FOCUS_CASE ? 'native' : undefined);
    page = await app.firstWindow();
    await page.waitForSelector('.app', { timeout: 10_000 });
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus) {
      fs.writeFileSync(testInfo.outputPath('main.log'), readLogText(userDataDir));
      const projectFile = path.join(userDataDir, 'projects.json');
      if (fs.existsSync(projectFile)) fs.copyFileSync(projectFile, testInfo.outputPath('projects.json'));
      const currentPage = app.windows()[0];
      if (currentPage && !currentPage.isClosed()) await currentPage.screenshot({ path: testInfo.outputPath('failure.png') });
    }
    await closeTestApp(app);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    const parent = path.dirname(repo);
    for (const name of fs.readdirSync(parent)) {
      if (name.startsWith(path.basename(repo))) {
        fs.rmSync(path.join(parent, name), { recursive: true, force: true });
      }
    }
  });

  test('Create keeps the dialog open against all dismissal paths until Git replies', async () => {
    let dialog!: Locator;
    let input!: Locator;
    const assignDialog = async () => {
      dialog = await openNewWorktreeDialog(page, { showLegacy: false });
      input = dialog.getByPlaceholder('New branch name');
    };
    const dismissalPaths = ['close button', 'Cancel', 'Escape', 'backdrop'];
    const dismissDialog = async (dismiss: string, pending = false) => {
      if (dismiss === 'Escape') {
        await dialog.page().keyboard.press('Escape').catch(error => { if (!dialog.page().isClosed()) throw error; });
      } else if (dismiss === 'backdrop') {
        await dialog.page().mouse.click(2, 2).catch(error => { if (!dialog.page().isClosed()) throw error; });
      } else {
        const button = dismiss === 'Cancel' ? dialog.getByRole('button', { name: 'Cancel' }) : dialog.locator('.settings-close');
        await button.click({ force: pending });
      }
    };
    for (const dismiss of dismissalPaths) {
      await assignDialog();
      await expect(input).toBeFocused();
      if (dismiss === 'Escape') await dialog.getByRole('button', { name: 'Cancel' }).focus();
      await dismissDialog(dismiss);
      await modalDismissed(dialog);
    }
    await assignDialog();
    await input.fill('feature/pending');
    const bounds = (await input.boundingBox())!;
    await dialog.page().mouse.move(bounds.x + 20, bounds.y + bounds.height / 2);
    await dialog.page().mouse.down();
    await dialog.page().mouse.move(2, 2, { steps: 5 });
    await dialog.page().mouse.up();
    await expect(input).toHaveValue('feature/pending');

    const probe = await app.evaluateHandle(({ ipcMain }, channel) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
      const original = handlers.get(channel)!;
      const state = { calls: 0, waiting: false, release: () => {} };
      const replyGate = new Promise<void>(resolve => { state.release = resolve; });
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (...args) => {
        state.calls++;
        if (state.calls === 1) {
          const result = await original(...args);
          state.waiting = true;
          await replyGate;
          return result;
        }
        return original(...args);
      });
      return state;
    }, IPC.GIT_WORKTREE_ADD);

    try {
      await dialog.getByRole('button', { name: 'Create', exact: true }).click();
      await expect.poll(() => probe.evaluate(state => state.waiting), { timeout: 15_000 }).toBe(true);
      for (const dismiss of dismissalPaths) {
        await dismissDialog(dismiss, true);
        await expect(dialog, dismiss).toBeVisible({ timeout: 2_000 });
        await expect(input).toHaveValue('feature/pending');
      }
      const creating = dialog.getByRole('button', { name: 'Creating...' });
      await expect(creating).toBeDisabled();
      await creating.click({ force: true });
      await dialog.page().keyboard.press('Enter');
    } finally {
      await probe.evaluate(state => state.release());
    }
    await modalDismissed(dialog);
    await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(1);
    expect(await probe.evaluate(state => state.calls)).toBe(1);
    await probe.dispose();
    await expect((await activeProject()).locator('.tab-bar .tab-label')).toHaveText(['Terminal']);
  });

  for (const recover of ['retry', 'cancel']) {
    test(`Git failure preserves the draft for ${recover}`, async () => {
      const branch = 'feature/recover';
      execFileSync('git', ['branch', branch], { cwd: repo });
      const dialog = await openNewWorktreeDialog(page);
      const input = dialog.getByPlaceholder('New branch name');
      await input.fill(branch);
      const note = dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input');
      await note.check();
      const create = dialog.getByRole('button', { name: 'Create', exact: true });
      await create.click();
      await expect(dialog.getByRole('textbox', { name: 'New branch name' })).toHaveAccessibleDescription(/already exists/);
      await expect(dialog.locator('.worktree-error')).toContainText('already exists');
      await expect(input).toHaveValue(branch);
      await expect(note).toBeChecked();
      await expect(create).toBeEnabled();
      const cancel = dialog.getByRole('button', { name: 'Cancel' });
      await expect(cancel).toBeEnabled();
      if (recover === 'retry') {
        execFileSync('git', ['branch', '-d', branch], { cwd: repo });
        await create.click();
        await modalDismissed(dialog);
        await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(1);
        await expect((await activeProject()).locator('.tab-bar .tab-label')).toHaveText(['Terminal']);
      } else {
        await cancel.click();
        await modalDismissed(dialog);
        await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(0);
      }
    });
  }

  test('cancelled project setup keeps the checkout and prevents a second Create', async () => {
    const probe = await app.evaluateHandle(({ ipcMain }, channels) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
      const addWorktree = handlers.get(channels.worktree)!;
      const state = { gitAdds: 0 };
      ipcMain.removeHandler(channels.worktree);
      ipcMain.handle(channels.worktree, (...args) => {
        state.gitAdds++;
        return addWorktree(...args);
      });
      ipcMain.removeHandler(channels.project);
      ipcMain.handle(channels.project, () => { throw new Error('Project save failed'); });
      ipcMain.removeHandler(channels.confirm);
      ipcMain.handle(channels.confirm, () => false);
      return state;
    }, { worktree: IPC.GIT_WORKTREE_ADD, project: IPC.PROJECT_ADD, confirm: IPC.DIALOG_CONFIRM });

    const dialog = await openNewWorktreeDialog(page);
    const input = dialog.getByPlaceholder('New branch name');
    await input.fill('feature/setup-failed');
    const note = dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input');
    await note.check();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog.locator('.worktree-error')).toContainText('Project save failed');
    await expect(input).toHaveValue('feature/setup-failed');
    await expect(note).toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
    await input.press('Enter');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await modalDismissed(dialog);
    expect(await probe.evaluate(state => state.gitAdds)).toBe(1);
    await probe.dispose();
    expect(fs.existsSync(path.join(`${repo}-feature-setup-failed`, '.agent/features/demo.md'))).toBe(true);
  });

  test('New Worktree bottom options use compact dialog styles and support keyboard disclosure', async ({}, testInfo) => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/dialog-options demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    const terminal = dialog.getByRole('checkbox', { name: 'Terminal view' });
    const autopilot = dialog.getByRole('checkbox', { name: /Autopilot · delegate selected notes from/ });
    await expect(autopilot).toBeChecked();
    for (const checkbox of [terminal, autopilot]) {
      await expect(checkbox.locator('..')).toHaveCSS('font-size', '14px');
    }

    await dialog.locator('summary', { hasText: 'Agent startup message' }).scrollIntoViewIfNeeded();
    await dialog.screenshot({ path: testInfo.outputPath('options-collapsed.png') });
    await dialog.page().setViewportSize({ width: 350, height: 650 });
    await terminal.focus();
    await dialog.page().keyboard.press('Space');
    await expect(terminal).not.toBeChecked();
    await dialog.page().keyboard.press('Space');
    await expect(terminal).toBeChecked();
    await dialog.page().keyboard.press('Tab');
    await expect(autopilot).toBeFocused();
    await expect(autopilot).toHaveCSS('outline-style', 'solid');

    const body = dialog.locator('.worktree-dialog-body');
    for (const title of ['Autopilot task and permissions', 'Agent startup message']) {
      const summary = dialog.locator('summary').filter({ hasText: title });
      await expect(summary).toHaveCSS('font-size', '14px');
      await expect(summary).toHaveCSS('font-weight', '600');
      await summary.focus();
      await dialog.page().keyboard.press('Tab');
      await expect(summary).toBeFocused();
      await expect(summary).toHaveCSS('outline-style', 'solid');
      const details = summary.locator('..');
      await expect(details).not.toHaveAttribute('open');
      await dialog.page().keyboard.press('Enter');
      await expect(details).toHaveAttribute('open', '');
      await expect(summary).toBeFocused();
      if (title === 'Autopilot task and permissions') {
        const merge = details.getByRole('checkbox', { name: 'Fast-forward merge' });
        await merge.press('Space');
        await expect(merge).toBeChecked();
        await expect.soft(details.getByRole('textbox', { name: 'Task goal' })).toHaveCSS('border-radius', '4px');
        await expect.soft(details.getByRole('combobox', { name: 'Target branch' })).toHaveCSS('border-radius', '4px');
        await expect.soft(merge).not.toHaveCSS('accent-color', 'auto', { timeout: 1000 });
      } else {
        await expect.soft(details.getByRole('textbox', { name: 'Startup message' })).toHaveCSS('border-radius', '4px', { timeout: 1000 });
        await expect.soft(details.getByRole('button', { name: 'Reset to default' })).toHaveCSS('border-radius', '4px', { timeout: 1000 });
      }
      await expect.poll(() => body.evaluate(
        body => body.scrollWidth - body.clientWidth,
      )).toBe(0);
      await details.scrollIntoViewIfNeeded();
      await dialog.screenshot({ path: testInfo.outputPath(`${title.replaceAll(' ', '-')}.png`) });
      await summary.press('Space');
      await expect(details).not.toHaveAttribute('open');
    }
    expect(await dialog.evaluate(el => el.getBoundingClientRect().width)).toBeLessThanOrEqual(350);
  });

  test('collapsed options expose validation and can be reopened from the keyboard', async () => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/invalid-options demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    const create = dialog.getByRole('button', { name: 'Create', exact: true });
    await expect(create).toBeEnabled();
    await dialog.page().setViewportSize({ width: 400, height: 400 });

    for (const option of [
      { title: 'Autopilot task and permissions', field: 'Target branch', reason: 'Confirm a local target branch for Autopilot.' },
      { title: 'Agent startup message', field: 'Startup message', reason: 'Enter a startup message or turn off automatic sending.' },
    ]) {
      const summary = dialog.locator('summary', { hasText: option.title });
      await summary.click();
      if (option.field === 'Target branch') {
        await dialog.getByRole('checkbox', { name: 'Fast-forward merge' }).check();
      }
      const targetBranch = option.field === 'Target branch';
      const field = dialog.getByRole(targetBranch ? 'combobox' : 'textbox', { name: option.field, exact: true });
      if (targetBranch) await expect(field).toHaveValue(BASE_BRANCH);
      const previous = await field.inputValue();
      if (targetBranch) await field.selectOption('');
      else await field.fill(' ');
      await summary.press('Space');
      await expect(summary.locator('..')).not.toHaveAttribute('open');
      await expect(create).toBeDisabled();
      await dialog.locator('.worktree-input').press('Enter');
      expect(fs.existsSync(`${repo}-feature-invalid-options`)).toBe(false);

      const feedback = dialog.getByText(option.reason, { exact: true });
      await expect(feedback).toBeInViewport({ ratio: 1 });
      const review = dialog.getByRole('button', { name: `Review ${option.title}` });
      await review.focus();
      await expect(review).toBeFocused();
      await dialog.page().keyboard.press('Enter');
      await expect(summary).toBeFocused();
      await expect(field).toBeVisible();
      if (targetBranch) await field.selectOption(previous);
      else await field.fill(previous);
      await expect(create).toBeEnabled();
    }
  });

  test('dispatches a manually selected Work Note without migrating legacy files', async ({}, info) => {
    await openAgentFromProject(page);
    const notes = await page.evaluate(async projectId => {
      const create = async (title: string) => {
        const note = await window.shelfApi.notes.quickCreate(projectId, '# ' + title);
        return { id: note!.id, revision: note!.revision };
      };
      return { work: await create('Implement Notes UI'), reference: await create('Shared acceptance criteria') };
    }, PROJECT_ID);
    const parent = await activeProject();
    const propose = (branch: string) => sendAgentPrompt(parent,
      'apptool:worktree.propose_create:' + JSON.stringify({ branch, agent: CODEX_PROVIDER }));
    await propose('feature/assigned-note');
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    const create = dialog.getByRole('button', { name: 'Create & dispatch' });
    await expect(create).toBeDisabled();
    await dialog.getByRole('button', { name: 'Select Work Note' }).click();
    await dialog.getByRole('radio', { name: /Implement Notes UI/ }).check();
    await dialog.getByRole('button', { name: 'Select Reference Notes' }).click();
    await expect(dialog.getByRole('checkbox', { name: /Implement Notes UI/ })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /Shared acceptance criteria/ }).check();
    await expect(dialog.locator('summary').filter({ hasText: 'Legacy files' })).not.toContainText('selected for migration');
    await dialog.screenshot({ path: info.outputPath('new-worktree-assigned.png'), scale: 'css' });
    await create.click();
    await modalDismissed(dialog, 30_000);
    await expect.poll(() => page.evaluate(id => window.shelfApi.autopilot.noteRounds(id), PROJECT_ID)).toMatchObject([
      { workNote: notes.work, referenceNotes: [notes.reference] },
    ]);
    expect(fs.existsSync(path.join(repo, '.agent/features/demo.md'))).toBe(true);
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
    await propose('feature/available-notes');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Select Work Note' }).click();
    await expect(dialog.getByRole('radio', { name: /Implement Notes UI/ })).toBeDisabled();
    const unavailable = dialog.getByText('Already assigned to another worker');
    const unavailableRow = unavailable.locator('xpath=ancestor::label');
    await unavailableRow.scrollIntoViewIfNeeded();
    await expect(unavailableRow).toBeInViewport({ ratio: 1 });
    await dialog.screenshot({ path: info.outputPath('assigned-note-unavailable.png'), scale: 'css', animations: 'disabled' });
    const [original] = await page.evaluate(id => window.shelfApi.autopilot.noteAssignments(id), PROJECT_ID);
    const reclaim = { ...notes.work, assignmentId: original.assignmentId, delegationId: original.delegationId,
      action: NOTE_ASSIGNMENT.ACTION.RECLAIM };
    await page.evaluate(({ projectId, reclaim }) => window.shelfApi.autopilot.changeNoteAssignment(projectId, reclaim), { projectId: PROJECT_ID, reclaim });
    await expect(dialog.getByRole('radio', { name: /Implement Notes UI/ })).toBeEnabled();
    await dialog.getByRole('radio', { name: /Implement Notes UI/ }).check();
    await create.click();
    await modalDismissed(dialog, 30_000);
    await expect.poll(() => page.evaluate(id => window.shelfApi.autopilot.noteRounds(id), PROJECT_ID)).toMatchObject([
      { workNote: notes.work, referenceNotes: [] },
    ]);
    const [round] = await page.evaluate(id => window.shelfApi.autopilot.noteRounds(id), PROJECT_ID);
    expect(round.assignmentId).not.toBe(original.assignmentId);
    expect(round.delegationId).not.toBe(original.delegationId);
    await expect(page.evaluate(({ projectId, reclaim }) => window.shelfApi.autopilot.changeNoteAssignment(projectId, reclaim),
      { projectId: PROJECT_ID, reclaim })).rejects.toThrow('assignment or caller changed');
  });

  test('picker lists all notes with status; selecting one migrates it and auto-connects', async () => {
    const dialog = await openNewWorktreeDialog(page);

    await expect(dialog).toHaveCSS('width', '600px');
    await expect(dialog.locator('.worktree-target')).toHaveText('WT Base @ main');
    await expect(dialog.locator('.worktree-note-picker-label', { hasText: 'Feature note' }))
      .toContainText('.agent/features');
    const startupOverride = dialog.locator('.worktree-startup-tabs-override');
    await expect(startupOverride).toHaveValue('');
    await expect(startupOverride.locator('option').first()).toHaveText('None');
    await expect(dialog.locator('.worktree-startup-terminal')).toBeChecked();
    await expect(startupOverride.locator(`option[value="${CLAUDE_PROVIDER}"]`))
      .toHaveText('Claude');

    // Every note is pickable regardless of status; rows are filename-first and
    // keep status on the same line as the filename.
    const rows = dialog.locator('.worktree-note-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator('.worktree-note-filename')).toHaveText('demo.md');
    await expect(rows.nth(0).locator('.worktree-note-title')).toHaveText('Demo Feature');
    await expect(rows.nth(0).locator('.worktree-note-heading .worktree-note-status')).toHaveText('in-progress');
    await expect(rows.nth(1).locator('.worktree-note-filename')).toHaveText('old.md');
    await expect(rows.nth(1).locator('.worktree-note-title')).toHaveText('Old Feature');
    await expect(rows.nth(1).locator('.worktree-note-heading .worktree-note-status')).toHaveText('cancelled');

    // Multiple notes → nothing pre-selected; pick both to seed the worktree.
    await rows.nth(0).locator('input[type="checkbox"]').check();
    await rows.nth(1).locator('input[type="checkbox"]').check();
    await dialog.locator('.worktree-input').fill('feature/m');
    await dialog.locator('.conn-btn-next').click();
    await modalDismissed(dialog, 30_000);

    // Worktree child appears under the parent, labelled by branch.
    const items = page.locator('.sidebar-item');
    await expect(items.nth(1)).toHaveClass(/worktree-child/, { timeout: 8_000 });
    await expect(items.nth(1)).toContainText('feature/m');

    const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf-8')) as {
      schemaVersion: number;
      projects: Array<{ parentProjectId?: string; featureNoteDir?: string; defaultTabs?: unknown[] }>;
    };
    expect(document.schemaVersion).toBe(6);
    const child = document.projects.find((project) => project.parentProjectId === PROJECT_ID);
    expect(child?.featureNoteDir).toBe('.agent/features');
    expect(child?.defaultTabs).toEqual([
      { name: 'Terminal' },
    ]);

    await items.nth(1).click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
    const editor = await shelfModalPanel(page, '.project-edit-panel');
    const featureDirField = editor.locator('.project-edit-field', { hasText: 'Feature Note Directory' });
    await expect(featureDirField.locator('input')).toHaveValue('.agent/features');
    await expect(featureDirField.locator('input')).toBeDisabled();
    await editor.locator('.settings-close').click();
    await modalDismissed(editor);

    // Notes migrated: now in the worktree, gone from the base (copy-then-delete).
    expect(fs.existsSync(path.join(`${repo}-feature-m`, '.agent/features/demo.md'))).toBe(true);
    expect(fs.existsSync(path.join(`${repo}-feature-m`, '.agent/features/old.md'))).toBe(true);
    expect(fs.existsSync(path.join(repo, '.agent/features/demo.md'))).toBe(false);
    expect(fs.existsSync(path.join(repo, '.agent/features/old.md'))).toBe(false);

    // Auto-connected: no lingering connect prompt for the now-active worktree.
    await expect(page.locator('.connect-prompt')).toHaveCount(0, { timeout: 8_000 });
  });

  test('without configured directory omits the entire Feature Note section', async () => {
    const dialog = await openNewWorktreeDialog(page);
    await expect(dialog.locator('.worktree-note-picker-label', { hasText: 'Feature note' })).toHaveCount(0);
    await expect(dialog.locator('.worktree-note-row')).toHaveCount(0);
    await expect(dialog.locator('.worktree-note-empty')).toHaveCount(0);
  });

  test('empty configured directory shows its path and a successful empty state', async () => {
    const dialog = await openNewWorktreeDialog(page);
    const label = dialog.locator('.worktree-note-picker-label', { hasText: 'Feature note' });
    await expect(label).toContainText('notes/features');
    await expect(dialog.locator('.worktree-note-row')).toHaveCount(0);
    await expect(dialog.locator('.worktree-note-empty')).toHaveText('No feature notes available');
  });

  test('unlistable configured directory shows the full error without disabling Create', async () => {
    const dialog = await openNewWorktreeDialog(page);
    await expect(dialog.locator('.worktree-note-picker-label', { hasText: 'Feature note' }))
      .toContainText('outside-notes');
    await expect(dialog.locator('.worktree-note-list-error')).toContainText(
      'Configured feature note directory escapes project root',
    );
    await dialog.locator('.worktree-input').fill('feature/no-note');
    await expect(dialog.locator('.conn-btn-next')).toBeEnabled();
  });

  test('choosing "No note" leaves the base note untouched', async () => {
    const dialog = await openNewWorktreeDialog(page);

    await expect(dialog.locator('.worktree-note-row input[type="checkbox"]:checked')).toHaveCount(0);
    await dialog.locator('.worktree-input').fill('feature/n');
    await dialog.locator('.conn-btn-next').click();
    await modalDismissed(dialog, 30_000);

    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature/n' })).toHaveCount(1, { timeout: 8_000 });
    // Nothing migrated — the base note stays put.
    expect(fs.existsSync(path.join(repo, '.agent/features/demo.md'))).toBe(true);
    expect(fs.existsSync(path.join(repo, '.agent/features/old.md'))).toBe(true);
    expect(fs.existsSync(path.join(`${repo}-feature-n`, '.agent/features/demo.md'))).toBe(false);
    expect(fs.existsSync(path.join(`${repo}-feature-n`, '.agent/features/old.md'))).toBe(false);
  });

  test('startup tabs override replaces the inherited list with the selected Agent and Terminal', async () => {
    const dialog = await openNewWorktreeDialog(page);
    await expect(dialog.locator('.worktree-startup-tabs-override option[value="antigravity"]')).toHaveCount(1);
    await dialog.locator('.worktree-startup-tabs-override').selectOption(CODEX_PROVIDER);
    await dialog.locator('.worktree-input').fill('feature/codex-startup');
    await dialog.locator('.conn-btn-next').click();
    await modalDismissed(dialog, 30_000);

    const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf-8')) as {
      projects: Array<{
        parentProjectId?: string;
        defaultTabs?: unknown[];
        agentViews?: Record<string, { provider: string; name?: string; prefs: unknown }>;
      }>;
    };
    const child = document.projects.find((project) => project.parentProjectId === PROJECT_ID);
    expect(child?.defaultTabs).toEqual([
      { name: 'Codex', kind: 'agent', provider: CODEX_PROVIDER, sessionId: expect.any(String) },
      { name: 'Terminal' },
    ]);
    expect(Object.values(child?.agentViews ?? {})).toEqual([{ provider: CODEX_PROVIDER, name: 'Codex', prefs: {} }]);
  });

  for (const choice of [
    { name: 'Terminal only', agent: '', terminal: true, labels: ['Terminal'] },
    { name: 'Agent only', agent: CLAUDE_PROVIDER, terminal: false, labels: ['Claude'] },
    { name: 'Agent and Terminal', agent: CLAUDE_PROVIDER, terminal: true, labels: ['Claude', 'Terminal'] },
  ]) {
    test(`startup selections create ${choice.name} with fresh state`, async () => {
      const dialog = await openNewWorktreeDialog(page);
      await dialog.locator('.worktree-startup-tabs-override').selectOption(choice.agent);
      await dialog.locator('.worktree-startup-terminal').setChecked(choice.terminal);
      await dialog.locator('.worktree-input').fill('feature/selected-startup');
      await dialog.locator('.conn-btn-next').click();
      await modalDismissed(dialog, 30_000);
      await expect((await activeProject()).locator('.tab-bar .tab-label')).toHaveText(choice.labels);
      if (choice.agent) await expect((await activeProject()).locator('.agent-textarea:visible')).toBeVisible();
      const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8'));
      const child = document.projects.find((project: { parentProjectId?: string }) => project.parentProjectId === PROJECT_ID);
      expect(child.defaultTabs).toEqual([
        ...(choice.agent ? [{ name: 'Claude', kind: 'agent', provider: CLAUDE_PROVIDER, sessionId: expect.any(String) }] : []),
        ...(choice.terminal ? [{ name: 'Terminal' }] : []),
      ]);
      expect(Object.values(child.agentViews)).toEqual(choice.agent ? [{ provider: CLAUDE_PROVIDER, name: 'Claude', prefs: { model: 'parent-model' } }] : []);
      expect(Object.keys(child.agentViews)).not.toContain('parent-startup-session');
      const parent = document.projects.find((project: { id: string }) => project.id === PROJECT_ID);
      expect(parent.defaultTabs).toContainEqual({ name: 'Parent shell', cmd: 'echo parent' });
      expect(parent.agentViews['parent-startup-session'].prefs.model).toBe('parent-model');
    });
  }

  test('preference inheritance requires a source when multiple same-provider Views have no active Agent', async () => {
    await openAgentFromProject(page);
    await openAgentFromProject(page);
    await (await activeProject()).locator('[data-config-key="nativePermission"]:visible').click();
    await (await activeProject()).locator('.agent-perm-option:visible', { hasText: 'On' }).click();
    await (await activeProject()).locator('[data-config-key="nativeApproval"]:visible').click();
    await (await activeProject()).locator('.agent-perm-option:visible', { hasText: 'never' }).click();
    await expect((await activeProject()).locator('[data-config-key="nativeApproval"]:visible')).toHaveText('Approval: never');
    const parent = (await page.evaluate(() => window.shelfApi.project.getAll())).find(p => p.id === PROJECT_ID)!;
    const source = Object.entries(parent.agentViews).find(([, view]) => view.prefs.nativePermission === 'on')![0];
    // Active View is preferred even with two candidates.
    const activeDialog = await openNewWorktreeDialog(page);
    await activeDialog.locator('.worktree-startup-tabs-override').selectOption(CLAUDE_PROVIDER);
    await expect(activeDialog.getByLabel('Copy Agent settings from')).toHaveValue(source);
    await activeDialog.locator('.settings-close').click();
    // A new terminal has no preference source, so the same candidates are ambiguous.
    const terminalProject = await activeProject();
    await terminalProject.locator('.tab-add').click();
    await terminalProject.locator('.context-menu-item', { hasText: /^Terminal$/ }).click();
    await expect((await activeProject()).locator('.tab-bar .tab')).toHaveCount(3);
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-startup-tabs-override').selectOption(CLAUDE_PROVIDER);
    await dialog.locator('.worktree-input').fill('feature/inherited-prefs');
    const sourceSelect = dialog.getByLabel('Copy Agent settings from');
    await expect(sourceSelect).toHaveValue('');
    await expect(dialog.locator('.conn-btn-next')).toBeDisabled();
    await sourceSelect.selectOption(source);
    await dialog.locator('.worktree-startup-terminal').uncheck();
    await dialog.locator('.conn-btn-next').click();
    await modalDismissed(dialog, 30_000);
    await expect((await activeProject()).locator('[data-config-key="nativePermission"]:visible')).toHaveText('Allow all: On');
    await expect((await activeProject()).locator('[data-config-key="nativeApproval"]:visible')).toHaveText('Approval: never');
    const projects = await page.evaluate(() => window.shelfApi.project.getAll());
    const child = projects.find(p => p.parentProjectId === PROJECT_ID)!;
    expect(Object.keys(child.agentViews)).not.toContain(source);
    expect(Object.values(child.agentViews)[0].prefs).toEqual(parent.agentViews[source].prefs);
  });

  test('preference inheritance uses the MCP caller even after switching to another same-provider View', async () => {
    await openAgentFromProject(page);
    await (await activeProject()).locator('[data-config-key="nativePermission"]:visible').click();
    await (await activeProject()).locator('.agent-perm-option:visible', { hasText: 'On' }).click();
    await (await activeProject()).locator('[data-config-key="nativeApproval"]:visible').click();
    await (await activeProject()).locator('.agent-perm-option:visible', { hasText: 'never' }).click();
    await expect((await activeProject()).locator('[data-config-key="nativeApproval"]:visible')).toHaveText('Approval: never');
    const parent = (await page.evaluate(() => window.shelfApi.project.getAll())).find(p => p.id === PROJECT_ID)!;
    const caller = Object.entries(parent.agentViews).find(([, view]) => view.prefs.nativePermission === 'on')![0];
    await openAgentFromProject(page);
    // Return to the configured caller, send its proposal, then activate the other Agent.
    await (await activeProject()).locator('.tab-bar .tab').nth(0).click();
    const textarea = (await activeProject()).locator('.agent-textarea:visible');
    await textarea.fill(`delay:1200|worktree_create:feature/caller-prefs demo.md ${CLAUDE_PROVIDER}`);
    await textarea.press('Enter');
    await (await activeProject()).locator('.tab-bar .tab').nth(1).click();
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await expect(dialog).toBeVisible({ timeout: 8_000 });
    await expect(dialog.getByLabel('Copy Agent settings from')).toHaveValue(caller);
    await dialog.locator('.worktree-startup-terminal').uncheck();
    await dialog.locator('.conn-btn-next').click();
    await modalDismissed(dialog, 30_000);
    // Autopilot retains the current parent View. Inspect the actual child to
    // verify it inherited the requesting View's settings.
    await page.locator('.sidebar-item.worktree-child', { hasText: 'feature/caller-prefs' }).click();
    await expect((await activeProject()).locator('[data-config-key="nativePermission"]:visible')).toHaveText('Allow all: On');
    await expect((await activeProject()).locator('[data-config-key="nativeApproval"]:visible')).toHaveText('Approval: never');
  });

  test('empty startup selection blocks Create and Enter, recovers, and resets on reopen', async () => {
    let dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-input').fill('feature/empty-startup');
    await dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input').check();
    await dialog.locator('.worktree-startup-terminal').uncheck();
    await expect(dialog.locator('.conn-btn-next')).toBeDisabled();
    await expect(dialog.locator('.worktree-startup-error')).toContainText('Select at least one initial view');
    await dialog.locator('.worktree-input').press('Enter');
    await expect(dialog).toBeVisible();
    expect(fs.existsSync(`${repo}-feature-empty-startup`)).toBe(false);
    expect(fs.existsSync(path.join(repo, '.agent/features/demo.md'))).toBe(true);
    await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(0);
    await dialog.locator('.worktree-startup-tabs-override').selectOption(CODEX_PROVIDER);
    await expect(dialog.locator('.worktree-startup-error')).toHaveCount(0);
    await expect(dialog.locator('.worktree-error-text')).toHaveCount(0);
    await expect(dialog.locator('.conn-btn-next')).toBeEnabled();
    await dialog.locator('.settings-close').click();
    dialog = await openNewWorktreeDialog(page);
    await expect(dialog.locator('.worktree-startup-tabs-override')).toHaveValue('');
    await expect(dialog.locator('.worktree-startup-terminal')).toBeChecked();
    await expect(dialog.locator('.worktree-startup-error')).toHaveCount(0);
  });

  test('main rejects an empty startup selection before a real Git worktree is created', async () => {
    const savedProjects = fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8');
    const result = await page.evaluate(async (cwd) => window.shelfApi.git.worktreeAdd(
      { type: 'local' }, cwd, 'feature/rejected-startup', true, { startupTerminal: false },
    ), repo);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Select at least one initial view') });
    expect(fs.existsSync(`${repo}-feature-rejected-startup`)).toBe(false);
    expect(execFileSync('git', ['branch', '--list', 'feature/rejected-startup'], { cwd: repo, encoding: 'utf8' }).trim()).toBe('');
    expect(fs.existsSync(path.join(repo, '.agent/features/demo.md'))).toBe(true);
    await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(0);
    expect(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8')).toBe(savedProjects);
  });

  test('New Worktree filters providers and main rejects blocked preference lookups, snapshots and Git creation', async () => {
    const base = page.locator('.sidebar-item', { hasText: 'WT Base' }).first();
    await base.click({ button: 'right' });
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = await shelfModalPanel(page, '.project-edit-panel');
    const checklist = editor.getByRole('group', { name: 'Allowed Agent Providers' });
    await checklist.getByRole('checkbox', { name: 'Codex', exact: true }).uncheck();
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await modalDismissed(editor);

    const dialog = await openNewWorktreeDialog(page);
    const providers = dialog.getByRole('combobox', { name: 'Agent view', exact: true });
    await expect(providers.locator('option')).toHaveText(['None', 'Claude', 'Copilot', 'Antigravity']);
    await expect(page.evaluate(({ projectId, provider }) => window.shelfApi.worktree.queryPrefs({
      requestId: 'blocked-preference-lookup', projectId, provider, draft: {},
    }), { projectId: PROJECT_ID, provider: CODEX_PROVIDER })).rejects.toThrow('Allowed Agent Providers');
    await expect(page.evaluate(({ projectId, provider }) => window.shelfApi.worktree.snapshotPrefs(
      projectId, provider, undefined, {}, false,
    ), { projectId: PROJECT_ID, provider: CODEX_PROVIDER })).rejects.toThrow('Allowed Agent Providers');
    const result = await page.evaluate(({ cwd, projectId, provider }) => window.shelfApi.git.worktreeAdd(
      { type: 'local' }, cwd, 'feature/blocked-provider', true, { startupAgentProvider: provider }, projectId,
    ), { cwd: repo, projectId: PROJECT_ID, provider: CODEX_PROVIDER });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Allowed Agent Providers') });
    expect(fs.existsSync(`${repo}-feature-blocked-provider`)).toBe(false);
    expect(execFileSync('git', ['branch', '--list', 'feature/blocked-provider'], { cwd: repo, encoding: 'utf8' }).trim()).toBe('');
  });

  for (const agent of ['', CLAUDE_PROVIDER]) {
    test(`agent proposal prefill can be overridden to ${agent || 'None'} before Create`, async () => {
      await openAgentFromProject(page);
      const textarea = (await activeProject()).locator('.agent-textarea:visible');
      await textarea.fill(`worktree_create:feature/override demo.md ${CODEX_PROVIDER}`);
      await textarea.press('Enter');
      const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('.worktree-startup-tabs-override')).toHaveValue(CODEX_PROVIDER);
      await dialog.locator('.worktree-startup-tabs-override').selectOption(agent);
      if (agent) await dialog.getByRole('checkbox', { name: /Autopilot/ }).uncheck();
      await dialog.locator('.conn-btn-next').click();
      await modalDismissed(dialog, 30_000);
      await expect((await activeProject()).locator('.tab-bar .tab-label')).toHaveText(agent ? ['Claude', 'Terminal'] : ['Terminal']);
      const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8'));
      const child = document.projects.find((project: { parentProjectId?: string }) => project.parentProjectId === PROJECT_ID);
      expect(Object.values(child.agentViews)).toEqual(agent ? [{ provider: CLAUDE_PROVIDER, name: 'Claude', prefs: {} }] : []);
    });
  }

  test('shares local target branches per editor and preserves the authorized selection across refreshes', async () => {
    execFileSync('git', ['branch', 'integration'], { cwd: repo });
    execFileSync('git', ['branch', 'release'], { cwd: repo });
    const probe = await app.evaluateHandle(({ ipcMain }, channel) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
      const branchList = handlers.get(channel)!;
      const state = {
        calls: [] as unknown[],
        mode: 'live',
        release: undefined as (() => void) | undefined,
      };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, payload) => {
        state.calls.push(payload);
        if (state.mode === 'failed') throw new Error('Branch lookup rejected');
        if (state.mode === 'empty') return [];
        const branches = await branchList(event, payload);
        if (state.mode === 'delayed') await new Promise<void>(resolve => { state.release = resolve; });
        return branches;
      });
      return state;
    }, IPC.GIT_BRANCH_LIST);
    const calls = () => probe.evaluate(state => state.calls);
    const mode = (mode: string) => probe.evaluate((state, mode) => { state.mode = mode; }, mode);

    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/target-picker demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await dialog.locator('summary', { hasText: 'Autopilot task and permissions' }).click();
    const target = dialog.getByRole('combobox', { name: 'Target branch' });
    await dialog.getByLabel('Fast-forward merge').check();
    await expect(target).toHaveValue(BASE_BRANCH);
    await target.selectOption('integration');
    await dialog.getByLabel('Remove integrated worktrees').check();
    await expect(target).toHaveValue('integration');
    await dialog.getByLabel('Fast-forward merge').uncheck();
    await dialog.getByLabel('Remove integrated worktrees').uncheck();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog);
    const panel = page.locator('.autopilot-panel:visible');
    const gear = panel.getByRole('button', { name: 'Autopilot permissions' });
    const editor = panel.locator('.autopilot-editor');
    const select = editor.getByRole('combobox', { name: 'Target branch' });
    const merge = editor.getByLabel('Fast-forward merge');
    const cleanup = editor.getByLabel('Remove integrated worktrees');
    const save = editor.getByRole('button', { name: 'Save permissions' });
    const retry = editor.getByRole('button', { name: 'Retry branches' });
    const cancel = editor.getByRole('button', { name: 'Cancel' });

    await gear.click();
    await expect(select).toBeHidden();
    await expect(save).toBeEnabled();
    expect(await calls()).toEqual([{ connection: { type: 'local' }, cwd: repo }]);
    execFileSync('git', ['switch', 'release'], { cwd: repo });
    await merge.check();
    await expect(save).toBeEnabled();
    await expect(select).toHaveValue('integration');
    await cleanup.check();
    await merge.uncheck();
    await cleanup.uncheck();
    await merge.check();
    await expect(select).toHaveValue('integration');
    expect(await calls()).toHaveLength(2);
    await save.click();
    await expect(editor).toBeHidden();

    await mode('delayed');
    await gear.click();
    await expect(editor.getByText('Loading local branches…')).toBeVisible();
    await expect(save).toBeDisabled();
    await expect.poll(() => probe.evaluate(state => !!state.release)).toBe(true);
    await cancel.click();
    execFileSync('git', ['branch', '-D', 'integration'], { cwd: repo });
    await mode('failed');
    await gear.click();
    await expect(editor.getByText(/Branch lookup rejected/)).toBeVisible();
    await expect(select).toHaveValue('integration');
    await probe.evaluate(state => state.release!());
    await mode('empty');
    await retry.click();
    await expect(editor.getByText('No local branches available.')).toBeVisible();
    await expect(save).toBeDisabled();
    await mode('live');
    await retry.click();
    await expect(editor.getByText(/"integration" is no longer available/)).toBeVisible();
    await expect(select).toHaveValue('integration');
    await expect(save).toBeDisabled();
    await select.selectOption('release');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(editor).toBeHidden();
    await expect(panel.locator('.autopilot-facts')).toContainText('Fast-forward merge release');

    await mode('failed');
    await gear.click();
    await expect(editor.getByText(/Branch lookup rejected/)).toBeVisible();
    await merge.uncheck();
    await save.click();
    await expect(editor).toBeHidden();
    expect(await calls()).toEqual(Array.from({ length: 7 }, () => ({ connection: { type: 'local' }, cwd: repo })));
    await probe.dispose();
  });

  test('parent panel lays out permissions and expanded worker details at wide and narrow widths', async ({}, testInfo) => {
    await page.setViewportSize({ width: 1240, height: 900 });
    await openAgentFromProject(page);
    const branchName = 'feature/panel-' + 'long-branch-name-'.repeat(7) + 'end';
    await sendAgentPrompt(await activeProject(), `worktree_create:${branchName} demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await expect(dialog.getByRole('checkbox', { name: /Autopilot/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    const panel = page.locator('.autopilot-panel');
    const gear = panel.getByRole('button', { name: 'Autopilot permissions' });
    const toggle = panel.locator('.autopilot-worker-toggle');
    await panel.getByRole('button', { name: 'Intervene', exact: true }).click();
    await expect(page.locator('.sidebar-item.active')).toContainText(branchName);
    const delegationId = await page.evaluate(async () => (await window.shelfApi.delegation.current())[0].id);
    await sendAgentPrompt(await activeProject(), `apptool:${DELEGATION.OP.PROGRESS}:` + JSON.stringify({ delegationId, content: 'Checking the changes' }));
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
    await panel.getByRole('button', { name: 'End intervention', exact: true }).click();
    await toggle.click();
    const progress = panel.getByText('Checking the changes', { exact: true });
    await expect(progress).toBeVisible();
    const title = panel.locator('.autopilot-worker-title');
    await expect(panel.locator('.autopilot-report-count')).toHaveCount(0);
    await expect(toggle).toHaveAccessibleName('Details for ' + branchName);
    expect((await toggle.locator('.autopilot-chevron').boundingBox())!.x).toBeLessThan((await title.boundingBox())!.x);
    await gear.click();
    const editor = panel.locator('.autopilot-editor');
    await expect(editor.locator('fieldset')).toHaveCSS('border-top-width', '0px');
    const boxes = () => editor.getByRole('checkbox').evaluateAll(nodes => nodes.map(n => {
      const { x, y } = n.getBoundingClientRect();
      return { x, y };
    }));
    await resizeAutopilot(page, 550);
    const [attach, merge, cleanup] = await boxes();
    expect(merge.y).toBe(attach.y);
    expect(merge.x - attach.x).toBeGreaterThan(100);
    expect(merge.x - attach.x).toBeLessThan(280);
    expect(cleanup.x).toBe(attach.x);
    expect(cleanup.y).toBeGreaterThan(attach.y);
    await editor.getByLabel('Fast-forward merge').check();
    const target = editor.getByRole('combobox', { name: 'Target branch' });
    await expect(target).toHaveValue(BASE_BRANCH);
    await expect(target).toBeEnabled();
    await target.selectOption('');
    await expect(editor.getByRole('button', { name: 'Save permissions' })).toBeDisabled();
    await target.selectOption(BASE_BRANCH);
    await expect(editor.getByRole('button', { name: 'Save permissions' })).toBeEnabled();
    const branch = panel.locator('.autopilot-worker-title');
    const aligned = async () => expect(Math.abs((await progress.boundingBox())!.x - (await branch.boundingBox())!.x)).toBeLessThan(1);
    await aligned();
    const header = panel.locator('.autopilot-toolbar');
    await expect(page.locator('.autopilot-worker-total')).toHaveText('1 worker');
    await expect(header.getByText('1 worker', { exact: true })).toHaveCount(0);
    const pause = panel.getByRole('button', { name: 'Pause reports' });
    const resume = panel.getByRole('button', { name: 'Resume reports' });
    const paused = header.getByText('Reports paused', { exact: true });
    const layout = async () => {
      const action = (await header.getByRole('button', { name: /^(Pause|Resume) reports$/ }).boundingBox())!;
      const permissions = (await gear.boundingBox())!;
      const toolbar = (await header.boundingBox())!;
      expect(action.x + action.width).toBeLessThan(permissions.x);
      expect(action.y).toBe(permissions.y);
      expect(toolbar.x + toolbar.width - permissions.x - permissions.width).toBeCloseTo(12);
      return { x: action.x - toolbar.x, y: action.y - toolbar.y, width: action.width, height: action.height };
    };
    const position = await layout();
    const facts = header.locator('.autopilot-facts');
    const heading = header.locator('.autopilot-heading strong');
    await expect(paused).toHaveCount(0);
    await pause.hover();
    await expect(header.getByRole('tooltip', { name: 'Pause reports' })).toBeVisible();
    await header.locator('.autopilot-heading strong').hover();
    await expect(header.getByRole('tooltip', { name: 'Pause reports' })).toBeHidden();
    await pause.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(pause).toBeFocused();
    await expect(header.getByRole('tooltip', { name: 'Pause reports' })).toBeVisible();
    await page.keyboard.press('Space');
    await expect(resume).toBeFocused();
    await expect(header.getByRole('tooltip', { name: 'Resume reports' })).toBeVisible();
    await expect(header.locator('.autopilot-heading')).toContainText('Reports paused');
    expect(await layout()).toEqual(position);
    await page.screenshot({ path: testInfo.outputPath('wide-panel.png') });
    await stubLocalFonts(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = await shelfModalPanel(page, '.settings-panel');
    await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
    await settings.getByRole('combobox', { name: 'Theme' }).selectOption('catppuccin-latte');
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await modalDismissed(settings);
    await resizeAutopilot(page, 350);
    await expect(facts).toContainText('Fast-forward merge');
    await expect(facts).toContainText('Worktree cleanup');
    expect((await facts.boundingBox())!.y).toBeGreaterThan((await heading.boundingBox())!.y + (await heading.boundingBox())!.height);
    const narrowPosition = await layout();
    const narrow = await boxes();
    expect(narrow.every(box => box.x === narrow[0].x)).toBe(true);
    expect(narrow[1].y).toBeGreaterThan(narrow[0].y);
    await aligned();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await branch.evaluate(el => el.scrollWidth <= el.clientWidth && el.getClientRects().length === 1 && el.clientHeight > 24)).toBe(true);
    await expect(panel.getByRole('button', { name: 'Intervene', exact: true })).toBeInViewport();
    await expect(panel.getByRole('button', { name: 'Stop delegation for ' + branchName })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('narrow-panel.png') });
    await page.setViewportSize({ width: 900, height: 350 });
    await expect.poll(() => page.locator('.autopilot-sidebar-body').evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect(editor.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await editor.getByRole('button', { name: 'Cancel' }).scrollIntoViewIfNeeded();
    await expect(editor.getByRole('button', { name: 'Cancel' })).toBeInViewport();
    await page.setViewportSize({ width: 900, height: 900 });
    await resume.hover();
    await expect(header.getByRole('tooltip', { name: 'Resume reports' })).toBeVisible();
    await header.locator('.autopilot-heading strong').hover();
    await resume.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(resume).toBeFocused();
    await expect(header.getByRole('tooltip', { name: 'Resume reports' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(pause).toBeFocused();
    await expect(paused).toHaveCount(0);
    expect(await layout()).toEqual(narrowPosition);
  });

  test('same-project Autopilot parents occupy separate rows with zero workers', async ({}, info) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await connectToProject(page);
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    await resizeAutopilot(page, 300);
    const longName = 'LongParentViewName'.repeat(5);
    await app.evaluate(({ BrowserWindow }, { url, channel, snapshot }) => {
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === url)!.webContents.send(channel, snapshot);
    }, {
      url: page.url(),
      channel: AUTOPILOT.IPC.UPDATE,
      snapshot: {
        parents: [
          { parent: { projectId: PROJECT_ID, agentViewId: 'first' }, displayName: longName,
            parentAvailable: true, grants: { ...developmentGrants('main'), merge: true }, reportState: AUTOPILOT.REPORT_STATE.NORMAL },
          { parent: { projectId: PROJECT_ID, agentViewId: 'second' }, displayName: 'Offline View',
            parentAvailable: false, grants: developmentGrants(), reportState: AUTOPILOT.REPORT_STATE.NORMAL },
          { parent: { projectId: 'second-parent', agentViewId: 'copilot' }, displayName: 'Copilot',
            parentAvailable: false, grants: developmentGrants(), reportState: AUTOPILOT.REPORT_STATE.NORMAL },
        ],
        tasks: [],
      },
    });
    const sidebar = page.getByRole('complementary', { name: 'Autopilot' });
    const active = sidebar.getByRole('region', { name: 'WT Base / ' + longName, exact: true });
    const offline = sidebar.getByRole('region', { name: 'WT Base / Offline View', exact: true });
    await expect(active).toBeVisible();
    await expect(page.locator('.sidebar-item', { hasText: 'market-backend-go' })).toBeVisible();
    await expect(sidebar.getByRole('region', { name: 'market-backend-go / Copilot' })).toHaveCount(0);
    await expect(sidebar.locator('.autopilot-sidebar-body > section')).toHaveCount(2);
    await expect(sidebar.getByText('0 workers', { exact: true })).toHaveCount(1);
    await expect(sidebar.locator('.autopilot-worker')).toHaveCount(0);
    await expect(active.locator('.autopilot-heading strong')).toHaveText('WT Base / ' + longName);
    await expect(active.locator('.autopilot-facts')).toContainText('Fast-forward merge main');
    await expect(active.getByRole('button', { name: 'Pause reports' })).toBeInViewport();
    await expect(active.getByRole('button', { name: 'Autopilot permissions' })).toBeInViewport();
    await expect(active).toHaveCSS('border-radius', '0px');
    await expect(offline).toHaveCSS('border-top-width', '1px');
    await expect(offline.getByText('Parent unavailable', { exact: true })).toBeVisible();
    await expect(offline.getByRole('button')).toHaveCount(0);
    await expect(offline.locator('.autopilot-facts')).toHaveCount(0);
    expect(await active.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('zero-workers-connected-projects.png') });
  });

  test('parent Autopilot toolbar stays compact and accessible with zero workers', async ({}, testInfo) => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/toolbar-tooltips demo.md ${CLAUDE_PROVIDER}`);
    const createDialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await createDialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(createDialog, 30_000);
    const panel = page.locator('.autopilot-panel');
    const header = panel.locator('.autopilot-toolbar');
    const gear = header.getByRole('button', { name: 'Autopilot permissions' });
    const pause = header.getByRole('button', { name: 'Pause reports' });
    const resume = header.getByRole('button', { name: 'Resume reports' });
    const tooltip = (name: string) => header.getByRole('tooltip', { name, exact: true });
    const composer = (await activeProject()).locator('.agent-view:visible .agent-input-area');
    const textarea = composer.locator('.agent-textarea');
    const total = page.locator('.autopilot-worker-total');
    await expect(total).toHaveText('1 worker');
    await gear.hover();
    await expectReadableTooltip(tooltip('Autopilot permissions'), 'Autopilot permissions');
    await pause.hover();
    await expectReadableTooltip(tooltip('Pause reports'), 'Pause reports');

    await panel.getByRole('button', { name: 'Stop delegation for feature/toolbar-tooltips' }).click();
    await (await stopDelegationDialog(page)).getByRole('button', { name: 'Stop delegation', exact: true }).click();
    await expect(total).toHaveText('0 workers');
    await expect(total).toHaveCSS('font-size', '12px');
    await expect(total).toHaveCSS('font-variant-numeric', 'tabular-nums');
    await expect(panel.locator('.autopilot-worker')).toHaveCount(0);
    const headerBox = (await header.boundingBox())!;
    const panelBox = (await panel.boundingBox())!;
    const composerBox = (await composer.boundingBox())!;
    const messagesBox = (await (await activeProject()).locator('.agent-messages:visible').boundingBox())!;
    const panelInsets = await panel.evaluate(element => {
      const style = getComputedStyle(element);
      return [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
        .reduce((sum, value) => sum + parseFloat(value), 0);
    });
    expect(panelBox.height - headerBox.height).toBeCloseTo(panelInsets);
    expect(composerBox.y).toBeGreaterThan(messagesBox.y);
    expect(panelBox.x).toBeGreaterThan(composerBox.x + composerBox.width);
    await expect(header.locator('.autopilot-list-toggle')).toHaveCount(0);

    await gear.hover();
    await page.screenshot({ path: testInfo.outputPath('zero-workers-permissions-tooltip.png') });
    await expectReadableTooltip(tooltip('Autopilot permissions'), 'Autopilot permissions');
    await pause.hover();
    await expectReadableTooltip(tooltip('Pause reports'), 'Pause reports');
    await pause.click();
    await expectReadableTooltip(tooltip('Resume reports'), 'Resume reports');
    await page.mouse.move(composerBox.x + 10, composerBox.y + 10);
    await textarea.click();
    await textarea.pressSequentially('composer draft');
    await expect(textarea).toHaveValue('composer draft');
    await expect(textarea).toBeFocused();
    await expect(tooltip('Resume reports')).toBeHidden();
    await resume.hover();
    await expectReadableTooltip(tooltip('Resume reports'), 'Resume reports');
    await page.screenshot({ path: testInfo.outputPath('zero-workers-resume-tooltip.png') });
    await header.locator('.autopilot-heading strong').hover();
    await resume.press('Tab');
    await expect(resume).toBeFocused();
    await gear.focus();
    await expect(gear).toBeFocused();
    await expectReadableTooltip(tooltip('Autopilot permissions'), 'Autopilot permissions');
    await resume.focus();
    await expect(resume).toBeFocused();
    await expectReadableTooltip(tooltip('Resume reports'), 'Resume reports');
    await page.keyboard.press('Enter');
    await expect(pause).toBeFocused();
    await expectReadableTooltip(tooltip('Pause reports'), 'Pause reports');
    await gear.click();
    const editor = panel.locator('.autopilot-editor');
    await expect(tooltip('Autopilot permissions')).toBeHidden();
    const attach = editor.getByRole('checkbox', { name: 'Assign existing worktree Agents' });
    const initiallyChecked = await attach.isChecked();
    await attach.setChecked(!initiallyChecked);
    await editor.getByRole('button', { name: 'Save permissions' }).click();
    await expect(editor).toBeHidden();
    await expect(gear).toBeFocused();
    await gear.click();
    await expect(attach).toBeChecked({ checked: !initiallyChecked });
    await editor.getByRole('button', { name: 'Cancel' }).click();
    await expect(gear).toBeFocused();
    await expect(textarea).toHaveValue('composer draft');
  });

  const nativeFocusTest = process.env.SHELF_E2E_NATIVE_FOCUS === '1' ? test : test.skip;
  const testWorkerFocus = async (native: boolean) => {
    const background = native ? undefined : await app.evaluateHandle(({ app, BaseWindow, BrowserWindow, webContents }) => {
      const state = { requests: [] as string[], createdContents: 0 };
      for (const prototype of [BaseWindow.prototype, BrowserWindow.prototype]) {
        for (const method of ['show', 'showInactive', 'focus'] as const) {
          prototype[method] = () => { state.requests.push(method); };
        }
      }
      app.focus = () => { state.requests.push('app.focus'); };
      const observe = (contents: Electron.WebContents) => {
        contents.focus = () => { state.requests.push(`WebContents.focus (${contents.id})`); };
      };
      webContents.getAllWebContents().forEach(observe);
      app.on('web-contents-created', (_event, contents) => {
        state.createdContents++;
        observe(contents);
      });
      return state;
    });
    if (background) await page.evaluate(() => {
      document.addEventListener('focusin', event => {
        if (event.target instanceof HTMLElement && event.target.matches('.connect-prompt')) {
          document.documentElement.dataset.connectPromptFocused = 'true';
        }
      });
    });
    if (native) await app.evaluate(({ app, BrowserWindow }) => {
      const shell = BrowserWindow.getAllWindows()[0];
      shell.show();
      shell.focus();
      if (process.platform === 'darwin') app.focus({ steal: true });
    });
    await openAgentFromProject(page);
    const parent = await activeProject();
    const composer = parent.locator('.agent-textarea:visible');
    const trace = native ? await app.evaluateHandle(({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find(item => item.getURL() === url)!;
      const state = { parentId: contents.id, blurs: 0 };
      contents.on('blur', () => { state.blurs++; });
      return state;
    }, parent.url()) : undefined;
    const parentId = await trace?.evaluate(state => state.parentId);
    const focused = () => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.id);
    const type = (keyCode: string) => native ? app.evaluate(({ webContents }, key) => {
      webContents.getFocusedWebContents()?.sendInputEvent({ type: 'char', keyCode: key });
    }, keyCode) : parent.keyboard.type(keyCode);
    let taskId: string | undefined;
    for (const branch of ['focus-first', 'focus-second']) {
      await expect(parent.locator('.agent-status-label:visible')).toHaveText('idle');
      const replies = parent.locator('.agent-msg-reply').filter({ hasText: 'apptool autopilot.create ' });
      const count = await replies.count();
      await sendAgentPrompt(parent, `delay:1000|apptool:autopilot.create:${JSON.stringify({
        taskId, branch: `feature/${branch}`, content: branch, provider: CODEX_PROVIDER,
      })}`);
      await expect(composer).toHaveValue('');
      await composer.fill('draft');
      if (trace) {
        await expect.poll(focused).toBe(parentId);
        await trace.evaluate(state => { state.blurs = 0; });
      }
      await expect(composer).toBeFocused();
      await type('a');
      await expect(composer).toHaveValue('drafta');
      await expect(page.locator('.sidebar-item.worktree-child', { hasText: branch })).toBeVisible({ timeout: 20_000 });
      await type('b');
      await expect(replies).toHaveCount(count + 1, { timeout: 20_000 });
      const reply = await replies.last().innerText();
      const result = JSON.parse(reply.slice(reply.indexOf('{')));
      expect(result).toMatchObject({ ok: true, data: { taskId: expect.any(String), delivery: { state: 'received' } } });
      taskId = result.data.taskId;
      await type('c');
      if (trace) {
        expect(await trace.evaluate(state => state.blurs), branch + ' changed native focus').toBe(0);
        await expect.poll(focused).toBe(parentId);
      }
      if (background) {
        await projectPage(page, result.data.worker.projectId);
        const backgroundAgent = page.locator(`[data-view-project-id=${JSON.stringify(result.data.worker.projectId)}] .agent-view`);
        await expect(backgroundAgent).toBeAttached();
        await expect(backgroundAgent).toBeHidden();
        await expect(page.locator('html')).not.toHaveAttribute('data-connect-prompt-focused', 'true');
        expect(await background.evaluate(state => state)).toEqual({ requests: [], createdContents: 0 });
      }
      await expect(page.locator('.sidebar-item.active')).toHaveAttribute('data-project-id', PROJECT_ID);
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('draftabc');
    }
    await page.locator('.sidebar-item.worktree-child', { hasText: 'focus-second' }).click();
    const worker = await activeProject();
    await expect(worker.locator('.agent-messages:visible')).toContainText('focus-second');
    const workerComposer = worker.locator('.agent-textarea:visible');
    await expect(workerComposer).toBeFocused();
    await expect(workerComposer).toHaveValue('');
    if (native) {
      const workerId = await app.evaluate(({ webContents }, url) =>
        webContents.getAllWebContents().find(item => item.getURL() === url)?.id, worker.url());
      expect(workerId).toBeDefined();
      await expect.poll(focused).toBe(workerId);
    }
    await page.locator(`[data-project-id="${PROJECT_ID}"]`).click();
    if (native) await expect.poll(focused).toBe(parentId);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue('draftabc');
    if (background) {
      expect(await background.evaluate(state => state)).toEqual({ requests: [], createdContents: 0 });
      expect(await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().map(window => ({
        visible: window.isVisible(), focused: window.isFocused(),
      })))).toEqual([{ visible: false, focused: false }]);
    }
  };
  test(WORKER_FOCUS_CASE, async () => {
    test.skip(process.platform !== 'darwin', 'Requires the macOS background Electron harness');
    await testWorkerFocus(false);
  });
  nativeFocusTest(NATIVE_WORKER_FOCUS_CASE, () => testWorkerFocus(true));

  for (const authorized of [true, false]) {
    test(`project authorization routes first and later worker creation (enabled=${authorized})`, async () => {
      const saveCodexPermission = async (label: string) => {
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        const settings = await shelfModalPanel(page, '.settings-panel');
        await settings.getByRole('tab', { name: 'Agent', exact: true }).click();
        await settings.getByRole('combobox', { name: 'Codex sandbox' }).selectOption({ label });
        await settings.getByRole('button', { name: 'Save', exact: true }).click();
        await modalDismissed(settings);
      };
      const expectCodexPermission = (branch: string, permission: string) => expect.poll(() =>
        page.evaluate(async worktreeBranch => {
          const child = (await window.shelfApi.project.getAll()).find(p => p.worktreeBranch === worktreeBranch);
          return child && Object.values(child.agentViews)[0];
        }, branch),
      ).toMatchObject({
        provider: CODEX_PROVIDER,
        prefs: { nativePermission: permission, nativeApproval: 'never' },
      });
      await saveCodexPermission('Full Access');
      await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click({ button: 'right' });
      await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
      const settings = await shelfModalPanel(page, '.project-edit-panel');
      await expect(settings).toContainText('Autopilot can create workers');
      const grant = settings.getByLabel('Allow Autopilot to create worktrees');
      await expect(grant).not.toBeChecked();
      if (authorized) {
        await grant.check();
        const providers = settings.getByRole('group', { name: 'Allowed Agent Providers' });
        await providers.getByRole('checkbox', { name: 'Copilot' }).uncheck();
        await providers.getByRole('checkbox', { name: 'Antigravity' }).uncheck();
      }
      await settings.locator('.project-edit-footer .conn-btn-next').click();
      await modalDismissed(settings);
      await openAgentFromProject(page);
      const openCount = await page.evaluateHandle(() => {
        const state = { count: 0 };
        const observer = new MutationObserver(records => {
          for (const { target } of records) {
            if (target instanceof HTMLDialogElement && target.matches('dialog:modal[aria-label="New Worktree"]')) {
              state.count++;
            }
          }
        });
        observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
        return state;
      });
      const openings = (count: number) => expect.poll(() => openCount.evaluate(state => state.count)).toBe(count);
      const tasks = () => page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks);
      const assignments = () => page.evaluate(async () => (await window.shelfApi.delegation.current()).filter(entry => entry.delivery).length);
      const state = async (workers: number) => {
        await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(workers);
        expect(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' }).match(/^worktree /gm)).toHaveLength(workers + 1);
        await expect.poll(assignments).toBe(workers);
      };
      const call = async (op: string, args: Record<string, unknown>) => {
        const replies = (await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: `apptool ${op} ` });
        const before = await replies.count();
        await sendAgentPrompt(await activeProject(), `apptool:${op}:${JSON.stringify(args)}`);
        await expect(replies).toHaveCount(before + 1, { timeout: 20_000 });
        const reply = await replies.last().innerText();
        return JSON.parse(reply.slice(reply.indexOf('{')));
      };
      expect(await call('autopilot.list', {})).toMatchObject({ ok: true, data: { projectAutoCreate: authorized, projectAutoCreateProviders: authorized ? [CLAUDE_PROVIDER, CODEX_PROVIDER] : [], tasks: [] } });
      let dialog!: Locator;
      const cancel = () => dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      const propose = async (branch: string, note = 'demo.md') => {
        await sendAgentPrompt(await activeProject(), `worktree_create:${branch} ${note} ${CODEX_PROVIDER}`);
        dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
        await expect(dialog).toBeVisible();
      };
      const create = (branch: string, content: string, taskId?: string) =>
        call('autopilot.create', { taskId, branch, content, provider: CODEX_PROVIDER, ...(taskId ? {} : { notes: ['.agent/features/demo.md'] }) });

      let taskId: string;
      if (authorized) {
        const first = await create('feature/auto-first', 'Implement the first worker task');
        expect(first).toMatchObject({ ok: true, data: { taskId: expect.any(String), delivery: { state: 'received' } } });
        taskId = first.data.taskId;
        await state(1);
        expect(await tasks()).toMatchObject([{ id: taskId, goal: 'Implement the first worker task', workers: [{ delegationId: first.data.worker.delegationId }] }]);
        await saveCodexPermission('Workspace');
        const second = await create('feature/auto-second', 'Implement the second worker task', taskId);
        expect(second).toMatchObject({ ok: true, data: { taskId, delivery: { state: 'received' } } });
        await state(2);
        await expectCodexPermission('feature/auto-first', CODEX_WORKER_PERMISSION.FULL_ACCESS);
        await expectCodexPermission('feature/auto-second', CODEX_WORKER_PERMISSION.WORKSPACE);
        await openings(0);
        for (const [branch, message] of [['auto-first', 'Implement the first worker task'], ['auto-second', 'Implement the second worker task']]) {
          await page.locator('.sidebar-item.worktree-child', { hasText: branch }).click();
          await expect((await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: message })).toHaveCount(1);
        }
        await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
        dialog = await openNewWorktreeDialog(page);
        await cancel();
        await openings(1);
        await state(2);
      } else {
        expect(await create('feature/denied-first', 'Do first')).toMatchObject({ ok: false, error: expect.stringContaining('permission required: create') });
        await openings(0);
        await propose('feature/cancel-first');
        await cancel();
        await openings(1);
        await state(0);
        expect(await tasks()).toEqual([]);
        await propose('feature/confirmed-first');
        await dialog.getByRole('button', { name: 'Create', exact: true }).click();
        await modalDismissed(dialog, 30_000);
        await state(1);
        await expectCodexPermission('feature/confirmed-first', CODEX_WORKER_PERMISSION.FULL_ACCESS);
        const [task] = await tasks();
        taskId = task.id;
        expect(await call('autopilot.list', {})).toMatchObject({ ok: true, data: { projectAutoCreate: false, tasks: [{ id: taskId }] } });
        expect(await create('feature/denied-next', 'Do next', taskId)).toMatchObject({ ok: false, error: expect.stringContaining('permission required: create') });
        await propose('feature/cancel-next', 'old.md');
        await cancel();
        await openings(3);
        await state(1);
        expect(await tasks()).toMatchObject([{ id: taskId, workers: task.workers }]);
        await page.locator('.sidebar-item.worktree-child', { hasText: 'confirmed-first' }).click();
        await expect((await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: '.agent/features/demo.md' })).toHaveCount(1);
      }
    });
  }

  test('project creation and parent permissions govern attaching, merging and closing workers', async () => {
    test.setTimeout(100_000);
    fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.agent/\n');
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
    const settings = await shelfModalPanel(page, '.project-edit-panel');
    const autoCreate = settings.getByLabel('Allow Autopilot to create worktrees');
    await expect(autoCreate).not.toBeChecked();
    await autoCreate.check();
    await settings.getByRole('group', { name: 'Allowed Agent Providers' }).getByRole('checkbox', { name: 'Claude' }).check();
    await settings.locator('.project-edit-footer .conn-btn-next').click();
    await modalDismissed(settings);
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/pilot demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await dialog.getByText('Autopilot task and permissions').click();
    await dialog.getByLabel('Task goal').fill('Ship two fixes');
    await expect(dialog.getByLabel('Create additional worktrees')).toHaveCount(0);
    await dialog.getByLabel('Assign existing worktree Agents').check();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    const panel = page.locator('.autopilot-panel:visible');
    await expect(panel.locator('.autopilot-worker-title')).toContainText('feature/pilot');
    const [task] = await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks);
    const call = async (op: string, args: Record<string, unknown>, expected: string) => {
      await sendAgentPrompt(await activeProject(), 'apptool:autopilot.' + op + ':' + JSON.stringify({ taskId: task.id, ...args }));
      await expect((await activeProject()).locator('.agent-messages:visible')).toContainText(expected, { timeout: 20_000 });
    };
    await call('create', { branch: 'feature/second', content: 'Implement second fix', model: FAKE_WORKTREE_MODEL.PRO, effort: 'max' }, 'apptool autopilot.create {"ok":true');
    await expect(page.locator('.autopilot-worker-total')).toHaveText('2 workers');
    await expect(panel.locator('.autopilot-worker:visible')).toHaveCount(2);
    const workersToggle = panel.locator('.autopilot-list-toggle');
    await workersToggle.click();
    await expect(panel.locator('.autopilot-worker:visible')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Autopilot permissions' }).click();
    await expect(panel.locator('.autopilot-editor')).toBeVisible();
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(workersToggle).toHaveAttribute('aria-expanded', 'false');
    await workersToggle.click();
    await expect(panel.locator('.autopilot-worker:visible')).toHaveCount(2);
    const child = (await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks))[0].workers.find(w => w.label.includes('second'))!;
    expect(child).toBeTruthy();
    expect(await page.evaluate(async id => Object.values((await window.shelfApi.project.getAll()).find(p => p.id === id)!.agentViews)[0].prefs,
      child.projectId)).toMatchObject({ model: FAKE_WORKTREE_MODEL.PRO, effort: 'max' });
    await expect(page.locator('.sidebar-item.active')).toContainText('WT Base');
    const card = panel.locator('.autopilot-worker').filter({ hasText: 'feature/second' });
    await card.getByRole('button', { name: 'Stop delegation for feature/second' }).click();
    await (await stopDelegationDialog(page)).getByRole('button', { name: 'Stop delegation', exact: true }).click();
    const second = page.locator('.sidebar-item.worktree-child', { hasText: 'feature/second' });
    await second.click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
    await call('candidates', {}, '"available":false');
    await sendAgentPrompt(await activeProject(), 'apptool:autopilot.attach:' + JSON.stringify({ taskId: task.id, projectId: child.projectId, agentViewId: child.agentViewId, content: 'Continue second fix' }));
    await openAttentionAuthorization(page);
    const picker = page.getByRole('dialog', { name: 'Select delegated Agent' });
    await picker.locator('.delegation-target', { hasText: 'feature/second' }).click();
    await expect(picker).toBeHidden();
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('apptool autopilot.attach {"ok":true');
    const worker = (await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks))[0].workers.find(w => w.projectId === child.projectId)!;
    expect(worker.delegationId).not.toBe(child.delegationId);
    await call('merge', { delegationId: worker.delegationId }, 'Autopilot permission required: merge');
    await panel.getByRole('button', { name: 'Autopilot permissions' }).click();
    await expect(panel.getByRole('button', { name: 'End task' })).toHaveCount(0);
    await panel.getByLabel('Fast-forward merge').check();
    await panel.getByRole('button', { name: 'Save permissions' }).click();
    const cwd = repo + '-feature-second';
    execFileSync('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', 'commit', '--allow-empty', '-m', 'second fix'], { cwd });
    const gitUser = ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com'];
    execFileSync('git', [...gitUser, 'commit', '--allow-empty', '-m', 'parent advanced'], { cwd: repo });
    await call('merge', { delegationId: worker.delegationId }, '"outcome":"non-ff"');
    execFileSync('git', [...gitUser, 'merge', '--no-edit', 'main'], { cwd });
    await call('merge', { delegationId: worker.delegationId }, '"outcome":"merged"');
    expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }))
      .toBe(execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }));
    await call('close', { delegationId: worker.delegationId }, 'Autopilot permission required: close');
    await panel.getByRole('button', { name: 'Autopilot permissions' }).click();
    await panel.getByLabel('Remove integrated worktrees').check();
    await panel.getByRole('button', { name: 'Save permissions' }).click();
    await call('close', { delegationId: worker.delegationId }, '"closed":true');
    await expect(second).toHaveCount(0);
    expect(fs.existsSync(cwd)).toBe(false);
    expect((await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks))[0].workers).toHaveLength(1);
    const last = task.workers[0];
    fs.unlinkSync(path.join(repo + '-feature-pilot', '.agent/features/demo.md'));
    await call('close', { delegationId: last.delegationId }, '"closed":true');
    await expect.poll(async () => (await page.evaluate(() => window.shelfApi.autopilot.current())).tasks).toEqual([]);
    const saved = JSON.parse(fs.readFileSync(path.join(userDataDir, 'autopilot-tasks.json'), 'utf8'));
    expect(saved.schemaVersion).toBe(2);
    expect(saved.state.tasks).toEqual([]);
    expect(saved.state.parents[0].grants.close).toBe(true);
    await app.close();
    app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } });
    page = await app.firstWindow();
    await page.locator('.sidebar-item').first().click();
    await expect(page.locator('.connect-prompt')).toBeVisible();
    await expect(page.locator('.autopilot-panel:visible')).toHaveCount(0);
    expect((await page.evaluate(() => window.shelfApi.autopilot.current())).tasks).toEqual([]);
  });

  test('restart retains a task and opens its original parent only after manual resume', async ({}, info) => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/resume demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await expect(dialog.getByRole('checkbox', { name: /Autopilot/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    await expect(page.locator('.autopilot-panel:visible')).toContainText('feature/resume');
    const [original] = await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks);
    await app.close();
    // Seed only this test's isolated persisted data with a historical empty task.
    const taskFile = path.join(userDataDir, 'autopilot-tasks.json');
    const saved = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
    saved.state.tasks.push({ ...saved.state.tasks[0], id: 'historical-empty', goal: 'Old empty task', workers: [] });
    const seededState = JSON.stringify(saved);
    fs.writeFileSync(taskFile, seededState);
    app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } });
    page = await app.firstWindow();
    await page.locator('.sidebar-item').first().click();
    await expect(page.getByRole('complementary', { name: 'Autopilot' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    const panel = page.locator('.autopilot-panel:visible');
    await expect(panel).toHaveCount(0);
    await connectToProject(page);
    await expect(panel.locator('.autopilot-notice')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Resume coordination' })).toHaveCount(0);
    expect(await page.evaluate(() => window.shelfApi.delegation.current())).toEqual([]);
    const row = panel.locator(`[data-delegation-id="${original.workers[0].delegationId}"]`);
    await expect(row).toBeVisible();
    await expect(row.locator('.autopilot-worker-status')).toHaveText('Awaiting resume');
    const description = row.locator('.autopilot-worker-detail[id]').getByText(original.goal, { exact: true });
    const details = row.getByRole('button', { name: /Details for/ });
    await expect(description).toBeHidden();
    await details.click();
    await expect(description).toHaveCount(1);
    await expect(description).toBeVisible();
    await expect(panel.getByText('Task actions', { exact: true })).toHaveCount(0);
    await details.click();
    await expect(description).toBeHidden();
    await expect(panel.getByRole('button', { name: 'Resume coordination' })).toHaveCount(0);
    await details.click();
    await expect(row.getByRole('button', { name: /Stop delegation for/ })).toBeEnabled();
    await panel.screenshot({ path: info.outputPath('saved-worker-before-resume.png'), animations: 'disabled' });
    await expect(panel).not.toContainText('Old empty task');
    expect(fs.readFileSync(taskFile, 'utf8')).toBe(seededState);
    await expect(panel.getByRole('button', { name: /Pause reports|Autopilot permissions/ })).toHaveCount(0);
    await row.getByRole('button', { name: 'Resume coordination', exact: true }).click();
    const messages = (await activeProject()).locator('.agent-messages:visible');
    const resumed = messages.locator('.agent-msg-fold').filter({ hasText: 'Task resumed — feature/resume' });
    await expect(resumed.locator('.fold-label')).toHaveText('Autopilot', { timeout: 20_000 });
    await expect(resumed.locator('.fold-body')).toHaveText('feature/resume');
    await expect(messages.locator('.agent-msg-reply', { hasText: 'Task resumed: feature/resume' })).toBeVisible();
    await expect(messages.locator('.agent-msg-user', { hasText: 'Task resumed: feature/resume' })).toHaveCount(0);
    await resumed.screenshot({ path: info.outputPath('autopilot-resumed-fold.png'), animations: 'disabled' });
    await expect(panel.getByRole('button', { name: 'Pause reports' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Resume coordination' })).toHaveCount(0);
    await expect(panel.locator('.autopilot-worker')).toHaveCount(1);
    await expect(row.getByRole('button', { name: /Stop delegation for/ })).toBeEnabled();
    const unblock = await blockAutopilotReplacement(app);
    try {
      await panel.getByRole('button', { name: 'Autopilot permissions' }).click();
      await panel.getByLabel('Assign existing worktree Agents').check();
      await panel.getByRole('button', { name: 'Save permissions' }).click();
      await expect(panel.locator('.autopilot-editor').getByRole('alert')).toContainText('Injected Autopilot atomic replacement failure');
      expect(fs.readFileSync(taskFile, 'utf8')).toBe(seededState);
    } finally {
      await unblock();
    }
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
    const [restored] = await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks);
    expect(restored).toMatchObject({ id: original.id, active: true, parent: original.parent, workers: original.workers });
    expect((await page.evaluate(() => window.shelfApi.delegation.current()))[0].delivery).toBeNull();
    await sendAgentPrompt(await activeProject(), 'apptool:agent_delegation.send:' + JSON.stringify({
      delegationId: restored.workers[0].delegationId, content: 'Check the current worktree state',
    }));
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('"state":"received"', { timeout: 20_000 });
  });

  test('releases only the confirmed saved worker after restart', async ({}, info) => {
    test.setTimeout(100_000);
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
    const settings = await shelfModalPanel(page, '.project-edit-panel');
    await settings.getByLabel('Allow Autopilot to create worktrees').check();
    await settings.getByRole('group', { name: 'Allowed Agent Providers' }).getByRole('checkbox', { name: 'Claude' }).check();
    await settings.locator('.project-edit-footer .conn-btn-next').click();
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/release-first demo.md ${CLAUDE_PROVIDER}`);
    const create = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await create.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(create, 30_000);
    const tasks = () => page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks);
    const [original] = await tasks();
    await sendAgentPrompt(await activeProject(), 'apptool:autopilot.create:' + JSON.stringify({
      taskId: original.id, branch: 'feature/release-second', content: 'Synthetic second assignment',
    }));
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('apptool autopilot.create {"ok":true');
    const [task] = await tasks();
    const [first, second] = task.workers;
    expect(task.workers).toHaveLength(2);

    async function restart() {
      await app.close();
      app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
        env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } });
      page = await app.firstWindow();
      await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
      await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
      await expect(page.locator('.connect-prompt')).toBeVisible();
      await expect(page.locator('.autopilot-panel')).toHaveCount(0);
      await connectToProject(page);
    }
    const panel = () => page.getByRole('complementary', { name: 'Autopilot' });
    const stop = (label: string) => panel().getByRole('button', { name: 'Stop delegation for ' + label, exact: true });
    await restart();
    await expect(panel().getByText('Awaiting resume', { exact: true })).toHaveCount(2);
    const firstRow = panel().locator(`[data-delegation-id="${first.delegationId}"]`);
    const secondRow = panel().locator(`[data-delegation-id="${second.delegationId}"]`);
    for (const row of [firstRow, secondRow]) {
      await row.getByRole('button', { name: /Details for/ }).click();
      await expect(row.locator('.autopilot-worker-status')).toHaveText('Awaiting resume');
      await expect(row.locator('.autopilot-worker-detail[id]').getByText(task.goal, { exact: true })).toBeVisible();
      await expect(row.getByRole('button', { name: 'Resume coordination for 2 workers', exact: true })).toBeVisible();
    }
    await expect(panel().locator('.autopilot-notice')).toHaveCount(0);
    await expect(panel().getByRole('button', { name: 'Resume coordination', exact: true })).toHaveCount(0);
    await stop(first.label).click();
    const canceled = await stopDelegationDialog(page);
    await canceled.getByRole('button', { name: 'Cancel' }).click();
    await expect(stop(first.label)).toBeFocused();
    await stop(first.label).click();
    const escaped = await stopDelegationDialog(page);
    await expect(escaped.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await escaped.page().keyboard.down('Escape').catch(error => {
      if (!escaped.page().isClosed()) throw error;
    });
    await expect(escaped).toBeHidden();
    await expect(stop(first.label)).toBeFocused();
    await expect.poll(tasks).toMatchObject([{ id: task.id, active: false, workers: [first, second] }]);
    const unblock = await blockAutopilotReplacement(app);
    try {
      await stop(first.label).click();
      await (await stopDelegationDialog(page)).getByRole('button', { name: 'Stop delegation', exact: true }).click();
      await expect(firstRow.getByRole('alert')).toContainText('Injected Autopilot atomic replacement failure');
      await expect(secondRow.getByRole('alert')).toHaveCount(0);
      await expect(panel().getByRole('alert')).toHaveCount(1);
      await expect.poll(tasks).toMatchObject([{ id: task.id, active: false, workers: [first, second] }]);
    } finally {
      await unblock();
    }
    await panel().screenshot({ path: info.outputPath('saved-worker-stop-button.png'), animations: 'disabled' });
    await stop(first.label).click();
    const confirmation = await stopDelegationDialog(page);
    await confirmation.screenshot({ path: info.outputPath('saved-worker-stop-confirmation.png'), animations: 'disabled' });
    await confirmation.getByRole('button', { name: 'Stop delegation', exact: true }).click();
    await expect.poll(tasks).toMatchObject([{ id: task.id, active: false, workers: [second] }]);
    await expect(stop(first.label)).toHaveCount(0);
    await expect(secondRow.getByRole('button', { name: 'Resume coordination', exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.shelfApi.delegation.current())).toEqual([]);

    await restart();
    await expect(stop(first.label)).toHaveCount(0);
    await expect(stop(second.label)).toBeEnabled();
    await panel().screenshot({ path: info.outputPath('saved-worker-after-restart.png'), animations: 'disabled' });
    await stop(second.label).click();
    await (await stopDelegationDialog(page)).getByRole('button', { name: 'Stop delegation', exact: true }).click();
    await expect(panel().getByRole('button', { name: /Resume coordination/ })).toHaveCount(0);
    await restart();
    await expect(panel().getByText(/Awaiting resume/)).toHaveCount(0);
    expect(await tasks()).toEqual([]);
    expect(fs.existsSync(repo + '-feature-release-first')).toBe(true);
    expect(fs.existsSync(repo + '-feature-release-second')).toBe(true);
  });

  test('independent worktree startup uses the settings default and allows a one-time override', async () => {
    // Test startup settings independently of the host's asynchronous font enumeration.
    await stubLocalFonts(page);
    await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+,');
    const settings = await shelfModalPanel(page, '.settings-panel');
    await settings.getByRole('tab', { name: 'Agent', exact: true }).click();
    await settings.getByRole('button', { name: '+ Add Agent Profile', exact: true }).click();
    await settings.getByRole('combobox', { name: 'Provider', exact: true }).selectOption(CLAUDE_PROVIDER);
    await settings.getByLabel('Model ID', { exact: true }).fill('independent-test-model');
    await settings.getByRole('tab', { name: 'Worktree', exact: true }).click();
    await settings.getByLabel('Default message').fill('Read these notes in order');
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-input').fill('feature/independent');
    await dialog.locator('.worktree-startup-tabs-override').selectOption(CLAUDE_PROVIDER);
    await dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input').check();
    await dialog.locator('summary', { hasText: 'Agent startup message' }).click();
    const instruction = dialog.getByRole('textbox', { name: 'Startup message', exact: true });
    await expect(instruction).toHaveValue('Read these notes in order');
    await instruction.fill(' ');
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Reset to default' }).click();
    await instruction.fill('Read this note first');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    await expect(page.locator('.sidebar-item.active.worktree-child')).toContainText('feature/independent');
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('Read this note first', { timeout: 12_000 });
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('.agent/features/demo.md');
    expect(await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks)).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')).settings.worktreeStartupText).toBe('Read these notes in order');
  });

  test('Create preferences update by model and persist only after the child confirms them', async () => {
    await openAgentFromProject(page);
    const parentPrefs = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0].agentViews);
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-input').fill('feature/prefs');
    await dialog.locator('.worktree-startup-tabs-override').selectOption(CLAUDE_PROVIDER);
    const model = dialog.getByLabel('Model', { exact: true });
    const effort = dialog.getByLabel('Effort', { exact: true });
    await model.selectOption({ label: FAKE_WORKTREE_MODEL.UNKNOWN_EFFORT });
    await expect(dialog).toContainText('No effort information for this model.');
    await expect(model).toBeEnabled();
    await expect(effort).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
    await model.selectOption({ label: FAKE_WORKTREE_MODEL.PRO });
    await effort.selectOption({ label: 'max' });
    await expect(effort.locator('option', { hasText: 'low' })).toHaveCount(0);
    await dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input').check();
    await dialog.locator('summary', { hasText: 'Agent startup message' }).click();
    await dialog.getByRole('textbox', { name: 'Startup message', exact: true }).fill('worktree_prefs');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    await expect((await activeProject()).locator('.agent-msg-reply:visible')).toContainText('"effort":"max"', { timeout: 12_000 });
    const projects = await page.evaluate(() => window.shelfApi.project.getAll());
    expect(projects.find(project => project.id === PROJECT_ID)?.agentViews).toEqual(parentPrefs);
    const child = projects.find(project => project.worktreeBranch === 'feature/prefs')!;
    expect(Object.values(child.agentViews)).toEqual([{ provider: CLAUDE_PROVIDER, name: 'Claude', prefs: { model: FAKE_WORKTREE_MODEL.PRO, effort: 'max' } }]);
    await expect((await activeProject()).locator('.agent-msg-reply:visible')).toHaveText(JSON.stringify({ cwd: child.cwd, model: FAKE_WORKTREE_MODEL.PRO, effort: 'max' }));
  });

  test('rejected Create preference blocks startup until the user explicitly clears it', async () => {
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-input').fill('feature/rejected');
    await dialog.locator('.worktree-startup-tabs-override').selectOption(CLAUDE_PROVIDER);
    await dialog.getByLabel('Model', { exact: true }).selectOption({ label: FAKE_WORKTREE_MODEL.REJECTED });
    await dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input').check();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature/rejected' })).toBeVisible();
    const overlay = (await activeProject()).locator('.agent-conn-overlay');
    await expect(overlay).toContainText('Child rejected the selected worktree model');
    const child = (await page.evaluate(() => window.shelfApi.project.getAll())).find(p => p.worktreeBranch === 'feature/rejected')!;
    expect(Object.values(child.agentViews)[0]).toMatchObject({ prefs: {}, pendingWorktreePrefs: { model: FAKE_WORKTREE_MODEL.REJECTED } });
    const startup = (await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: '.agent/features/demo.md' });
    await expect(startup).toHaveCount(0);
    await overlay.getByRole('button', { name: 'Retry with default model', exact: true }).click();
    await expect(startup).toHaveCount(1);
  });

  test('Create can clear inherited model to use the provider default', async () => {
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-input').fill('feature/provider-default');
    await dialog.locator('.worktree-startup-tabs-override').selectOption(CLAUDE_PROVIDER);
    const model = dialog.getByLabel('Model', { exact: true });
    await expect(model).toBeEnabled();
    await expect(model.locator('option:checked')).toHaveText('Inherit parent-model');
    await model.selectOption({ label: 'Use provider default' });
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog);
    const projects = await page.evaluate(() => window.shelfApi.project.getAll());
    expect(Object.values(projects.find(project => project.id === PROJECT_ID)!.agentViews)[0].prefs.model).toBe('parent-model');
    expect(Object.values(projects.find(project => project.worktreeBranch === 'feature/provider-default')!.agentViews)[0].prefs).toEqual({});
  });

  test('unavailable preferences clear inherited model and effort without changing the source', async () => {
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-input').fill('feature/clear-unavailable');
    await dialog.locator('.worktree-startup-tabs-override').selectOption(COPILOT_PROVIDER);
    await expect(dialog.getByLabel('Copy Agent settings from')).toHaveValue('source-copilot');
    await expect(dialog).toContainText('Sign in to see preference options.');
    for (const field of ['Model', 'Effort']) {
      const select = dialog.getByLabel(field, { exact: true });
      await expect(select).toBeDisabled();
      await expect(select.locator('option:checked')).toHaveText('Use provider default');
    }
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog);
    const projects = await page.evaluate(() => window.shelfApi.project.getAll());
    expect(projects.find(p => p.id === PROJECT_ID)!.agentViews['source-copilot'].prefs).toEqual({ model: 'inherited-model', effort: 'high' });
    expect(Object.values(projects.find(p => p.worktreeBranch === 'feature/clear-unavailable')!.agentViews)[0].prefs).toEqual({});
  });

  test('Antigravity is selectable and explains why pre-session preference discovery is unavailable', async () => {
    const result = await page.evaluate(({ provider, projectId }) => window.shelfApi.worktree.queryPrefs({
      requestId: 'antigravity-preview-fixture', projectId, provider, draft: {},
    }), { provider: ANTIGRAVITY_PROVIDER, projectId: PROJECT_ID });
    expect(result).toEqual({
      model: { state: 'unavailable', reason: expect.stringContaining('authenticated Agent View session') },
      effort: { state: 'unavailable', reason: expect.stringContaining('authenticated Agent View session') },
    });
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-startup-tabs-override').selectOption(ANTIGRAVITY_PROVIDER);
    await expect(dialog).toContainText('Antigravity advertises preferences in an authenticated Agent View session.');
  });

  test('delegated prefs are confirmed only after child sign-in, then the first task is sent once', async () => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/confirmed-login demo.md ${COPILOT_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await expect(dialog.getByRole('checkbox', { name: /Autopilot/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    const worker = page.locator('.autopilot-worker', { hasText: 'confirmed-login' });
    await worker.locator('.autopilot-worker-toggle').click();
    await expect(worker).toContainText('Child Agent requires authentication');
    await expect((await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: 'list reports ready for automatic delivery' })).toHaveCount(1);
    const readChildPrefs = () => page.evaluate(async () => Object.values((await window.shelfApi.project.getAll())
      .find(p => p.worktreeBranch === 'feature/confirmed-login')!.agentViews)[0]);
    const chosen = { model: FAKE_WORKTREE_MODEL.PRO, effort: 'max' };
    expect(await readChildPrefs()).toMatchObject({ prefs: {}, pendingWorktreePrefs: chosen, appPreferenceKeys: ['model', 'effort'] });
    await page.locator('.sidebar-item.worktree-child', { hasText: 'feature/confirmed-login' }).click();
    const pane = (await activeProject()).locator('.agent-auth-pane:visible');
    const startup = (await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: '.agent/features/demo.md' });
    await expect(pane).toBeVisible();
    await expect(startup).toHaveCount(0);
    await pane.getByRole('button', { name: 'Log in', exact: true }).click();
    await dismissFixtureLoginPrompt(page);
    await expect(pane).toHaveCount(0);
    await expect(startup).toHaveCount(1);
    expect(await readChildPrefs()).toEqual({ provider: COPILOT_PROVIDER, name: 'Copilot', prefs: chosen });
  });

  test('manual Autopilot uses the configured worker model before the first task', async () => {
    await openAgentFromProject(page);
    const parent = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0].agentViews);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/worker-default demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('inherit');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    await expect.poll(() => page.evaluate(async () => {
      const child = (await window.shelfApi.project.getAll()).find(p => p.worktreeBranch === 'feature/worker-default');
      return child && Object.values(child.agentViews)[0].prefs;
    })).toMatchObject({ model: FAKE_WORKTREE_MODEL.PRO, effort: 'max' });
    await expect(page.locator('.autopilot-worker-agent')).toContainText('(' + FAKE_WORKTREE_MODEL.PRO + ')');
    expect(await page.evaluate(async () => (await window.shelfApi.project.getAll())[0].agentViews)).toEqual(parent);
  });

  test('a retired worker preference initializes with provider defaults and reports fallback to the parent', async () => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/retired demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await dialog.getByLabel('Effort', { exact: true }).selectOption({ label: 'high' });
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    await expect(page.locator('.autopilot-worker-title')).toContainText('feature/retired');
    await expect.poll(() => page.evaluate(async () => {
      const child = (await window.shelfApi.project.getAll()).find(p => p.worktreeBranch === 'feature/retired');
      return child && Object.values(child.agentViews)[0];
    })).toMatchObject({ prefs: { effort: 'high' }, workerFallback: expect.stringContaining('requested effort') });
    await sendAgentPrompt(await activeProject(), 'apptool:autopilot.list:{}');
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('Preferred model unavailable. Using provider default model with the requested effort.');
  });

  test('a retired worker preference keeps an explicit effort rejected by the default child model pending for recovery', async () => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/retired demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await dialog.getByLabel('Effort', { exact: true }).selectOption({ label: 'max' });
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    const worker = page.locator('.autopilot-worker', { hasText: 'feature/retired' });
    await worker.locator('.autopilot-worker-toggle').click();
    await expect(worker).toContainText('Default child model rejected max effort');
    const childView = await page.evaluate(async () => Object.values((await window.shelfApi.project.getAll())
      .find(p => p.worktreeBranch === 'feature/retired')!.agentViews)[0]);
    expect(childView).toMatchObject({ pendingWorktreePrefs: { model: FAKE_WORKTREE_MODEL.PRO, effort: 'max' }, appPreferenceKeys: ['model'] });
    expect(childView.workerFallback).toBeUndefined();
  });

  for (const scenario of ['retries and delivers once', 'twice reports once', 'manual Retry takes precedence']) {
    test(`delegated worker capabilities timeout ${scenario}`, async () => {
      test.setTimeout(95_000);
      const twice = scenario === 'twice reports once';
      const manual = scenario === 'manual Retry takes precedence';
      if (twice) {
        await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click({ button: 'right' });
        await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
        const settings = await shelfModalPanel(page, '.project-edit-panel');
        await settings.getByLabel('Allow Autopilot to create worktrees').check();
        await settings.getByRole('group', { name: 'Allowed Agent Providers' }).getByRole('checkbox', { name: 'Claude' }).check();
        await settings.locator('.project-edit-footer .conn-btn-next').click();
        await modalDismissed(settings);
      }
      await openAgentFromProject(page);
      if (twice) {
        await sendAgentPrompt(await activeProject(), 'apptool:autopilot.create:' + JSON.stringify({
          branch: 'feature/init-timeout', content: 'Read this note', notes: ['.agent/features/demo.md'],
        }));
      } else {
        await sendAgentPrompt(await activeProject(), `worktree_create:feature/init-timeout demo.md ${CLAUDE_PROVIDER}`);
        const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
        await expect(dialog.getByRole('checkbox', { name: /Autopilot · delegate selected notes from/ })).toBeChecked();
        await dialog.getByRole('button', { name: 'Create', exact: true }).click();
      }
      const relation = () => page.evaluate(async () => (await window.shelfApi.delegation.current())[0]);
      await expect.poll(async () => (await relation())?.autopilot?.waiting, { timeout: 12_000 }).toBe(true);
      const attempts = () => {
        const file = path.join(userDataDir, 'worker-caps-attempts');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').length : 0;
      };
      await expect.poll(attempts).toBe(1);
      const original = await relation();
      if (manual) {
        const worker = page.locator('.autopilot-worker:visible', { hasText: 'feature/init-timeout' });
        await expect(worker.getByRole('button', { name: 'Intervene', exact: true })).toBeDisabled();
        expect(await page.evaluate(({ id, action }) => window.shelfApi.delegation.action({ id, action }),
          { id: original.id, action: DELEGATION.ACTION.INTERVENE })).toMatchObject({
          ok: false, error: expect.stringContaining('Child is not under active control'),
        });
        // During the starting overlay there is no Retry button. Send the same
        // init request as the manual Retry UI to exercise the main-side race.
        const runtime = await projectPage(page, original.spike.projectId);
        expect(await runtime.evaluate(async ({ spike }) => {
          const project = (await window.shelfApi.project.getAll()).find(p => p.id === spike.projectId)!;
          return window.shelfApi.agent.init(spike.tabId, project.cwd, project.connection, spike.provider,
            spike.agentViewId, { projectId: project.id, retry: true });
        }, original)).toBe(true);
      }
      await expect.poll(attempts, { timeout: 40_000 }).toBe(2);
      expect((await relation()).autopilot?.reports).toHaveLength(0);
      if (twice) {
        const createReply = (await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: 'apptool autopilot.create' });
        await expect(createReply).toContainText('getCapabilities timed out', { timeout: 38_000 });
        await expect(createReply).not.toContainText('Agent did not become ready');
      }
      if (twice) {
        expect(await relation()).toMatchObject({
          id: original.id, spike: { agentViewId: original.spike.agentViewId },
          autopilot: { waiting: true, ended: false, reports: [expect.objectContaining({ summary: expect.stringContaining('getCapabilities timed out') })] },
        });
        expect(attempts()).toBe(2);
        const [task] = (await page.evaluate(() => window.shelfApi.autopilot.current())).tasks;
        const [{ projectId, agentViewId, delegationId }] = task.workers;
        const parent = await activeProject();
        await sendAgentPrompt(parent, 'apptool:' + AUTOPILOT.OP.ATTACH + ':' + JSON.stringify({ taskId: task.id, projectId, agentViewId }));
        const recovery = parent.locator('.agent-msg-reply:visible').filter({ hasText: '"recovered":true' });
        await expect(recovery).toContainText('"needsDispatch":true');
        expect((await relation()).delivery).toBeNull();
        await sendAgentPrompt(parent, 'apptool:' + DELEGATION.OP.SEND + ':' + JSON.stringify({
          delegationId, content: 'Inspect .agent/features/demo.md after MCP recovery',
        }));
        await expect(parent.locator('.agent-msg-reply:visible').filter({ hasText: '"state":"received"' })).toBeVisible();
      }
      await page.locator('.sidebar-item.worktree-child', { hasText: 'init-timeout' }).click();
      const firstTask = (await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: '.agent/features/demo.md' });
      await expect(firstTask).toHaveCount(1);
      if (manual) {
        const retiredError = `ignored stale init error tabId=${original.spike.tabId} sessionId=${original.spike.agentViewId}`;
        await expect.poll(() => readLogText(userDataDir).includes(retiredError), { timeout: 38_000 }).toBe(true);
        await expect(firstTask).toHaveCount(1);
      }
      expect(await relation()).toMatchObject({
        id: original.id, spike: { agentViewId: original.spike.agentViewId, tabId: original.spike.tabId },
        autopilot: { waiting: false, ended: false, reports: twice ? [expect.any(Object)] : [] },
      });
      expect(attempts()).toBe(twice ? 3 : 2);
    });
  }

  test('delegated initialization retry updates the worker error and keeps reports after recovery', async ({}, info) => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/recover-worker demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await expect(dialog.getByRole('checkbox', { name: /Autopilot/ })).toBeChecked();
    await dialog.getByLabel('Model', { exact: true }).selectOption({ label: FAKE_WORKTREE_MODEL.REJECTED });
    await dialog.getByLabel('Effort', { exact: true }).selectOption({ label: 'max' });
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    const relation = () => page.evaluate(async () => (await window.shelfApi.delegation.current())[0]);
    await expect.poll(async () => (await relation())?.autopilot?.reports.length).toBe(1);
    const id = (await relation()).id;
    const worker = page.locator('.autopilot-worker', { hasText: 'feature/recover-worker' });
    const status = worker.locator('.autopilot-worker-status');
    const details = worker.getByRole('button', { name: /Details for/ });
    const error = worker.getByRole('alert');
    await expect(status).toHaveText('Error');
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await expect(error).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('worker-error-collapsed.png') });
    await details.click();
    await expect(error).toHaveText('Child rejected the selected worktree model');
    await page.screenshot({ path: info.outputPath('worker-error-expanded.png') });
    await page.locator('.sidebar-item.worktree-child', { hasText: 'recover-worker' }).click();
    const overlay = (await activeProject()).locator('.agent-conn-overlay');
    await overlay.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(overlay).toContainText('Child rejected the selected worktree model');
    expect(await relation()).toMatchObject({ id, autopilot: { waiting: true, ended: false, reports: [expect.any(Object)] } });
    await overlay.getByRole('button', { name: 'Retry with default model', exact: true }).click();
    await expect(overlay.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    await expect(status).toHaveText('Error');
    await expect(error).toHaveText('Child rejected the selected worktree model');
    await expect(error).toHaveText('Default child model rejected max effort');
    await expect(status).toHaveText('Error');
    await expect(details).toContainText('2 reports');
    await page.screenshot({ path: info.outputPath('worker-retry-error.png') });
    await overlay.getByRole('button', { name: 'Retry with default effort', exact: true }).click();
    await expect((await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: '.agent/features/demo.md' })).toHaveCount(1);
    expect(await relation()).toMatchObject({ id, autopilot: { waiting: false, ended: false } });
    await expect(status).toHaveText(/Running|Idle/);
    await expect(error).toHaveCount(0);
    await expect(details).toContainText('2 reports');
    await page.screenshot({ path: info.outputPath('worker-recovered.png') });
  });

  test('independent worktree auth shows the child sign-in prompt and sends startup once after login', async () => {
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-input').fill('feature/auth-local');
    await dialog.locator('.worktree-startup-tabs-override').selectOption(COPILOT_PROVIDER);
    await dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input').check();
    await expect(dialog).toContainText('Sign in to see preference options.');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 15_000);
    await expect(page.locator('.sidebar-item.active.worktree-child')).toContainText('feature/auth-local');
    const pane = (await activeProject()).locator('.agent-auth-pane:visible');
    await expect(pane).toBeVisible();
    const startup = (await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: '.agent/features/demo.md' });
    await expect(startup).toHaveCount(0);
    await pane.getByRole('button', { name: 'Log in', exact: true }).click();
    await dismissFixtureLoginPrompt(page);
    await expect(startup).toHaveCount(1);
    expect(await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks)).toHaveLength(0);
  });

  test('Autopilot sidebar hides Intervene for an unavailable worker until the parent recovers it', async () => {
    await openAgentFromProject(page);
    for (const [branch, note] of [
      ['feature/disconnected-worker', 'demo.md'],
      ['feature/connected-worker', 'next.md'],
    ]) {
      await sendAgentPrompt(await activeProject(), `worktree_create:${branch} ${note} ${CLAUDE_PROVIDER}`);
      const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
      await expect(dialog.getByRole('checkbox', { name: /Autopilot/ })).toBeChecked();
      await dialog.getByRole('button', { name: 'Create', exact: true }).click();
      await modalDismissed(dialog, 30_000);
      if (note === 'demo.md') await page.getByRole('button', { name: 'Pause reports' }).click();
    }
    fs.writeFileSync(path.join(userDataDir, 'release-a'), '');
    const worker = page.locator('.autopilot-worker', { hasText: 'feature/disconnected-worker' });
    const other = page.locator('.autopilot-worker', { hasText: 'feature/connected-worker' });
    const intervention = { name: 'Intervene', exact: true };
    await expect(worker.getByRole('button', intervention)).toBeEnabled();
    await expect(other.getByRole('button', intervention)).toBeEnabled();
    await expect(worker.locator('.autopilot-worker-status')).toHaveText(/Idle/);

    const project = page.locator('.sidebar-item.worktree-child', { hasText: 'feature/disconnected-worker' });
    await project.click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
    await expect(worker.locator('.autopilot-worker-status')).toHaveText('Disconnected');
    await expect(worker.getByRole('button', intervention)).toHaveCount(0);
    await expect(worker.getByRole('button', { name: 'Stop delegation for feature/disconnected-worker' })).toBeEnabled();
    await expect(other.getByRole('button', intervention)).toBeEnabled();

    const task = (await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks))
      .find(t => t.workers[0].label === 'feature/disconnected-worker')!;
    const { projectId, agentViewId, delegationId } = task.workers[0];
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
    const parent = await activeProject();
    await sendAgentPrompt(parent, 'apptool:autopilot.attach:' + JSON.stringify({
      taskId: task.id, projectId, agentViewId, content: 'Recovery must not dispatch this',
    }));
    await expect(parent.locator('.agent-msg-reply:visible').filter({ hasText: 'apptool autopilot.attach' }))
      .toContainText('"delegationId":"' + delegationId + '"');
    await expect(worker.locator('.autopilot-worker-status')).toHaveText(/Running|Idle/);
    expect((await page.evaluate(() => window.shelfApi.delegation.current())).find(e => e.id === delegationId)?.delivery?.state).toBe('received');
    await expect(worker.getByRole('button', intervention)).toBeEnabled();
    await worker.getByRole('button', intervention).click();
    await expect(worker.getByRole('button', { name: 'End intervention', exact: true })).toBeEnabled();
    const workerConversation = page.locator(`[data-view-project-id=${JSON.stringify(projectId)}] .agent-messages:visible`);
    await expect(workerConversation).toBeVisible();
    await expect(workerConversation.locator('.agent-msg-user').filter({ hasText: 'Recovery must not dispatch this' })).toHaveCount(0);
    await expect(other.getByRole('button', intervention)).toBeEnabled();
  });

  test('Autopilot stop confirmation centers over connected Projects and keeps its worker', async ({}, info) => {
    const owner = await openAgentFromProject(page);
    const target = 'feature/stop-disconnected-' + 'longworkername'.repeat(7);
    for (const [branch, note] of [
      [target, 'demo.md'],
      ['feature/stop-other', 'next.md'],
    ]) {
      await sendAgentPrompt(owner, `worktree_create:${branch} ${note} ${CLAUDE_PROVIDER}`);
      const create = await worktreePanel(page, NEW_WORKTREE_DIALOG);
      await expect(create.getByRole('checkbox', { name: /Autopilot/ })).toBeChecked();
      await create.getByRole('button', { name: 'Create', exact: true }).click();
      await modalDismissed(create, 30_000);
      if (note === 'demo.md') await page.getByRole('button', { name: 'Pause reports' }).click();
    }
    fs.writeFileSync(path.join(userDataDir, 'release-a'), '');
    const sidebar = page.getByRole('complementary', { name: 'Autopilot' });
    const ownerPanel = sidebar.getByRole('region', { name: /^WT Base \/ / });
    const worker = ownerPanel.locator('.autopilot-worker', { hasText: target });
    const details = worker.getByRole('button', { name: /^Details for .*1 report/ });
    await page.getByRole('group', { name: 'WT Base', exact: true }).click();
    await expect(details).toBeVisible();
    await details.click();
    await expect(worker).toContainText('Ready for review: demo.md');
    const child = page.getByRole('group', { name: target, exact: true });
    await child.click({ button: 'right' });
    await page.getByText('Disconnect', { exact: true }).click();
    await page.getByRole('group', { name: 'WT Base', exact: true }).click();
    await expect(worker.locator('.autopilot-worker-status')).toHaveText('Disconnected');
    await resizeAutopilot(page, 280);

    const stop = worker.getByRole('button', { name: 'Stop delegation for ' + target });
    const shell = await app.browserWindow(page);
    const composition = () => shell.evaluate(win => win.contentView.children.length);
    const relations = () => page.evaluate(async () => (await window.shelfApi.delegation.current())
      .filter(entry => entry.autopilot && !entry.autopilot.ended)
      .map(entry => ({ id: entry.id, name: entry.spike.projectName, owner: entry.main.projectId })));
    const original = await relations();
    expect(original).toEqual(expect.arrayContaining([
      { id: await worker.getAttribute('data-delegation-id'), name: target, owner: PROJECT_ID },
      expect.objectContaining({ name: 'feature/stop-other', owner: PROJECT_ID }),
    ]));
    const layout = () => sidebar.locator('.autopilot-sidebar-body').evaluate(el => ({
      height: el.scrollHeight, scroll: el.scrollTop,
      detailsHeight: el.querySelector('.autopilot-worker-detail')?.getBoundingClientRect().height,
    }));
    const capture = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css' });
    async function assertPopup(before: Awaited<ReturnType<typeof composition>>, list: Awaited<ReturnType<typeof layout>>) {
      const dialog = await stopDelegationDialog(page);
      await expect(dialog).toHaveAccessibleName('Stop delegation');
      const name = dialog.locator('.worktree-gate-body > p').first();
      await expect(name).toHaveText(target);
      const monoFont = await page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--font-mono').trim());
      expect(await name.evaluate((el, font) => {
        const reference = document.createElement('span');
        reference.style.fontFamily = font;
        el.append(reference);
        const matches = getComputedStyle(el).fontFamily === getComputedStyle(reference).fontFamily;
        reference.remove();
        return matches;
      }, monoFont)).toBe(true);
      const cancel = dialog.getByRole('button', { name: 'Cancel' });
      await expect(cancel).toBeFocused();
      await expect(cancel).toHaveCSS('outline-style', 'none');
      const shellFont = await page.locator('body').evaluate(el => getComputedStyle(el).fontFamily);
      expect(shellFont).toBe('Georgia, serif');
      await expect(dialog.page().locator('html')).toHaveCSS('--font-interface', '"Georgia", serif');
      await expect(dialog.page().locator('html')).toHaveCSS('--bg', getTheme('catppuccin-mocha').ui.bg);
      await expect(dialog.getByRole('button', { name: 'Stop delegation', exact: true }))
        .toHaveClass('conn-btn conn-btn-next');
      const dialogTitle = dialog.locator('#stop-delegation-title');
      await expect(dialogTitle).toHaveCSS('font-family', shellFont);
      await expect(dialogTitle).toHaveCSS('font-size', '16px');
      await expect(dialogTitle).toHaveCSS('line-height', '24px');
      for (const element of [
        dialog.getByText('Current work will continue.', { exact: false }),
        dialog.getByRole('button', { name: 'Cancel' }),
        dialog.getByRole('button', { name: 'Stop delegation', exact: true }),
      ]) {
        await expect(element).toHaveCSS('font-family', shellFont);
        await expect(element).toHaveCSS('font-size', '14px');
        await expect(element).toHaveCSS('line-height', '21px');
      }
      const box = (await dialog.locator('.autopilot-stop-dialog').boundingBox())!;
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThan(2);
      expect(Math.abs(box.y + box.height / 2 - viewport.height / 2)).toBeLessThan(2);
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(dialog).toHaveJSProperty('open', true);
      await expect.poll(composition).toBe(before);
      expect(await layout()).toEqual(list);
      expect(await relations()).toEqual(original);
      return dialog;
    }

    const before = (await composition())!;
    await expect(owner.locator('.agent-textarea:visible')).toBeVisible();
    await stop.click();
    const list = await layout();
    const dialog = await assertPopup(before, list);
    await capture('shell-stop-connected');
    const focusOrder = [
      ['confirm', dialog.getByRole('button', { name: 'Stop delegation', exact: true })],
      ['close', dialog.getByRole('button', { name: 'Close Stop delegation' })],
      ['cancel', dialog.getByRole('button', { name: 'Cancel' })],
    ] as const;
    for (const [name, button] of focusOrder) {
      await dialog.page().keyboard.press('Tab');
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS('outline-style', 'none');
      await capture(`shell-stop-tab-${name}`);
    }
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(stop).toBeFocused();
    expect(await composition()).toEqual(before);
    expect(await layout()).toEqual(list);
    await expect(details).toHaveAttribute('aria-expanded', 'true');

    await stop.click();
    const narrowDialog = await assertPopup(before, list);
    const previousViewport = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page.setViewportSize({ width: 280, height: 400 });
    const narrowCard = narrowDialog.locator('.autopilot-stop-dialog');
    const narrowName = narrowDialog.getByText(target, { exact: true });
    expect(await narrowCard.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right < innerWidth)).toBe(true);
    expect(await narrowName.evaluate(el => el.scrollWidth <= el.clientWidth &&
      el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight))).toBe(true);
    await narrowDialog.page().screenshot({ path: info.outputPath('stop-delegation-narrow.png'), scale: 'css' });
    await narrowDialog.getByRole('button', { name: 'Close Stop delegation' }).click();
    await page.setViewportSize(previousViewport);
    await expect(stop).toBeFocused();
    expect(await relations()).toEqual(original);

    await details.click();
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    const contentSize = await shell.evaluate(win => win.getContentSize());
    await shell.evaluate(win => win.setContentSize(1200, 320));
    await page.setViewportSize({ width: 1200, height: 320 });
    await expect.poll(async () => (await page.locator('.terminal-section').boundingBox())?.height).toBeLessThan(320);
    await sidebar.locator('.autopilot-sidebar-body').evaluate(el => { el.scrollTop = 56; });
    const collapsed = await layout();
    expect(collapsed.scroll).toBeGreaterThan(0);
    const shortWindow = (await composition())!;
    await stop.press('Enter');
    const keyboardDialog = await assertPopup(shortWindow, collapsed);
    for (const button of [
      keyboardDialog.getByRole('button', { name: 'Close Stop delegation' }),
      keyboardDialog.getByRole('button', { name: 'Stop delegation', exact: true }),
      keyboardDialog.getByRole('button', { name: 'Cancel' }),
    ]) {
      await keyboardDialog.page().keyboard.press('Shift+Tab');
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS('outline-style', 'none');
    }
    await keyboardDialog.page().keyboard.down('Escape').catch(error => {
      if (!keyboardDialog.page().isClosed()) throw error;
    });
    await expect(keyboardDialog).toBeHidden();
    await expect(stop).toBeFocused();
    expect(await layout()).toEqual(collapsed);
    await shell.evaluate((win, size) => win.setContentSize(size[0], size[1]), contentSize);
    await page.setViewportSize(previousViewport);

    await page.getByRole('group', { name: 'Second Parent', exact: true }).click();
    const other = await connectToProject(page);
    await openAgentTab(other);
    await sendAgentPrompt(other, 'Reply visible behind the Stop delegation popup');
    const reply = other.locator('.agent-msg-reply:visible').last();
    await expect(reply).toContainText('Reply visible behind');
    await details.click();
    await expect(worker).toContainText('Ready for review: demo.md');
    const otherBefore = (await composition())!;
    await expect(page.locator('.sidebar-item.active')).toContainText('Second Parent');
    const otherList = await layout();
    const replyBounds = await reply.boundingBox();
    await stop.click();
    const crossProjectDialog = await assertPopup(otherBefore, otherList);
    expect(await reply.boundingBox()).toEqual(replyBounds);
    // Simulate a Shell selection change while the modal blocks pointer input.
    await page.getByRole('group', { name: 'WT Base', exact: true }).evaluate(el => (el as HTMLElement).click());
    await expect(page.locator('.sidebar-item.active')).toContainText('WT Base');
    await expect(crossProjectDialog).toHaveAccessibleName('Stop delegation');
    expect(await relations()).toEqual(original);
    await page.getByRole('group', { name: 'Second Parent', exact: true }).evaluate(el => (el as HTMLElement).click());
    await expect(page.locator('.sidebar-item.active')).toContainText('Second Parent');
    expect(await reply.boundingBox()).toEqual(replyBounds);
    await capture('shell-stop-cross-project-with-reply');
    await crossProjectDialog.getByRole('button', { name: 'Stop delegation', exact: true }).click();
    await expect.poll(relations).toEqual(original.filter(relation => relation.name !== target));
    await expect(sidebar.getByRole('button', { name: 'Close Autopilot' })).toBeFocused();
    await expect(page.locator('.sidebar-item.active')).toContainText('Second Parent');
    expect(await reply.boundingBox()).toEqual(replyBounds);
    await expect(worker).toContainText('Ready for review: demo.md');
    expect(await composition()).toEqual(otherBefore);
    await expect(child).toBeVisible();
    expect(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf-8' }))
      .toContain('branch refs/heads/' + target);
  });

  test('Autopilot sidebar across projects preserves focus, drafts and owner routing', async ({}, info) => {
    test.setTimeout(100_000);
    await page.setViewportSize({ width: 1240, height: 900 });
    const entry = page.getByRole('button', { name: 'Autopilot', exact: true });
    const sidebar = page.getByRole('complementary', { name: 'Autopilot' });
    const base = sidebar.getByRole('region', { name: /^WT Base \/ / });
    const other = sidebar.getByRole('region', { name: /^Second Parent \/ / });
    const snapshot = () => page.evaluate(() => window.shelfApi.autopilot.current());
    const scenario = (branch: string, content: string) => 'apptool:autopilot.create:' + JSON.stringify({ branch, content });
    const branch = 'feature/' + 'long-worker-branch-'.repeat(8) + 'end';

    const owner = await openAgentFromProject(page);
    const composer = owner.locator('.agent-textarea:visible');
    await expect(composer).toBeEditable();
    await sendAgentPrompt(await activeProject(), scenario(branch, 'Review demo.md'));
    await expect(sidebar).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(entry).toHaveAttribute('aria-pressed', 'true');
    await base.getByRole('button', { name: 'Pause reports' }).click();
    await sidebar.getByRole('button', { name: 'Close Autopilot' }).click();
    await sendAgentPrompt(await activeProject(), scenario('feature/base-second', 'Review next.md'));
    await expect.poll(async () => (await snapshot()).tasks.flatMap(task => task.workers)).toHaveLength(2);
    await expect(sidebar).toHaveCount(0);
    await expect(entry.locator('.autopilot-attention')).toHaveCount(0);

    await page.locator('.sidebar-item', { hasText: 'Second Parent' }).click();
    const otherProject = await connectToProject(page);
    await openAgentTab(otherProject);
    await expect(otherProject.locator('.agent-textarea:visible')).toBeEditable();
    const otherTab = (await otherProject.locator('.agent-view:visible').getAttribute(LINK_OPEN.viewAttribute))!;
    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    await page.getByRole('button', { name: 'New note' }).click();
    await page.getByRole('dialog', { name: 'New note' }).getByRole('button', { name: 'Blank note' }).click();
    const draft = page.locator('.notes-textarea');
    await draft.fill('Draft in the second project');
    await otherProject.evaluate(({ tabId, content }) => window.shelfApi.agent.send(tabId, {
      inputMessage: {
        msgId: crypto.randomUUID(), source: { kind: 'agent-view' }, content, attachments: [], replyRequirement: 'none',
      },
    }), { tabId: otherTab, content: scenario('feature/other-first', 'Review next.md') });
    await expect(entry.locator('.autopilot-attention')).toBeVisible();
    await expect(sidebar).toHaveCount(0);
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue('Draft in the second project');
    await draft.pressSequentially('!');
    await entry.click();
    await expect(sidebar).toBeVisible();
    await expect(draft).toHaveValue('Draft in the second project!');
    await expect(entry.locator('.autopilot-attention')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close Notes' }).click();
    await expect(draft).toHaveCount(0);
    await expect(sidebar).toBeVisible();
    expect(await page.evaluate(async projectId => {
      const [note] = await window.shelfApi.notes.list(projectId);
      return (await window.shelfApi.notes.get(projectId, note.id))?.body;
    }, 'second-parent')).toBe('Draft in the second project!');
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
    await expect(base.locator('.autopilot-worker')).toHaveCount(2);
    await expect(other.locator('.autopilot-worker')).toHaveCount(1);
    await expect(base.getByRole('button', { name: 'Resume reports' })).toBeVisible();
    await expect(other.getByRole('button', { name: 'Pause reports' })).toBeVisible();
    await resizeAutopilot(page, 300);
    const long = base.locator('.autopilot-worker', { hasText: branch });
    expect(await long.locator('.autopilot-worker-title').evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight > 24)).toBe(true);
    fs.writeFileSync(path.join(userDataDir, 'release-a'), '');
    const report = long.getByRole('button', { name: 'Details for ' + branch + ', 1 report', exact: true });
    await report.click();
    await expect(long).toContainText('Ready for review: demo.md');

    await page.locator('.sidebar-item', { hasText: 'Second Parent' }).click();
    await expect(report).toHaveAttribute('aria-expanded', 'true');
    await expect(other.locator('.autopilot-worker')).toHaveCount(1);
    await base.getByRole('button', { name: 'Autopilot permissions' }).click();
    await base.getByLabel('Fast-forward merge').check();
    await base.getByRole('combobox', { name: 'Target branch' }).selectOption('base-target');
    await base.getByRole('button', { name: 'Save permissions' }).click();
    await expect.poll(async () => (await snapshot()).parents.map(owner => [owner.parent.projectId, owner.grants.merge, owner.grants.target]))
      .toEqual([[PROJECT_ID, true, 'base-target'], ['second-parent', false, '']]);
    await long.getByRole('button', { name: 'Send this report' }).click();
    await expect.poll(() => page.evaluate(async name => (await window.shelfApi.delegation.current())
      .find(worker => worker.spike.projectName === name)?.autopilot?.reports.map(item => item.summary), branch))
      .toEqual(['Revision verified']);
    await expect(base.getByRole('button', { name: 'Resume reports' })).toBeVisible();
    await expect(other.locator('.autopilot-worker')).toHaveCount(1);
    await expect(page.locator('.sidebar-item.active')).toContainText('Second Parent');

    const total = sidebar.locator('.autopilot-worker-total');
    const baseProject = page.locator('.sidebar-item', { hasText: 'WT Base' }).first();
    const baseSettings = (await snapshot()).parents.find(owner => owner.parent.projectId === PROJECT_ID)?.grants;
    const baseWorkers = (await snapshot()).tasks.filter(task => task.parent.projectId === PROJECT_ID)
      .map(task => ({ id: task.id, workers: task.workers }));
    await expect(total).toHaveText('3 workers');
    await baseProject.click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
    await expect(base).toHaveCount(0);
    await expect(other.locator('.autopilot-worker')).toHaveCount(1);
    await expect(total).toHaveText('1 worker');
    await page.screenshot({ path: info.outputPath('parent-disconnected.png') });

    await baseProject.click();
    await connectToProject(page);
    await expect(base.locator('.autopilot-worker')).toHaveCount(2);
    await expect(other.locator('.autopilot-worker')).toHaveCount(1);
    await expect(total).toHaveText('3 workers');
    const reconnected = await snapshot();
    expect(reconnected.parents.find(owner => owner.parent.projectId === PROJECT_ID)?.grants).toEqual(baseSettings);
    expect(reconnected.tasks.filter(task => task.parent.projectId === PROJECT_ID)).toMatchObject(baseWorkers);
    await page.screenshot({ path: info.outputPath('parent-reconnected.png') });

    const { tasks } = await snapshot();
    await app.close();
    app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } });
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1240, height: 900 });
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    const restoredSidebar = page.getByRole('complementary', { name: 'Autopilot' });
    const restoredBase = restoredSidebar.getByRole('region', { name: /^WT Base \/ / });
    const restoredOther = restoredSidebar.getByRole('region', { name: /^Second Parent \/ / });
    await expect(restoredSidebar.locator('.autopilot-worker-total')).toHaveText('0 workers');
    await page.locator('.sidebar-item', { hasText: 'Second Parent' }).click();
    await connectToProject(page);
    await expect(restoredSidebar.locator('.autopilot-worker-total')).toHaveText('1 worker');
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
    await connectToProject(page);
    await expect(restoredSidebar.locator('.autopilot-worker-total')).toHaveText('3 workers');
    await expect(restoredBase.locator('.autopilot-worker')).toHaveCount(2);
    await expect(restoredOther.locator('.autopilot-worker')).toHaveCount(1);
    for (const task of tasks) {
      const region = task.parent.projectId === PROJECT_ID ? restoredBase : restoredOther;
      for (const { delegationId, label } of task.workers) {
        const row = region.locator(`[data-delegation-id="${delegationId}"]`);
        await expect(row.locator('.autopilot-worker-title')).toHaveText(label);
        await expect(row.locator('.autopilot-worker-status')).toHaveText('Awaiting resume');
        await expect(row.getByRole('button', { name: /Stop delegation for/ })).toBeEnabled();
        await row.getByRole('button', { name: /Details for/ }).click();
        await expect(row.locator('.autopilot-worker-detail[id]').getByText(task.goal, { exact: true })).toBeVisible();
        await expect(row.getByRole('button', { name: 'Resume coordination', exact: true })).toBeVisible();
      }
    }
    const workerToggle = restoredBase.locator('.autopilot-list-toggle');
    await workerToggle.click();
    await expect(restoredBase.locator('.autopilot-worker:visible')).toHaveCount(0);
    await expect(restoredOther.locator('.autopilot-worker:visible')).toHaveCount(1);
    await workerToggle.click();
    await expect(restoredBase.locator('.autopilot-worker:visible')).toHaveCount(2);
    expect(await page.evaluate(() => window.shelfApi.delegation.current())).toEqual([]);
    expect((await snapshot()).tasks).toMatchObject(tasks.map(task => ({ id: task.id, active: false, workers: task.workers })));
    await page.screenshot({ path: info.outputPath('saved-workers-by-parent.png') });
    const selectedTask = tasks.find(task => task.workers.some(worker => worker.label === branch))!;
    const selectedWorker = restoredBase.locator('.autopilot-worker', { hasText: branch });
    await selectedWorker.getByRole('button', { name: 'Resume coordination', exact: true }).click();
    await expect.poll(async () => (await snapshot()).tasks.filter(task => task.active).map(task => task.id))
      .toEqual([selectedTask.id]);
    await expect(restoredBase.locator('.autopilot-worker-status').filter({ hasText: 'Awaiting resume' })).toHaveCount(1);
    await expect(restoredOther.locator('.autopilot-worker-status')).toHaveText('Awaiting resume');
  });

  test('Autopilot rejects stacked work and interrupts only the specified assignment', async () => {
    await openAgentFromProject(page);
    await sendAgentPrompt(await activeProject(), `worktree_create:feature/interrupt demo.md ${CLAUDE_PROVIDER}`);
    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    const card = page.locator('.autopilot-worker:visible');
    await expect.poll(() => page.evaluate(async () => (await window.shelfApi.delegation.current())[0]?.delivery?.state)).toBe('received');
    const [task] = await page.evaluate(async () => (await window.shelfApi.autopilot.current()).tasks);
    const { delegationId } = task.workers[0];
    async function call(op: string, args: Record<string, string> = {}) {
      const prefix = 'apptool agent_delegation.' + op + ' ';
      const replies = (await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: prefix });
      const previous = await replies.count();
      await sendAgentPrompt(await activeProject(), 'apptool:agent_delegation.' + op + ':' + JSON.stringify({ delegationId, ...args }));
      await expect(replies).toHaveCount(previous + 1);
      const reply = await replies.last().innerText();
      return JSON.parse(reply.slice(reply.indexOf(prefix) + prefix.length));
    }
    const status = await call('status');
    const first = status.data[0].activeWorkId;
    expect(first).toEqual(expect.any(String));
    const draft = path.join(repo + '-feature-interrupt', 'partial.txt');
    fs.writeFileSync(draft, 'partial edit');
    expect(await call('send', { content: 'This should never reach the child' })).toMatchObject({ ok: false, error: 'busy' });
    await expect(card.locator('.autopilot-worker-status')).toHaveText(/Running/);
    await expect(card.locator('.autopilot-worker-toggle')).toHaveCount(0);
    await card.getByRole('button', { name: 'Intervene' }).click();
    await expect(page.locator('.sidebar-item.active')).toContainText('feature/interrupt');
    await page.locator('.sidebar-item', { hasText: 'WT Base' }).first().click();
    expect(await call('cancel_work', { workId: first })).toMatchObject({ ok: false, error: expect.stringContaining('intervention') });
    await card.getByRole('button', { name: 'End intervention' }).click();
    expect(await call('cancel_work', { workId: first })).toMatchObject({ ok: true, data: { status: 'interrupt_requested' } });
    await expect.poll(async () => (await call('status')).data[0].execution).toBe('idle');
    expect(fs.readFileSync(draft, 'utf8')).toBe('partial edit');
    const second = await call('send', { content: 'Continue in this checkout using demo.md' });
    expect(second).toMatchObject({ ok: true, data: { state: 'received', workId: expect.any(String) } });
    expect(second.data.workId).not.toBe(first);
    expect(await call('cancel_work', { workId: first })).toMatchObject({ ok: true, data: { status: 'not_running' } });
    await expect(card.locator('.autopilot-worker-status')).toHaveText(/Running/);
    const stop = card.getByRole('button', { name: 'Stop delegation for feature/interrupt' });
    await stop.click();
    await (await stopDelegationDialog(page)).getByRole('button', { name: 'Cancel' }).click();
    await expect(stop).toBeVisible();
    await stop.click();
    await (await stopDelegationDialog(page)).getByRole('button', { name: 'Stop delegation', exact: true }).click();
    const panel = page.locator('.autopilot-panel:visible');
    await expect(page.locator('.autopilot-worker-total')).toHaveText('0 workers');
    await expect(card).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Autopilot permissions' })).toBeVisible();
    await panel.getByRole('button', { name: 'Pause reports' }).click();
    fs.writeFileSync(path.join(userDataDir, 'release-a'), '');
    await expect(card).toContainText('1 report');
    await expect(card).toContainText('Delegation ended');
    await expect(stop).toHaveCount(0);
    const [relation] = await page.evaluate(() => window.shelfApi.delegation.current());
    expect(relation.autopilot?.reports.map(report => report.workId)).toEqual([second.data.workId]);
    await panel.getByRole('button', { name: 'Resume reports' }).click();
    await expect(panel.getByRole('button', { name: 'Resume reports' })).toHaveCount(0);
    await expect(card).toContainText('1 report');
    expect((await page.evaluate(() => window.shelfApi.autopilot.current())).tasks[0]).toMatchObject({ active: true, workers: [] });
  });

  test('Autopilot keeps the parent focused while A reports and B is handed off; resume reviews and dispatches another round', async ({}, testInfo) => {
    await page.setViewportSize({ width: 1240, height: 900 });
    await openAgentFromProject(page);
    const cards = page.locator('.autopilot-worker');
    const guide = (card: Locator) => card.evaluate(row => {
      const { top, bottom } = row.getBoundingClientRect();
      const vertical = getComputedStyle(row, '::before');
      const horizontal = getComputedStyle(row, '::after');
      const start = top + parseFloat(vertical.top);
      const end = start + parseFloat(vertical.height);
      const elbow = top + parseFloat(horizontal.top) + parseFloat(horizontal.borderTopWidth);
      return {
        start,
        end,
        bottom,
        elbow,
        connected: vertical.left === horizontal.left &&
          vertical.borderLeftStyle === 'solid' && horizontal.borderTopStyle === 'solid',
      };
    });
    async function create(branch: string, note: string) {
      await sendAgentPrompt(await activeProject(), `worktree_create:${branch} ${note} ${CLAUDE_PROVIDER}`);
      const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
      await expect(dialog.getByRole('checkbox', { name: /Autopilot/ })).toBeChecked();
      await dialog.locator('.conn-btn-next').click();
      await modalDismissed(dialog, 30_000);
      await expect(page.locator('.sidebar-item.active')).toHaveText(/WT Base/);
      await expect((await activeProject()).locator('.agent-textarea:visible')).toBeFocused();
    }
    await create('feature/pilot-a', 'demo.md');
    await expect(cards).toHaveCount(1);
    const sole = await guide(cards.first());
    expect(sole.connected).toBe(true);
    expect(sole.end).toBeCloseTo(sole.elbow);
    expect(sole.end).toBeLessThan(sole.bottom);
    const toolbar = page.locator('.autopilot-toolbar');
    const toolbarBounds = (await toolbar.boundingBox())!;
    expect(sole.start - (toolbarBounds.y + toolbarBounds.height)).toBeGreaterThanOrEqual(4);
    await page.getByRole('button', { name: 'Pause reports' }).click();
    await create('feature/pilot-b', 'next.md');
    fs.writeFileSync(path.join(userDataDir, 'release-a'), '');
    await expect(cards).toHaveCount(2);
    const a = cards.filter({ hasText: 'pilot-a' });
    const b = cards.filter({ hasText: 'pilot-b' });
    async function expectWorkerIndent(card: Locator, hasReport: boolean) {
      const title = card.locator('.autopilot-worker-title');
      const agent = card.locator('.autopilot-worker-agent');
      const chevron = card.locator('.autopilot-worker-line .autopilot-chevron');
      const guideRight = await card.evaluate(row => {
        const elbow = getComputedStyle(row, '::after');
        return row.getBoundingClientRect().left + parseFloat(elbow.left) + parseFloat(elbow.width);
      });
      const branchLeft = (await title.boundingBox())!.x;
      expect(branchLeft).toBeCloseTo((await agent.boundingBox())!.x);
      expect(branchLeft - guideRight).toBeGreaterThan(0);
      expect(branchLeft - guideRight).toBeLessThanOrEqual(16);
      if (hasReport) {
        const arrow = (await chevron.boundingBox())!;
        expect(arrow.x).toBeGreaterThanOrEqual(guideRight);
        expect(arrow.x + arrow.width).toBeLessThanOrEqual(branchLeft);
      } else {
        await expect(chevron).toHaveCount(0);
      }
    }
    async function expectConnectedGuides() {
      const first = await guide(cards.first());
      const last = await guide(cards.last());
      expect(first.connected && last.connected).toBe(true);
      expect(first.end).toBeCloseTo(first.bottom);
      expect(first.end).toBeCloseTo(last.start);
      expect(last.end).toBeCloseTo(last.elbow);
      expect(last.end).toBeLessThan(last.bottom);
    }
    await expectConnectedGuides();
    const panel = page.locator('.autopilot-panel');
    const gear = panel.getByRole('button', { name: 'Autopilot permissions' });
    await expect(gear).toHaveCount(1);
    await expect(a.locator('.autopilot-worker-toggle')).toHaveAttribute('aria-expanded', 'false');
    const gearBounds = (await gear.boundingBox())!;
    const stopBounds = (await a.getByRole('button', { name: 'Stop delegation for feature/pilot-a' }).boundingBox())!;
    expect(gearBounds.x + gearBounds.width).toBeCloseTo(stopBounds.x + stopBounds.width);
    const heading = panel.locator('.autopilot-heading strong');
    const toggle = a.locator('.autopilot-worker-toggle');
    const branch = a.locator('.autopilot-worker-title');
    expect((await branch.boundingBox())!.x).toBeGreaterThan((await heading.boundingBox())!.x);
    await heading.hover();
    await expect(a).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await toggle.hover();
    await expect(a).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const panelBounds = (await panel.boundingBox())!;
    const resizeBounds = (await page.getByRole('separator', { name: 'Resize Autopilot' }).boundingBox())!;
    const workerBounds = (await a.boundingBox())!;
    const siblingBounds = (await b.boundingBox())!;
    for (const x of [resizeBounds.x + resizeBounds.width + 1, panelBounds.x + panelBounds.width - 2]) {
      for (const [row, adjacent, bounds] of [[a, b, workerBounds], [b, a, siblingBounds]] as const) {
        const y = bounds.y + bounds.height / 2;
        await page.mouse.move(x, y);
        await expect(row).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(adjacent).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button') === null, { x, y })).toBe(true);
      }
    }
    expect(await branch.evaluate(el => getComputedStyle(el).fontFamily)).toContain('monospace');
    await heading.hover();
    await a.getByRole('button', { name: 'Intervene', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(a.getByRole('button', { name: 'Intervene', exact: true })).toBeFocused();
    await expect(a.getByRole('button', { name: 'Intervene', exact: true })).toHaveCSS('outline-width', '2px');
    await expect(a).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await gear.click();
    await panel.getByLabel('Assign existing worktree Agents').check();
    await panel.getByRole('button', { name: 'Save permissions' }).click();
    await sendAgentPrompt(await activeProject(), 'apptool:autopilot.list:{}');
    const listReply = (await activeProject()).locator('.agent-msg-reply:visible').filter({ hasText: 'apptool autopilot.list ' }).last();
    await expect(listReply).toContainText('"projectAutoCreate":false');
    const response = await listReply.innerText();
    const listed = JSON.parse(response.slice(response.indexOf('apptool autopilot.list ') + 'apptool autopilot.list '.length)).data;
    expect(listed.grants.attach).toBe(true);
    expect(listed.tasks).toHaveLength(2);
    for (const task of listed.tasks) expect(task).not.toHaveProperty('grants');
    await a.locator('.autopilot-worker-toggle').click();
    await b.locator('.autopilot-worker-toggle').click();
    await expect(a).toContainText('Ready for review: demo.md');
    await expect(b).toContainText('Ready for review: next.md');
    await expectWorkerIndent(a, true);
    await expectConnectedGuides();
    await page.screenshot({ path: testInfo.outputPath('wide-reports.png') });
    await resizeAutopilot(page, 300);
    await page.setViewportSize({ width: 900, height: 700 });
    const reportAction = b.getByRole('button', { name: 'Send this report' });
    await expect(reportAction).toBeInViewport();
    await expectWorkerIndent(b, true);
    expect(await a.locator('.autopilot-worker-title').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('narrow-reports.png') });
    await page.setViewportSize({ width: 900, height: 320 });
    await reportAction.scrollIntoViewIfNeeded();
    await expect(reportAction).toBeInViewport();
    const composer = (await activeProject()).locator('.agent-view:visible .agent-input-area');
    await expect(composer.locator('.agent-textarea')).toBeInViewport();
    await expect.poll(() => page.locator('.autopilot-sidebar-body').evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    const branchBefore = (await b.locator('.autopilot-worker-title').boundingBox())!;
    await reportAction.click();
    await expect(b.getByRole('button', { name: 'Send this report' })).toHaveCount(0);
    await expect(b.locator('.autopilot-worker-toggle')).toHaveCount(0);
    await expect(b.locator('.autopilot-worker-detail, .autopilot-report-count')).toHaveCount(0);
    await expectWorkerIndent(b, false);
    expect((await b.locator('.autopilot-worker-title').boundingBox())!.x).toBeCloseTo(branchBefore.x);
    await expect(a).toContainText('Ready for review: demo.md');
    await page.getByRole('button', { name: 'Resume reports' }).click();
    await expect(a).toContainText('Revision verified');
    await expect(page.getByRole('button', { name: 'Resume reports' })).toHaveCount(0);
  });

  test('legacy secret files do not block durable child creation or auto-connect', async () => {
    const legacyFiles = new Map([
      ['project-secrets.json', 'retired side-car: do not parse or copy'],
      ['secret-key.local', 'retired local key'],
      ['secret-key.enc', 'retired OS-wrapped key'],
    ]);
    for (const [name, content] of legacyFiles) fs.writeFileSync(path.join(userDataDir, name), content);
    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-input').fill('feature/plain-env-child');
    await dialog.locator('.conn-btn-next').click();
    await modalDismissed(dialog, 30_000);
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature/plain-env-child' })).toHaveCount(1);
    await expect(page.locator('.connect-prompt')).toHaveCount(0, { timeout: 8_000 });
    const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8'));
    expect(document.projects).toHaveLength(2);
    for (const [name, content] of legacyFiles) expect(fs.readFileSync(path.join(userDataDir, name), 'utf8')).toBe(content);
  });

  test('agent proposal pre-fills the dialog but still requires the user to Create', async () => {
    await openAgentFromProject(page);
    const textarea = (await activeProject()).locator('.agent-textarea:visible');
    await expect(textarea).toBeVisible({ timeout: 5_000 });
    await textarea.fill(`delay:800|worktree_create:feature/proposed demo.md ${CODEX_PROVIDER}`);
    await textarea.press('Enter');

    const baseProject = page.locator('.sidebar-item', { hasText: 'WT Base' });
    const otherProject = page.locator('.sidebar-item', { hasText: 'Other Project' });
    await otherProject.click();
    await expect(otherProject).toHaveClass(/active/);

    const dialog = await worktreePanel(page, NEW_WORKTREE_DIALOG);
    await expect(dialog).toBeVisible({ timeout: 8_000 });
    await expect(dialog.page().getByRole('dialog', { name: 'New Worktree' })).toHaveClass(/\bshelf-modal-surface\b/);
    await expect(baseProject).toHaveClass(/active/);
    await expect(dialog.locator('.project-requester')).toHaveText('Requested by: WT Base');
    await expect(dialog.locator('.worktree-input')).toHaveValue('feature/proposed');
    await expect(dialog.locator('.worktree-startup-tabs-override')).toHaveValue(CODEX_PROVIDER);
    await expect(dialog.locator('.worktree-startup-terminal')).toBeChecked();
    const legacy = dialog.locator('summary').filter({ hasText: 'Legacy files' });
    await expect(legacy).toContainText('1 selected for migration');
    await expect(legacy.locator('..')).not.toHaveAttribute('open');
    await legacy.click();
    await expect(
      dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input[type="checkbox"]'),
    ).toBeChecked();
    await expect(
      dialog.locator('.worktree-note-row', { hasText: 'old.md' }).locator('input[type="checkbox"]'),
    ).not.toBeChecked();
    await dialog.locator('.settings-close').click();
    await modalDismissed(dialog, 5_000);
    await expect(baseProject).toHaveClass(/active/);

    const auditCard = (await activeProject())
      .locator('.agent-msg-fold:has(.fold-label:has-text("Shelf tool")):visible')
      .last();
    await expect(auditCard).toBeVisible({ timeout: 5_000 });
    await expect(auditCard.locator('.fold-subtitle')).toHaveText('propose_worktree_create');
    await auditCard.locator('.fold-header').click();
    await expect(auditCard.locator('.fold-body-code')).toContainText('"note": "demo.md"');
    await expect(auditCard.locator('.fold-body-code')).toContainText('"notePaths": [');
    await expect(auditCard.locator('.fold-body-code')).toContainText('".agent/features/demo.md"');
    await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(0);
  });

  test('migration rollback failure reveals full errors, logs them, and sends them to the base agent', async () => {
    await openAgentFromProject(page);

    const dialog = await openNewWorktreeDialog(page);
    await dialog.locator('.worktree-note-row', { hasText: 'demo.md' }).locator('input[type="checkbox"]').check();
    await dialog.locator('.worktree-input').fill('feature/fail');
    await dialog.locator('.conn-btn-next').click();

    const err = dialog.locator('.worktree-error');
    // This promise spans real worktree creation plus forced migration and
    // rollback failures. Wait for the operation boundary, not an 8s UI timing
    // assumption, while preserving every error-content assertion below.
    await expect(err).toContainText('FULL MIGRATION ERROR', { timeout: 30_000 });
    await expect(err).toContainText('copy failed: demo.md');
    await expect(err).toContainText('Rollback also failed');
    await expect(err).toContainText('FULL ROLLBACK ERROR');
    await expect(err).toContainText('worktree busy');
    await expect(dialog.getByPlaceholder('New branch name')).toHaveValue('feature/fail');
    await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();

    await expect.poll(() => readLogText(userDataDir), { timeout: 5_000 }).toContain('worktree-create');
    const logs = readLogText(userDataDir);
    expect(logs).toContain('"failedStep":"migrateNote"');
    expect(logs).toContain('FULL MIGRATION ERROR');
    expect(logs).toContain('"failedStep":"rollbackWorktreeRemove"');
    expect(logs).toContain('FULL ROLLBACK ERROR');

    await err.locator('button', { hasText: 'Send to agent' }).click();
    await modalDismissed(dialog, 5_000);

    const userMsg = (await activeProject()).locator('.agent-msg-user .agent-msg-content');
    await expect(userMsg.first()).toContainText('worktree create flow failed', { timeout: 8_000 });
    await expect(userMsg.first()).toContainText('Branch: feature/fail');
    await expect(userMsg.first()).toContainText(`Base cwd: ${repo}`);
    await expect(userMsg.first()).toContainText('FULL MIGRATION ERROR');
    await expect(userMsg.first()).toContainText('FULL ROLLBACK ERROR');
  });
});
