import { afterEach, expect, test, vi } from 'vitest';
import {
  claimProjectTab,
  forgetProjectTab,
  isShelfSender,
  ownsProjectTab,
  requireProjectOrShell,
} from './project-windows';

const shellFrame = {};
const contents = { mainFrame: shellFrame, isDestroyed: () => false };
const shell = { sender: contents, senderFrame: shellFrame } as unknown as Electron.IpcMainInvokeEvent;
const child = { ...shell, senderFrame: {} } as unknown as Electron.IpcMainInvokeEvent;
const other = { ...shell, sender: { ...contents } } as unknown as Electron.IpcMainInvokeEvent;

vi.mock('electron', () => ({}));
vi.mock('./app-state', () => ({ getMainWindow: () => ({ webContents: contents }) }));

afterEach(() => forgetProjectTab('tab-a'));

test('privileged shell and tab actions bind to the registered main frame', () => {
  expect(isShelfSender(shell)).toBe(true);
  expect(isShelfSender(child)).toBe(false);
  expect(isShelfSender(other)).toBe(false);
  expect(claimProjectTab(child, 'project-a', 'tab-a')).toBe(false);
  expect(claimProjectTab(shell, 'project-a', 'tab-a')).toBe(true);
  expect(claimProjectTab(shell, 'project-b', 'tab-a')).toBe(false);
  expect(ownsProjectTab(shell, 'tab-a')).toBe(true);
  expect(ownsProjectTab(child, 'tab-a')).toBe(false);
  expect(ownsProjectTab(other, 'tab-a')).toBe(false);
  expect(() => requireProjectOrShell(child, 'project-a')).toThrow('Project belongs to another renderer');
});
