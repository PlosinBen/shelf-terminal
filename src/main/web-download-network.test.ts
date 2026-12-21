import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';
import { WEB_DOWNLOAD } from '@shared/web-session';

const { makeRequest } = vi.hoisted(() => ({ makeRequest: vi.fn() }));
vi.mock('electron', () => ({ net: { request: makeRequest }, session: { fromPartition: () => ({}) } }));
import { readBrowserDownload } from './web-session';

const url = new URL('https://example.test/report?private=query');
let response: EventEmitter;
let request: EventEmitter & { abort: () => void; end: () => void };

beforeEach(() => {
  request = Object.assign(new EventEmitter(), { abort: vi.fn(), end: vi.fn() });
  response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
  makeRequest.mockReturnValue(request);
});

it('accepts the exact byte limit independently of Content-Length', async () => {
  const controller = new AbortController();
  const download = readBrowserDownload(url, controller.signal);
  request.emit('response', response);
  response.emit('data', Buffer.alloc(WEB_DOWNLOAD.maxBytes - 1));
  response.emit('data', Buffer.from([255]));
  response.emit('end');
  const { bytes } = await download;
  expect(bytes.byteLength).toBe(WEB_DOWNLOAD.maxBytes);
  expect(bytes.at(-1)).toBe(255);
  expect(makeRequest).toHaveBeenCalledWith(expect.objectContaining({ redirect: 'manual', useSessionCookies: true, method: 'GET' }));
});

it('aborts immediately after a received chunk crosses the cap', async () => {
  const download = readBrowserDownload(url, new AbortController().signal);
  request.emit('response', response);
  response.emit('data', Buffer.alloc(WEB_DOWNLOAD.maxBytes + 1));
  await expect(download).rejects.toThrow('25 MiB');
  expect(request.abort).toHaveBeenCalledTimes(1);
});

it('fails an incomplete response without exposing the URL or transport error', async () => {
  const download = readBrowserDownload(url, new AbortController().signal);
  request.emit('response', response);
  response.emit('data', Buffer.from([0]));
  response.emit('error', new Error('private=query'));
  await expect(download).rejects.toThrow(/^Browser download was interrupted$/);
});

it('fails a pending request on cancellation', async () => {
  const controller = new AbortController();
  const download = readBrowserDownload(url, controller.signal);
  controller.abort(new Error('cancelled'));
  await expect(download).rejects.toThrow('cancelled');
  expect(request.abort).toHaveBeenCalledTimes(1);
});
