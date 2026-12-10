import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let tempDir: string;
const exit = vi.fn();

vi.mock('electron', () => ({
  app: {
    getPath: () => tempDir,
    exit,
  },
  dialog: { showMessageBoxSync: vi.fn(() => 0) },
}));
vi.mock('./project-storage', () => ({ removeProjectStorage: vi.fn(async () => {}) }));

const { bootstrap } = await import('./bootstrap');

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-bootstrap-'));
  exit.mockReset();
  delete process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE;
});

afterEach(() => {
  delete process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('project repository bootstrap', () => {
  it('loads legacy config without writing migration output', async () => {
    const filePath = path.join(tempDir, 'projects.json');
    const legacy = [{
      id: 'legacy',
      name: 'Legacy',
      cwd: '/repo/legacy',
      connection: { type: 'local' },
      maxTabs: 5,
    }];
    fs.writeFileSync(filePath, JSON.stringify(legacy));

    const result = bootstrap();

    expect(result.projectsRepository.getAll()).toMatchObject([{ id: 'legacy', initScript: null }]);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual(legacy);
  });

  it('backs up invalid config before continuing with an empty repository', async () => {
    const filePath = path.join(tempDir, 'projects.json');
    fs.writeFileSync(filePath, '{');
    process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE = 'continue';

    const result = bootstrap();

    expect(result.projectsRepository.getAll()).toEqual([]);
    expect(fs.existsSync(filePath)).toBe(false);
    expect(fs.readdirSync(tempDir).some((name) => name.startsWith('projects.json.corrupt.'))).toBe(true);
  });

  it('leaves invalid config untouched when bootstrap chooses Quit', async () => {
    const filePath = path.join(tempDir, 'projects.json');
    fs.writeFileSync(filePath, '{');
    process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE = 'quit';

    expect(() => bootstrap()).toThrow('app exiting');

    expect(exit).toHaveBeenCalledWith(0);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('{');
  });
});

describe('settings bootstrap', () => {
  const settingsPath = () => path.join(tempDir, 'settings.json');

  it.each([false, true])('round-trips consultation preferences (versioned input: %s)', async versioned => {
    const { loadSettings, saveSettings } = await import('./settings-store');
    const input = {
      consultationDefaults: {
        codex: { model: ' custom-model ', effort: ' ', nativePermission: ':danger-full-access' },
        claude: { effort: 'high' },
        unregistered: { model: 'ignored' },
      },
    };
    fs.writeFileSync(settingsPath(), JSON.stringify(versioned ? { schemaVersion: 1, settings: input } : input));
    const expected = { codex: { model: 'custom-model' }, claude: { effort: 'high' } };
    const loaded = loadSettings();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.value.consultationDefaults).toEqual(expected);
    await saveSettings({ ...loaded.value, ...input });
    expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))).toMatchObject({ schemaVersion: 1 });
    expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).settings.consultationDefaults).toEqual(expected);
  });

  it.each([0, 7])('loads unversioned settings with maxProjectWindows=%i and writes supported fields on save', async (maxProjectWindows) => {
    const { DEFAULT_SETTINGS } = await import('@shared/defaults');
    const { saveSettings } = await import('./settings-store');
    const { FOCUS_WORKSPACE_CONTROLS_ACTION } = await import('@shared/types');
    const legacy = {
      themeName: 'tokyo-night', maxProjectWindows, sidebarWidth: 320,
      pmActive: true, pmProvider: { provider: 'openai' }, telegram: { botToken: 'legacy' },
      providerModels: { claude: [{ id: 'custom' }], ollama: [{ id: 'old' }] },
      keybindings: { search: DEFAULT_SETTINGS.keybindings[FOCUS_WORKSPACE_CONTROLS_ACTION], togglePm: 'mod+shift+m' },
    };
    fs.writeFileSync(settingsPath(), JSON.stringify(legacy));
    const { settings } = bootstrap();
    expect(settings).toEqual({
      ...DEFAULT_SETTINGS,
      themeName: 'tokyo-night',
      maxProjectWindows: maxProjectWindows || DEFAULT_SETTINGS.maxProjectWindows,
      sidebarWidth: 320,
      providerModels: { claude: [{ id: 'custom' }] },
      keybindings: {
        ...DEFAULT_SETTINGS.keybindings,
        search: DEFAULT_SETTINGS.keybindings[FOCUS_WORKSPACE_CONTROLS_ACTION],
        [FOCUS_WORKSPACE_CONTROLS_ACTION]: '',
      },
    });
    expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))).toEqual(legacy);
    await saveSettings(settings);
    expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))).toEqual({ schemaVersion: 1, settings });
    expect(bootstrap().settings).toEqual(settings);
  });

  it('backs up malformed settings before continuing with defaults', async () => {
    const { DEFAULT_SETTINGS } = await import('@shared/defaults');
    fs.writeFileSync(settingsPath(), '{');
    process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE = 'continue';
    expect(bootstrap().settings).toEqual(DEFAULT_SETTINGS);
    const [backup] = fs.readdirSync(tempDir).filter(name => name.startsWith('settings.json.corrupt.'));
    expect(backup).toBeDefined();
    expect(fs.readFileSync(path.join(tempDir, backup), 'utf8')).toBe('{');
    expect(fs.existsSync(settingsPath())).toBe(false);
  });

  it('preserves files with unsupported versions even when corrupt-file recovery would continue', () => {
    const document = '{"schemaVersion":2,"settings":{}}';
    fs.writeFileSync(settingsPath(), document);
    process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE = 'continue';
    expect(() => bootstrap()).toThrow('app exiting');
    expect(exit).toHaveBeenCalledWith(0);
    expect(fs.readFileSync(settingsPath(), 'utf8')).toBe(document);
    expect(fs.readdirSync(tempDir)).toEqual(['settings.json']);
  });
});
