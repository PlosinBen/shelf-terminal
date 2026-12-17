import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_EVERYWHERE_ACTION } from '@shared/search-everywhere';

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

  it('uses 30 days for fresh and ordinary legacy settings', () => {
    expect(bootstrap().settings.notesTrashRetentionDays).toBe(30);
    fs.writeFileSync(settingsPath(), JSON.stringify({ fontSize: 18 }));
    expect(bootstrap().settings).toMatchObject({ notesTrashRetentionDays: 30, fontSize: 18 });
  });

  it('preserves Trash retention pause across bootstraps until a valid policy is saved', async () => {
    const { saveSettings } = await import('./settings-store');
    fs.writeFileSync(settingsPath(), '{');
    process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE = 'continue';
    expect(bootstrap().settings.notesTrashRetentionDays).toBe(0);
    delete process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE;
    const restarted = bootstrap().settings;
    expect(restarted.notesTrashRetentionDays).toBe(0);
    fs.writeFileSync(settingsPath(), JSON.stringify({ fontSize: 18 }));
    expect(bootstrap().settings).toMatchObject({ notesTrashRetentionDays: 0, fontSize: 18 });
    await saveSettings({ ...restarted, notesTrashRetentionDays: 75 });
    expect(bootstrap().settings.notesTrashRetentionDays).toBe(75);
  });

  it('defaults to the standard Search Everywhere shortcut on a fresh profile', async () => {
    const { loadSettings } = await import('./settings-store');
    expect(loadSettings()).toMatchObject({
      ok: true, value: { keybindings: { [SEARCH_EVERYWHERE_ACTION]: 'mod+shift+f', search: 'mod+f' } },
    });
  });

  it.each([
    { previous: undefined, search: 'mod+f', expected: 'mod+shift+f' },
    { previous: 'double-shift', search: 'mod+f', expected: 'mod+shift+f' },
    { previous: undefined, search: 'mod+shift+f', expected: '' },
    { previous: 'double-shift', search: 'mod+shift+f', expected: '' },
    { previous: '', search: 'mod+f', expected: '' },
    { previous: 'alt+shift+k', search: 'mod+shift+f', expected: 'alt+shift+k' },
  ])('loads Search Everywhere binding $previous with local search $search', async ({ previous, search, expected }) => {
    const { loadSettings, saveSettings } = await import('./settings-store');
    const settings = { keybindings: { [SEARCH_EVERYWHERE_ACTION]: previous, search } };
    for (const document of [settings, { schemaVersion: 1, settings }]) {
      const original = JSON.stringify(document);
      fs.writeFileSync(settingsPath(), original);
      const loaded = loadSettings();
      if (!loaded.ok) throw new Error(loaded.message);
      expect(loaded.value.keybindings).toMatchObject({ [SEARCH_EVERYWHERE_ACTION]: expected, search });
      expect(fs.readFileSync(settingsPath(), 'utf8')).toBe(original);
      await saveSettings(loaded.value);
      expect(loadSettings()).toEqual(loaded);
    }
  });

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
    const expected = [
      expect.objectContaining({ provider: 'codex', model: 'custom-model', worker: false, consultant: true }),
      expect.objectContaining({ provider: 'claude', effort: 'high', worker: false, consultant: true }),
    ];
    const loaded = loadSettings();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.value.agentProfiles).toEqual(expected);
    await saveSettings({ ...loaded.value, ...input });
    expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))).toMatchObject({ schemaVersion: 1 });
    expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).settings.agentProfiles).toEqual(expected);
  });

  it.each([false, true])('merges matching legacy profiles and honors an explicitly empty profile list (versioned: %s)', async versioned => {
    const { loadSettings, saveSettings } = await import('./settings-store');
    const input = {
      workerDefaults: {
        claude: { model: ' shared ', effort: ' high ' },
        codex: { nativePermission: ':danger-full-access' },
        copilot: { model: 'worker' },
      },
      consultationDefaults: { claude: { model: 'shared', effort: 'high' }, copilot: { model: 'consult' } },
    };
    const write = (settings: object) => fs.writeFileSync(settingsPath(), JSON.stringify(
      versioned ? { schemaVersion: 1, settings } : settings,
    ));
    write(input);
    const loaded = loadSettings();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.value.codexWorkerPermission).toBe(':danger-full-access');
    expect(loaded.value.agentProfiles).toEqual([
      expect.objectContaining({ provider: 'claude', model: 'shared', effort: 'high', worker: true, consultant: true }),
      expect.objectContaining({ provider: 'copilot', model: 'worker', worker: true, consultant: false }),
      expect.objectContaining({ provider: 'copilot', model: 'consult', worker: false, consultant: true }),
    ]);
    await saveSettings(loaded.value);
    const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).settings;
    expect(saved).not.toHaveProperty('workerDefaults');
    expect(saved).not.toHaveProperty('consultationDefaults');
    expect(saved.agentProfiles).toEqual(loaded.value.agentProfiles);

    write({ ...input, agentProfiles: [] });
    expect(loadSettings()).toMatchObject({ ok: true, value: { agentProfiles: [] } });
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

  it('drops legacy providerModels when loading and saving versioned settings', async () => {
    const { loadSettings, saveSettings } = await import('./settings-store');
    const legacy = { fontSize: 17, providerModels: { claude: [{ id: 'legacy-model' }] } };
    fs.writeFileSync(settingsPath(), JSON.stringify({ schemaVersion: 1, settings: legacy }));

    const loaded = loadSettings();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.value.fontSize).toBe(17);
    expect(loaded.value).not.toHaveProperty('providerModels');

    await saveSettings({ ...loaded.value, ...legacy });
    const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    expect(saved.settings.fontSize).toBe(17);
    expect(saved.settings).not.toHaveProperty('providerModels');
  });

  it.each([undefined, 'invalid', 'cmd'])('loads and round-trips Local Windows shell preference %s', async (localWindowsTerminalShell) => {
    const { loadSettings, saveSettings } = await import('./settings-store');
    fs.writeFileSync(settingsPath(), JSON.stringify({ schemaVersion: 1, settings: { localWindowsTerminalShell } }));
    const initial = loadSettings();
    if (!initial.ok) throw new Error(initial.message);
    expect(initial.value.localWindowsTerminalShell).toBe(localWindowsTerminalShell === 'cmd' ? 'cmd' : 'auto');
    await saveSettings(initial.value);
    expect(loadSettings()).toEqual(initial);
  });

  it('backs up malformed settings before continuing with defaults and pausing Notes Trash expiry', async () => {
    const { DEFAULT_SETTINGS } = await import('@shared/defaults');
    fs.writeFileSync(settingsPath(), '{');
    process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE = 'continue';
    expect(bootstrap().settings).toEqual({ ...DEFAULT_SETTINGS, notesTrashRetentionDays: 0 });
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
