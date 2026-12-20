import { test as base, type ElectronApplication, type Page, type TestInfo, expect } from '@playwright/test';
import { launchElectron, type ElectronActivation } from './launch-electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { FAKE_TEST_ENV } from '../src/agent-server/providers/fake/test-env';
import { removeAppSkillProjections } from '../src/shared/skill-projection-fs';
import { GLOBAL_REQUEST_SURFACE_CLASS } from '../src/shared/shelf-modal';
export async function shelfModalPanel(opener: Page, selector: string) {
  const panel = opener.locator('dialog:modal').locator(selector);
  await expect(panel).toBeVisible();
  return panel;
}

export async function findGlobalRequestPanel(opener: Page, selector = '.web-perm-overlay') {
  const panel = opener.locator(`dialog:modal.${GLOBAL_REQUEST_SURFACE_CLASS}`).locator(selector);
  return await panel.isVisible() ? panel : undefined;
}

/** Hidden Electron fixtures simulate the OS focus query while testing renderer pane attribution. */
export async function stubFocusedShelfWindow(app: ElectronApplication, page: Page) {
  await app.evaluate(({ BrowserWindow }, url) => {
    BrowserWindow.getFocusedWindow = () => BrowserWindow.getAllWindows()
      .find(window => window.webContents.getURL() === url) ?? null;
  }, page.url());
}

export async function openAttentionAuthorization(page: Page) {
  await page.locator('.attention-queue-entry').click();
  await page.locator('.attention-queue-row').filter({ hasText: '授權' }).first().click();
}

export async function globalRequestPanel(opener: Page, selector = '.web-perm-overlay') {
  const panel = opener.locator(`dialog:modal.${GLOBAL_REQUEST_SURFACE_CLASS}`).locator(selector);
  await expect(panel).toBeVisible();
  return panel;
}

export async function worktreePanel(opener: Page, selector = '.worktree-dialog') {
  const dialog = opener.getByRole('dialog', { name: /^(New|Finish|Abandon) Worktree$/ });
  const panel = dialog.locator(selector);
  await expect(panel).toBeVisible();
  return panel;
}

export async function modalDismissed(panel: ReturnType<Page['locator']>, timeout?: number) {
  await expect(panel).toBeHidden({ timeout });
}

export async function pressModalDismiss(button: ReturnType<Page['locator']>, key = 'Enter') {
  await button.press(key);
}

export async function selectFolderFromPicker(shell: Page, name?: string): Promise<void> {
  await shell.getByRole('button', { name: 'New project', exact: true }).click();
  const picker = shell.getByRole('dialog', { name: 'New Project' });
  await expect(picker.locator('.fp-browser-path')).toContainText('/');
  if (name) await picker.locator('.folder-picker-item', { hasText: name }).click();
  await picker.getByRole('button', { name: /^(Select|Open)$/ }).click();
  await expect(picker).toBeHidden();
}

export async function stopDelegationDialog(shell: Page) {
  return shell.getByRole('dialog', { name: 'Stop delegation', exact: true });
}

export async function selectTheme(page: Page, theme: string) {
  await stubLocalFonts(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = await shelfModalPanel(page, '.settings-panel');
  await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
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

export async function closeTestApp(app: ElectronApplication) {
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
 * provider (src/agent-server/providers/fake/index.ts) so renderer specs can drive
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
          ...(executablePath ? ['--use-mock-keychain'] : [path.join(__dirname, '..')]),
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
          if (isolatedLocalHome || executablePath) {
            const apps = path.join(userDataDir, 'home', '.shelf', 'apps');
            if (fs.existsSync(apps)) {
              for (const entry of fs.readdirSync(apps, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;
                removeAppSkillProjections(path.join(apps, entry.name, 'skills'));
              }
            }
          }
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
 * clicks "Claude".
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
  await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Claude', exact: true }).click();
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
 * are documented in `src/agent-server/providers/fake/index.ts`.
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

/** Connect the selected project and wait for one of its tabs in the shell. */
export async function connectToProject(shell: Page, connect = () => shell.locator('.connect-prompt').click()): Promise<Page> {
  await connect();
  return selectedProjectPage(shell);
}

/** Look up the shell target for main-to-renderer test events. */
export async function projectContents(app: ElectronApplication, project: Page) {
  return app.evaluateHandle(({ BrowserWindow }, url) => {
    const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === url)?.webContents;
    if (!contents) throw new Error('Shelf window WebContents is unavailable');
    return contents;
  }, project.url());
}

/** Wait for a project to mount, including when it is running in the background. */
export async function projectPage(shell: Page, projectId: string): Promise<Page> {
  await expect(shell.locator(`[data-view-project-id=${JSON.stringify(projectId)}]`).first()).toBeAttached();
  return shell;
}

export async function selectedProjectPage(shell: Page): Promise<Page> {
  const projectId = await shell.locator('.terminal-section').getAttribute('data-active-project-id');
  if (!projectId) throw new Error('Expected a selected project in the Shelf window');
  await expect(shell.locator(`[data-view-project-id=${JSON.stringify(projectId)}] > :visible`).first()).toBeVisible();
  await expect(shell.locator('.tab-bar .tab').first()).toBeVisible();
  return shell;
}

export function holdIpcUntilReleased(app: ElectronApplication, channel: string) {
  return app.evaluateHandle(({ ipcMain }, name) => {
    const handlers = (ipcMain as any)._invokeHandlers;
    const original = handlers.get(name);
    if (!original) throw new Error(`No IPC handler for ${name}`);
    let release = () => {};
    const pending = new Promise<void>(resolve => { release = resolve; });
    ipcMain.removeHandler(name);
    ipcMain.handle(name, async (...args) => {
      await pending;
      return original(...args);
    });
    return () => {
      ipcMain.removeHandler(name);
      ipcMain.handle(name, original);
      release();
    };
  }, channel);
}

export async function expectDisabledButtonStyle(button: import('@playwright/test').Locator) {
  const page = button.page();
  await expect(button).toBeDisabled();
  await page.mouse.move(0, 0);
  const appearance = () => button.evaluate(element => {
    const { backgroundColor, borderColor, color, filter } = getComputedStyle(element);
    return { backgroundColor, borderColor, color, filter };
  });
  const idle = await appearance();
  await button.hover();
  await expect.soft(button).toHaveCSS('opacity', '0.5');
  await expect.soft(button).toHaveCSS('cursor', 'default');
  await expect.poll(appearance).toEqual(idle);
  await page.mouse.down();
  try {
    await expect.poll(appearance).toEqual(idle);
  } finally {
    await page.mouse.up();
  }
}
