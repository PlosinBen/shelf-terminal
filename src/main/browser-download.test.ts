import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Connection } from '@shared/types';

const mocks = vi.hoisted(() => ({
  project: vi.fn(), permission: vi.fn(), read: vi.fn(), save: vi.fn(), cleanup: vi.fn(),
  grant: vi.fn(), remember: vi.fn(), connector: vi.fn(),
}));
vi.mock('./projects/repository-provider', () => ({ getProjectsRepository: () => ({ get: mocks.project }) }));
vi.mock('./web-permission', () => ({ requestWebPermission: mocks.permission }));
vi.mock('./web-session', () => ({ readBrowserDownload: mocks.read }));
vi.mock('./file-transfer', () => ({ maybeScheduleCleanup: mocks.cleanup }));
vi.mock('./web-download-grants', () => ({ hasDownloadGrant: mocks.grant, rememberDownloadGrant: mocks.remember }));
vi.mock('./connector', () => ({ createConnector: mocks.connector }));

import { bindDownloadTarget, browserDownload, browserDownloadFilename } from './browser-download';

const url = 'https://example.test:443/report?q=secret';
const local: Connection = { type: 'local' };
const bytes = Buffer.from([255, 1, 0]);
let cwd: string;
let connection: Connection;
let live: boolean;

beforeEach(() => {
  vi.resetAllMocks();
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-download-'));
  connection = local;
  live = true;
  mocks.project.mockImplementation(() => ({ cwd, connection }));
  mocks.connector.mockImplementation(config => ({ config, isCurrentGeneration: () => live, uploadFile: mocks.save }));
  mocks.permission.mockResolvedValue('once');
  mocks.read.mockResolvedValue({ bytes, headers: { 'content-type': 'application/pdf; charset=binary' } });
  mocks.save.mockResolvedValue('/test/.tmp/shelf/prefix-report');
  mocks.grant.mockReturnValue(false);
});

afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

async function caller(connection: Connection = local) {
  return { projectId: 'worker', agentTabId: 'worker-tab', isActive: () => live,
    downloadTarget: await bindDownloadTarget(connection, cwd) };
}

describe('browser download destination and authorization', () => {
  it('passes the normalized origin, scoped destination, and only original bytes to the trusted writer', async () => {
    const ctx = await caller();
    await expect(browserDownload({ url, path: '/elsewhere' }, ctx)).rejects.toThrow('accepts only a URL');
    const result = await browserDownload({ url }, ctx);
    expect(mocks.permission).toHaveBeenCalledWith({
      projectId: 'worker', origin: 'https://example.test', registrableDomain: 'example.test',
      method: 'GET', downloadDestination: `Local · ${cwd}`,
    }, 'worker-tab', expect.any(Function), expect.any(AbortSignal));
    expect(mocks.save.mock.contexts[0]).toBe(ctx.downloadTarget?.writer);
    expect(mocks.save).toHaveBeenCalledWith(cwd, 'report', bytes, expect.any(AbortSignal));
    expect(mocks.remember).not.toHaveBeenCalled();
    expect(result).toEqual({ path: '/test/.tmp/shelf/prefix-report', filename: 'report', size: 3, mimeType: 'application/pdf' });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('distinguishes origins, worker Projects and transport destinations in remembered permissions', async () => {
    const ssh = { type: 'ssh', host: 'first.example.test', user: 'test' } as const;
    connection = ssh;
    mocks.permission.mockResolvedValue('always');
    mocks.grant.mockReturnValueOnce(false).mockReturnValueOnce(true)
      .mockReturnValueOnce(false).mockReturnValueOnce(true)
      .mockReturnValueOnce(false).mockReturnValueOnce(true);
    const first = await caller(ssh);
    await browserDownload({ url }, first);
    await browserDownload({ url: 'https://another.example.test/report' }, first);
    connection = { ...ssh, host: 'second.example.test' };
    await browserDownload({ url }, { ...await caller(connection), projectId: 'different-worker' });
    const entries = mocks.remember.mock.calls;
    expect(entries.map(([project, grant]) => [project, grant.origin])).toEqual([
      ['worker', 'https://example.test'], ['worker', 'https://another.example.test'], ['different-worker', 'https://example.test'],
    ]);
    expect(entries[0][1].destinationKey).not.toBe(entries[2][1].destinationKey);
    expect(entries[0][1].destination).toContain('SSH test@first.example.test');
  });

  it.each(['deny', null])('does not request data when the prompt returns %s', async decision => {
    mocks.permission.mockResolvedValue(decision);
    await expect(browserDownload({ url }, await caller())).rejects.toThrow(/denied|expired/);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('rejects approval after the project target changes and stores no grant', async () => {
    let approve!: (decision: 'always') => void;
    mocks.permission.mockReturnValue(new Promise(resolve => { approve = resolve; }));
    const run = browserDownload({ url }, await caller());
    await vi.waitFor(() => expect(mocks.permission).toHaveBeenCalled());
    connection = { type: 'ssh', host: 'replacement.example.test' };
    approve('always');
    await expect(run).rejects.toThrow('destination changed');
    expect(mocks.remember).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('aborts a receiving download when the Agent channel closes', async () => {
    mocks.read.mockImplementation((_url, signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const run = browserDownload({ url }, await caller());
    await Promise.all([
      expect(run).rejects.toThrow('cancelled'),
      vi.waitFor(() => expect(mocks.read).toHaveBeenCalled()).then(() => { live = false; }),
    ]);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('blocks a revoked remembered grant before saving received bytes', async () => {
    mocks.grant.mockReturnValueOnce(true);
    await expect(browserDownload({ url }, await caller())).rejects.toThrow('permission was revoked');
    expect(mocks.permission).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('returns a bounded write error without connection details and never falls back', async () => {
    mocks.save.mockRejectedValue(new Error('private transport diagnostic'));
    await expect(browserDownload({ url }, await caller())).rejects.toThrow('Could not write browser download to the authorized destination');
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.cleanup).not.toHaveBeenCalled();
  });
});

describe('browser download filenames', () => {
  it.each([
    ['attachment; filename="../../a.bin"', '.._.._a.bin'],
    ['attachment; filename="plain"; filename*=UTF-8\'en\'%E6%B8%AC%E8%A9%A6.pdf', '測試.pdf'],
    ['attachment; filename="C:\\tmp\\bad:name?.pdf"', 'C__tmp_bad_name_.pdf'],
    ['attachment; filename=".."', 'file'],
    ['attachment; filename*=UTF-8\'\'%ZZ', 'report'],
  ])('sanitizes %s', (header, expected) => {
    expect(browserDownloadFilename(new URL(url), header)).toBe(expected);
  });
  it('bounds the encoded filename length and ignores query parameters', () => {
    const name = browserDownloadFilename(new URL(url), `attachment; filename="${'文'.repeat(500)}"`);
    expect(Buffer.byteLength(name)).toBe(198);
    expect(browserDownloadFilename(new URL('https://example.test/?private=sensitive'))).toBe('download');
  });
});
