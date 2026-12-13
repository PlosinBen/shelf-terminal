import { expect, it, vi } from 'vitest';
import { AUTHORIZATION_TIMEOUT_MS } from '@shared/authorization';

const { begin } = vi.hoisted(() => ({ begin: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('./authorization', () => ({ beginAuthorization: begin }));
import { requestWebPermission } from './web-permission';

const meta = { projectId: 'project', origin: 'https://example.test', registrableDomain: null, method: 'GET' };

it('attaches the trusted caller and a five-minute deadline and forwards an allowed decision', async () => {
  begin.mockImplementation((_request, settle) => { settle('always'); return true; });
  const live = () => true;
  const before = Date.now();
  await expect(requestWebPermission(meta, 'agent', live)).resolves.toBe('always');
  expect(begin).toHaveBeenCalledWith(expect.objectContaining({
    projectId: 'project', tabId: 'agent', kind: 'web-fetch', meta,
  }), expect.any(Function), live);
  expect(begin.mock.calls[0][0].expiresAt).toBeGreaterThanOrEqual(before + AUTHORIZATION_TIMEOUT_MS);
});

it('denies if the broker is unavailable', async () => {
  begin.mockReturnValue(false);
  await expect(requestWebPermission(meta)).resolves.toBe('deny');
});
