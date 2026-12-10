import type { WebContents, WebFrameMain } from 'electron';
import { expect, it, vi } from 'vitest';
import { hasRegisteredTab, registerTab, requireMainWindowFrame, unregisterTab } from './main-frame';

function createContents() {
  const frame = {} as WebFrameMain;
  return { mainFrame: frame, isDestroyed: () => false } as WebContents;
}

let mainContents = createContents();
vi.mock('../app-state', () => ({
  getMainWindow: () => ({ webContents: mainContents }),
}));

function mainEvent() {
  return { sender: mainContents, senderFrame: mainContents.mainFrame };
}

it('rejects a subframe and a separate renderer', () => {
  const shell = mainEvent();
  const other = createContents();
  const subframe = { ...shell, senderFrame: {} as WebFrameMain };
  const separate = { sender: other, senderFrame: other.mainFrame };

  expect(() => requireMainWindowFrame(subframe)).toThrow('Shelf main frame');
  expect(() => requireMainWindowFrame(separate)).toThrow('Shelf main frame');
  expect(registerTab(subframe, 'project', 'tab')).toBe(false);
  expect(registerTab(separate, 'project', 'tab')).toBe(false);
  expect(hasRegisteredTab(shell, 'tab')).toBe(false);
});

it('binds a registered tab to its project until teardown', () => {
  const shell = mainEvent();
  expect(registerTab(shell, 'project', 'tab')).toBe(true);
  expect(registerTab(shell, 'project', 'tab')).toBe(true);
  expect(registerTab(shell, 'other-project', 'tab')).toBe(false);
  expect(hasRegisteredTab(shell, 'tab')).toBe(true);
  expect(hasRegisteredTab({ ...shell, senderFrame: null }, 'tab')).toBe(false);
  unregisterTab(shell, 'tab');
  expect(hasRegisteredTab(shell, 'tab')).toBe(false);
});

it('drops tab ownership when the main window is replaced', () => {
  const old = mainEvent();
  expect(registerTab(old, 'project', 'tab')).toBe(true);
  mainContents = createContents();
  expect(hasRegisteredTab(old, 'tab')).toBe(false);
  expect(hasRegisteredTab(mainEvent(), 'tab')).toBe(false);
});
