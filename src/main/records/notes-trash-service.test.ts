import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import { saveSettings, loadSettings } from '../settings-store';
import { startNotesTrashRetention } from './notes-trash-service';

const { expireTrash } = vi.hoisted(() => ({ expireTrash: vi.fn() }));
let base: string;
let settings = DEFAULT_SETTINGS;
const root = { id: 'root', parentProjectId: null };

vi.mock('electron', () => ({ app: { getPath: () => base } }));
vi.mock('../app-state', () => ({ getSettings: () => settings }));
vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => ({ getAll: () => [root], get: () => root }),
}));
vi.mock('./markdown-note-repository', () => ({
  createMarkdownNoteRepository: () => ({ expireTrash }),
}));

afterEach(() => {
  vi.useRealTimers();
  expireTrash.mockReset();
  fs.rmSync(base, { recursive: true, force: true });
});

it('applies only the current trusted policy, pausing when the saved settings differ or vanish', async () => {
  vi.useFakeTimers();
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-trash-policy-'));
  const file = path.join(base, 'settings.json');
  await saveSettings({ ...DEFAULT_SETTINGS, notesTrashRetentionDays: 90 });
  const loaded = loadSettings();
  if (!loaded.ok) throw new Error(loaded.message);
  settings = loaded.value;
  const swept: unknown[] = [];
  expireTrash.mockImplementation(async (_root, policy: () => unknown) => { swept.push(policy()); });
  startNotesTrashRetention();
  const nextSweep = () => vi.advanceTimersByTimeAsync(60 * 60 * 1000);

  fs.writeFileSync(file, JSON.stringify({ notesTrashRetentionDays: 30 }));
  await nextSweep();
  fs.unlinkSync(file);
  await nextSweep();
  settings = { ...settings, notesTrashRetentionDays: 45 };
  await saveSettings(settings);
  await nextSweep();
  settings = DEFAULT_SETTINGS;
  await saveSettings(settings);
  await nextSweep();
  fs.unlinkSync(file);
  await nextSweep();
  expect(swept).toEqual([90, undefined, undefined, 45, 30, undefined]);
});
