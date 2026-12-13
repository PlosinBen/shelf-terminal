import { expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';

const { begin, route, send } = vi.hoisted(() => ({ begin: vi.fn(), route: vi.fn(), send: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('./authorization', () => ({ beginAuthorization: begin }));
vi.mock('./app-state', () => ({ getMainWindow: () => ({ webContents: { isDestroyed: () => false, send } }) }));
vi.mock('./detached-project-windows', () => ({ sendProjectAgentEvent: route }));
import { openWebTab, requestBrowserOpen } from './browser-open';

const meta = { projectId: 'project', url: 'https://example.test/login', origin: 'https://example.test', registrableDomain: null };

it('uses a per-call authorization and accepts only Open', async () => {
  begin.mockImplementation((_request, settle) => { settle('always'); return true; });
  await expect(requestBrowserOpen(meta, 'agent')).resolves.toBe('deny');
  expect(begin).toHaveBeenCalledWith(expect.objectContaining({ meta, tabId: 'agent', kind: 'browser-open' }), expect.any(Function), undefined);
  begin.mockImplementation((_request, settle) => { settle('open'); return true; });
  await expect(requestBrowserOpen(meta, 'agent')).resolves.toBe('open');
});

it('routes through actual detached ownership, using Main only when no detached owner receives it', () => {
  route.mockReturnValueOnce(true).mockReturnValueOnce(false);
  openWebTab(meta.projectId, meta.url);
  expect(route).toHaveBeenCalledWith(meta.projectId, IPC.WEB_OPEN_TAB, [{ projectId: meta.projectId, url: meta.url }]);
  expect(send).not.toHaveBeenCalled();
  openWebTab(meta.projectId, meta.url);
  expect(send).toHaveBeenCalledExactlyOnceWith(IPC.WEB_OPEN_TAB, { projectId: meta.projectId, url: meta.url });
});
