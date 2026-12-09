import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';

const sentIpc: Array<{ channel: string; payload: any }> = [];
const fakeWin = {
  isDestroyed: () => false,
  webContents: { send: (channel: string, payload: any) => sentIpc.push({ channel, payload }) },
};
let hasWindow = true;

const ipcHandlers: Record<string, (e: unknown, payload: unknown) => void> = {};

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: any) => { ipcHandlers[ch] = fn; } },
}));
vi.mock('./app-state', () => ({ getMainWindow: () => (hasWindow ? fakeWin : null) }));
const { requestWebPermission, registerWebPermissionHandlers } = await import('./web-permission');

const META = { projectId: 'project-b', origin: 'https://kibana.corp.com', registrableDomain: 'corp.com', method: 'GET' };

function lastRequestId(): string {
  const req = [...sentIpc].reverse().find((m) => m.channel === IPC.WEB_PERMISSION_REQUEST);
  return req!.payload.requestId;
}

beforeAll(() => { registerWebPermissionHandlers(); });

beforeEach(() => {
  sentIpc.length = 0;
  hasWindow = true;
});

describe('web-permission', () => {
  it('shows the desktop popup and resolves from the renderer answer', async () => {
    const p = requestWebPermission(META);
    expect(sentIpc.find((m) => m.channel === IPC.WEB_PERMISSION_REQUEST)?.payload.origin).toBe(META.origin);
    expect(sentIpc.find((m) => m.channel === IPC.WEB_PERMISSION_REQUEST)?.payload.projectId).toBe(META.projectId);

    const requestId = lastRequestId();
    ipcHandlers[IPC.WEB_PERMISSION_RESOLVE](null, { requestId, decision: 'always' });

    await expect(p).resolves.toBe('always');
    // local popup dismissed
    expect(sentIpc.some((m) => m.channel === IPC.WEB_PERMISSION_CLOSE && m.payload.requestId === requestId)).toBe(true);
  });

  it('fails closed (deny) when there is no window', async () => {
    hasWindow = false;
    await expect(requestWebPermission(META)).resolves.toBe('deny');
  });

  it('times out to deny when nobody answers', async () => {
    vi.useFakeTimers();
    try {
      const p = requestWebPermission(META);
      vi.advanceTimersByTime(5 * 60_000 + 1);
      await expect(p).resolves.toBe('deny');
    } finally {
      vi.useRealTimers();
    }
  });
});
