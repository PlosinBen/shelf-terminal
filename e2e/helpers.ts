import { test as base, type ElectronApplication, type Page, type TestInfo, expect } from '@playwright/test';
import { launchElectron, type ElectronActivation } from './launch-electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { FAKE_TEST_ENV } from '../agent-server/providers/fake/test-env';
import { E2E_BACKGROUND_WINDOWS_SWITCH } from '../src/shared/project-windows';
import { SHELF_MODAL, SHELF_MODAL_PARAM, type ShelfModalKind } from '../src/shared/shelf-modal';

export async function shelfModalPage(opener: Page, kind: ShelfModalKind): Promise<Page> {
  let target: Page | undefined;
  await expect.poll(() => {
    target = opener.context().pages().find(page => !page.isClosed() && page.url() &&
      new URL(page.url()).searchParams.get(SHELF_MODAL_PARAM) === kind);
    return !!target;
  }).toBe(true);
  return target!;
}

export async function shelfModalPanel(opener: Page, kind: ShelfModalKind, selector: string) {
  let target: Page | undefined;
  await expect.poll(async () => {
    target = opener.context().pages().find(page => !page.isClosed() && page.url()
      && new URL(page.url()).searchParams.get(SHELF_MODAL_PARAM) === kind);
    if (!target && await opener.locator(selector).isVisible()) target = opener;
    return !!target;
  }).toBe(true);
  return target!.locator(selector);
}

export async function findGlobalRequestPanel(opener: Page, selector = '.web-perm-overlay') {
  for (const candidate of opener.context().pages()) {
    const overlay = candidate.locator(selector);
    if (!candidate.isClosed() && await overlay.isVisible().catch(() => false)) return overlay;
  }
  return undefined;
}

export async function globalRequestPanel(opener: Page, selector?: string) {
  let panel: ReturnType<Page['locator']> | undefined;
  await expect.poll(async () => {
    panel = await findGlobalRequestPanel(opener, selector);
    return !!panel;
  }).toBe(true);
  return panel!;
}

export async function worktreePanel(opener: Page, selector = '.worktree-dialog') {
  let target: Page | undefined;
  await expect.poll(async () => {
    for (const candidate of opener.context().pages()) {
      const dialog = candidate.getByRole('dialog', { name: /^(New|Finish|Abandon) Worktree$/ });
      if (!candidate.isClosed() && await dialog.isVisible().catch(() => false)) {
        target = candidate;
        return true;
      }
    }
    return false;
  }).toBe(true);
  return target!.locator(selector);
}

export async function modalDismissed(panel: ReturnType<Page['locator']>, timeout?: number) {
  await expect.poll(() => panel.page().isClosed() || panel.isHidden().catch(() => panel.page().isClosed()), { timeout }).toBe(true);
}

export async function pressModalDismiss(button: ReturnType<Page['locator']>, key = 'Enter') {
  await button.press(key).catch(error => { if (!button.page().isClosed()) throw error; });
}

export async function selectFolderFromPicker(shell: Page, name?: string): Promise<void> {
  await shell.getByRole('button', { name: 'New project', exact: true }).click();
  let picker: Page | undefined;
  await expect.poll(async () => {
    picker = shell.context().pages().find(page => !page.isClosed() && page.url()
      && new URL(page.url()).searchParams.get(SHELF_MODAL_PARAM) === SHELF_MODAL.newProject);
    if (!picker && await shell.locator('.folder-picker-overlay').isVisible()) picker = shell;
    return !!picker;
  }).toBe(true);
  const target = picker!;
  await expect(target.locator('.fp-browser-path')).toContainText('/');
  if (name) await target.locator('.folder-picker-item', { hasText: name }).click();
  await target.getByRole('button', { name: /^(Select|Open)$/ }).click().catch(error => {
    if (!target.isClosed()) throw error;
  });
  await expect.poll(() => target.isClosed() || target.locator('.folder-picker-overlay').isHidden()).toBe(true);
}

export async function stopDelegationDialog(shell: Page) {
  const target = await shelfModalPage(shell, SHELF_MODAL.stopDelegation);
  return target.getByRole('dialog', { name: 'Stop delegation', exact: true });
}

export async function selectTheme(page: Page, theme: string) {
  await stubLocalFonts(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = await shelfModalPanel(page, SHELF_MODAL.settings, '.settings-panel');
  await settings.getByRole('combobox', { name: 'Theme' }).selectOption(theme);
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(settings);
}

function createTempUserDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-e2e-'));
}

function seedProjectsData(userDataDir: string) {
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), '[]', 'utf-8');
}

async function captureFailureScreenshots(app: ElectronApplication, testInfo: TestInfo) {
  await Promise.all(app.windows().filter(page => !page.isClosed()).map(async (page, index) => {
    const name = `electron-window-${index + 1}`;
    try {
      const screenshotPath = testInfo.outputPath(`${name}.png`);
      await page.screenshot({ path: screenshotPath, timeout: 3_000 });
      await testInfo.attach(name, { path: screenshotPath, contentType: 'image/png' });
    } catch (error) {
      console.warn(`Could not capture ${name}`, error);
    }
  }));
}

function preserveAppLogs(userDataDir: string, testInfo: TestInfo) {
  const logsDir = path.join(userDataDir, 'logs');
  try {
    if (fs.existsSync(logsDir)) {
      fs.cpSync(logsDir, testInfo.outputPath('logs'), { recursive: true });
    }
  } catch (error) {
    console.warn('Could not preserve Electron app logs', error);
  }
}

async function closeTestApp(app: ElectronApplication) {
  let child: ReturnType<ElectronApplication['process']> | undefined;
  try {
    child = app.process?.();
  } catch (error) {
    // Playwright can throw after disposing the Electron dispatcher on exit.
    if (!(error instanceof TypeError)) throw error;
    console.debug('Electron test process handle is unavailable during teardown', error.message);
  }
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  let onExit!: () => void;
  const exited = new Promise<void>(resolve => {
    onExit = resolve;
    child.once('exit', onExit);
  });
  const deadline = setTimeout(() => {
    console.warn('Electron test process did not close within 5 seconds. Terminating it to clean up userData.');
    child.kill('SIGKILL');
  }, 5_000);
  try {
    const closed = app.close().catch(() => exited);
    // Playwright's close can remain pending when the Electron process exits.
    await Promise.race([closed, exited]);
  } finally {
    clearTimeout(deadline);
    child.off('exit', onExit);
  }
}

/** Ensure home directory has enough subdirectories for folder picker tests */
function ensureTestDirectories() {
  const home = os.homedir();
  for (const name of ['shelf-test-a', 'shelf-test-b', 'shelf-test-c']) {
    const dir = path.join(home, name);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
  }
}

function cleanupTestDirectories() {
  const home = os.homedir();
  for (const name of ['shelf-test-a', 'shelf-test-b', 'shelf-test-c']) {
    const dir = path.join(home, name);
    if (fs.existsSync(dir)) fs.rmdirSync(dir);
  }
}

/**
 * Custom test fixture that guarantees Electron is killed even on failure.
 */
/**
 * Per-test scoped fixture: each test gets a fresh Electron launch + tempdir.
 *
 * Trade-off: ~3s startup × N tests adds to total run time (~3 min on the
 * full suite), but eliminates cross-test state leaks that previously made
 * the fresh-start layout smoke in `app-startup.spec.ts` order-dependent —
 * it expected 0 sidebar items but inherited 4 from prior tests that ran
 * setupProject. Worker-scope was a premature optimization.
 *
 * SHELF_TEST_MODE=1 swaps every agent-server backend lookup for the fake
 * provider (agent-server/providers/fake.ts) so renderer specs can drive
 * the full wire chain without real Claude/Copilot SDKs.
 */
export const test = base.extend<{
  // Opt-in: when a spec does `test.use({ capsFail: true })`, the agent-server
  // fake provider's gatherCapabilities throws (SHELF_TEST_CAPS_FAIL=1), driving
  // the init-'failed' path so a spec can assert the input-readiness gate. Default
  // false leaves every other spec's launch env unchanged.
  capsFail: boolean;
  // Specs that do not select named home subdirectories can run without
  // creating or cleaning the shared shelf-test-a/b/c project fixtures.
  homeProjectDirectories: boolean;
  isolatedLocalHome: boolean;
  // Opt-in: `test.use({ capsDelayMs: N })` holds the fake provider's
  // gatherCapabilities for N ms (SHELF_TEST_CAPS_DELAY), keeping init in
  // 'starting' long enough to assert the not-ready overlay before it clears.
  capsDelayMs: number;
  // Opt-in deterministic device-flow completion. Post-login caps failure
  // implies success because the failure is armed by the login-done transition.
  loginSuccess: boolean;
  postLoginCapsFail: boolean;
  nativePermissions: boolean;
  nativeApproval: boolean;
  copilotUsage: boolean;
  electronActivation: ElectronActivation;
  shelfApp: { app: ElectronApplication; page: Page; userDataDir: string };
}>({
  capsFail: [false, { option: true }],
  homeProjectDirectories: [true, { option: true }],
  isolatedLocalHome: [false, { option: true }],
  capsDelayMs: [0, { option: true }],
  loginSuccess: [false, { option: true }],
  postLoginCapsFail: [false, { option: true }],
  nativeApproval: [false, { option: true }],
  nativePermissions: [false, { option: true }],
  copilotUsage: [false, { option: true }],
  electronActivation: ['accessory', { option: true }],
  shelfApp: async ({ homeProjectDirectories, isolatedLocalHome, capsFail, capsDelayMs, loginSuccess, postLoginCapsFail, nativePermissions, nativeApproval, copilotUsage, electronActivation }, use, testInfo) => {
    const userDataDir = createTempUserDataDir();
    const executablePath = process.env.SHELF_E2E_PACKAGED_EXECUTABLE;
    let app: ElectronApplication | undefined;
    try {
      seedProjectsData(userDataDir);
      if (homeProjectDirectories) ensureTestDirectories();
      const isolatedEnv = isolatedLocalHome || executablePath ? { HOME: path.join(userDataDir, 'home'), TMPDIR: path.join(userDataDir, 'tmp') } : {};
      for (const dir of Object.values(isolatedEnv)) fs.mkdirSync(dir);
      app = await launchElectron({
        executablePath,
        args: [
          ...(executablePath ? ['--use-mock-keychain', `--${E2E_BACKGROUND_WINDOWS_SWITCH}`] : [path.join(__dirname, '..')]),
          `--user-data-dir=${userDataDir}`,
        ],
        // Keep the main window hidden even when Playwright is invoked directly.
        env: {
          ...process.env,
          ...isolatedEnv,
          SHELF_TEST_MODE: '1',
          NODE_ENV: 'test',
          ...(copilotUsage ? { [FAKE_TEST_ENV.COPILOT_USAGE]: '1', LOG_LEVEL: 'info' } : {}),
          ...(capsFail ? { [FAKE_TEST_ENV.CAPS_FAIL]: '1' } : {}),
          ...(capsDelayMs > 0 ? { [FAKE_TEST_ENV.CAPS_DELAY]: String(capsDelayMs) } : {}),
          ...((loginSuccess || postLoginCapsFail) ? { [FAKE_TEST_ENV.LOGIN_SUCCESS]: '1' } : {}),
          ...(postLoginCapsFail ? { [FAKE_TEST_ENV.POST_LOGIN_CAPS_FAIL]: '1' } : {}),
          ...(nativeApproval ? { [FAKE_TEST_ENV.NATIVE_APPROVAL]: '1' } : {}),
          ...(nativePermissions ? { [FAKE_TEST_ENV.NATIVE_PERMISSIONS]: '1' } : {}),
        },
      }, executablePath ? 'native' : electronActivation);
      if (executablePath) {
        const profile = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, userData: app.getPath('userData') }));
        expect(profile.packaged).toBe(true);
        expect(fs.realpathSync(profile.userData)).toBe(fs.realpathSync(userDataDir));
      }
      const page = await app.firstWindow();
      await page.waitForSelector('.app', { timeout: 10_000 });
      await use({ app, page, userDataDir });
    } finally {
      try {
        if (testInfo.status !== testInfo.expectedStatus) {
          preserveAppLogs(userDataDir, testInfo);
          if (app) await captureFailureScreenshots(app, testInfo);
        }
      } finally {
        if (app) await closeTestApp(app);
        try {
          if (homeProjectDirectories) cleanupTestDirectories();
        } finally {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        }
      }
    }
  },
});

export { expect } from '@playwright/test';

export async function stubLocalFonts(page: Page, families: string[] = []) {
  const stub = (names: string[]) => {
    Object.defineProperty(window, 'queryLocalFonts', {
      value: async () => names.map(family => ({ family })),
      configurable: true,
    });
  };
  await page.context().addInitScript(stub, families);
  await page.evaluate(stub, families);
}

/**
 * Open a Claude agent tab on the active project. Assumes a project is already
 * created and visible in the sidebar (use `setupProject` from the calling
 * spec). Right-clicks the `+` tab-add button to open the kind menu, then
 * clicks "Agent (Claude)".
 *
 * In SHELF_TEST_MODE the renderer still sees `provider='claude'`, but the
 * agent-server swaps the backend for the fake provider — so prompts use
 * the fake-provider scenario syntax (`text:`, `picker_single`, etc.).
 */
export async function openAgentTab(page: Page): Promise<void> {
  const tabs = page.locator('.tab-bar .tab');
  const initialCount = await tabs.count();
  await chooseAgentTab(page);
  // View allocation is asynchronous. A previous Agent can still be visible
  // until the new tab commits, so visibility alone does not identify this open.
  // See testing#3.
  await expect(tabs).toHaveCount(initialCount + 1);
  // `:visible` defends against transient stacking during tab switch and
  // any future fixture-scope changes; harmless under per-test fixture.
  await expect(page.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.agent-textarea:visible')).toBeVisible();
}

async function chooseAgentTab(page: Page) {
  await page.locator('.tab-add').click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Agent (Claude)' }).click();
}

/** The + menu can open the first Agent without launching the default tabs. */
export async function openAgentFromProject(shell: Page): Promise<Page> {
  if (await shell.locator('.connect-prompt').isVisible()) {
    const runtime = await connectToProject(shell, () => chooseAgentTab(shell));
    await expect(runtime.locator('.agent-textarea:visible')).toBeVisible();
    return runtime;
  }
  const runtime = await selectedProjectPage(shell);
  await openAgentTab(runtime);
  return runtime;
}

/**
 * Type a fake-provider scenario into the agent input and submit. Scenarios
 * are documented in `agent-server/providers/fake.ts`.
 */
export async function sendAgentPrompt(page: Page, scenario: string): Promise<void> {
  // `:visible` discipline as in openAgentTab — active project's textarea only.
  const ta = page.locator('.agent-textarea:visible');
  await ta.click();
  await ta.fill(scenario);
  const selectedSlash = page.locator('.agent-slash-menu:visible .agent-slash-item-selected .agent-slash-name');
  if (await selectedSlash.count() === 1 && await selectedSlash.textContent() === scenario) {
    await ta.press('Tab');
  }
  await ta.press('Enter');
}

export async function readActiveTerminalText(page: Page): Promise<string> {
  return await page.evaluate(() => {
    const cache = (window as unknown as { __shelfTerminalCache__?: Map<string, any> }).__shelfTerminalCache__;
    const visible = Array.from(document.querySelectorAll('.terminal-container'))
      .find((c) => (c as HTMLElement).offsetParent !== null) as HTMLElement | undefined;
    if (!cache || !visible) return '';
    for (const [, cached] of cache) {
      if (cached.term?.element && visible.contains(cached.term.element)) {
        const buf = cached.term.buffer.active;
        let out = '';
        for (let y = 0; y < buf.length; y++) {
          const line = buf.getLine(y);
          if (line) out += line.translateToString(true) + '\n';
        }
        return out;
      }
    }
    return '';
  });
}

/** Exercise the native confirmation IPC without displaying an OS dialog. */
export async function stubNativeConfirmation(app: ElectronApplication, accept: boolean) {
  await app.evaluate(({ dialog }, accept) => {
    const testDialog = Object.assign(dialog, { lastConfirmation: null as Electron.MessageBoxOptions | null });
    const showMessageBox = dialog.showMessageBox;
    dialog.showMessageBox = async (windowOrOptions, options?: Electron.MessageBoxOptions) => {
      if (!options) return showMessageBox(windowOrOptions as Electron.MessageBoxOptions);
      if (options.type !== 'question') return showMessageBox(windowOrOptions as Electron.BrowserWindow, options);
      dialog.showMessageBox = showMessageBox;
      testDialog.lastConfirmation = options;
      return { response: accept ? 0 : 1, checkboxChecked: false };
    };
  }, accept);
  return () => app.evaluate(({ dialog }) =>
    (dialog as typeof dialog & { lastConfirmation: Electron.MessageBoxOptions | null }).lastConfirmation);
}

/** Resolve the native project renderer created by the shell's Connect entry. */
export async function connectToProject(shell: Page, connect = () => shell.locator('.connect-prompt').click()): Promise<Page> {
  const [project] = await Promise.all([
    shell.context().waitForEvent('page', { predicate: page => page !== shell }),
    connect(),
  ]);
  await project.waitForURL(url => url.searchParams.has('projectWindow'));
  await expect(project.locator('.tab-bar .tab').first()).toBeVisible();
  return project;
}

/** Look up the exact project target for main-to-renderer test events. */
export async function projectContents(app: ElectronApplication, project: Page) {
  await project.waitForURL(url => url.searchParams.has('projectWindow'));
  return app.evaluateHandle(({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find(candidate => candidate.getURL() === url);
    if (!contents) throw new Error('Project renderer WebContents is unavailable');
    return contents;
  }, project.url());
}

export async function projectPage(shell: Page, projectId: string): Promise<Page> {
  const matches = (page: Page) => !page.isClosed() && !!page.url()
    && new URL(page.url()).searchParams.get('projectWindow') === projectId;
  let target: Page | undefined;
  await expect.poll(() => {
    target = shell.context().pages().find(matches);
    return !!target;
  }).toBe(true);
  return target!;
}

export async function selectedProjectPage(shell: Page): Promise<Page> {
  const projectId = await shell.locator('.sidebar-item.active').getAttribute('data-project-id');
  if (!projectId) throw new Error('Expected a selected project in the Shelf window');
  return projectPage(shell, projectId);
}
