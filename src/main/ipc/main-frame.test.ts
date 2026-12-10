import type { WebContents, WebFrameMain } from 'electron';
import { expect, it, vi } from 'vitest';
import { bindDetachedProjectFrame, releaseDetachedProjectFrame, setProjectTabOwner, hasRegisteredTab, registerTab, requireMainWindowFrame, unregisterTab } from './main-frame';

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

it('hands off only the bound project and denies both senders while its presentation is suspended', () => {
  const main = mainEvent();
  const detached = createContents();
  const detachedEvent = { sender: detached, senderFrame: detached.mainFrame };
  expect(registerTab(main, 'first', 'first-tab')).toBe(true);
  expect(registerTab(main, 'second', 'second-tab')).toBe(true);
  bindDetachedProjectFrame('first', detached);
  try {
    setProjectTabOwner('first', null);
    expect(hasRegisteredTab(main, 'first-tab')).toBe(false);
    expect(hasRegisteredTab(detachedEvent, 'first-tab')).toBe(false);
    expect(hasRegisteredTab(main, 'second-tab')).toBe(true);
    setProjectTabOwner('first', detached);
    expect(hasRegisteredTab(detachedEvent, 'first-tab')).toBe(true);
    expect(hasRegisteredTab(main, 'first-tab')).toBe(false);
    expect(registerTab(detachedEvent, 'second', 'new-tab')).toBe(false);
    expect(hasRegisteredTab(detachedEvent, 'second-tab')).toBe(false);
    unregisterTab(main, 'first-tab');
    expect(hasRegisteredTab(detachedEvent, 'first-tab')).toBe(true);
    setProjectTabOwner('first', main.sender);
    expect(hasRegisteredTab(main, 'first-tab')).toBe(true);
    expect(hasRegisteredTab(detachedEvent, 'first-tab')).toBe(false);
  } finally {
    releaseDetachedProjectFrame('first', detached);
  }
});
