import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nativeImage, protocol, session, type Session, type WebContents } from 'electron';
import { Marked } from 'marked';
import { LOCAL_DOCUMENT_SCHEME as scheme, type LocalDocumentTab } from '@shared/link-open-intent';
import { log } from '@shared/logger';
import { readLocalBytes } from './link-file-preview';
import { installMarkdownReadingWidth, markdownReadingStyle } from './markdown-reading-width';

const origin = `${scheme}://preview`;
const documents = new Map<string, string>();
const activeSessions = new Map<Session, { attach(): void; release(): void }>();
const markdown = new Marked({ renderer: { html: () => '' } });
const htmlTypes = new Set(['.html', '.htm']);
const markdownTypes = new Set(['.md', '.markdown']);
const rasterTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
]);
const rasterSignatures = {
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: Buffer.from([0xff, 0xd8, 0xff]),
};
const maxImageBytes = 16 * 1024 * 1024;
const assets = new Map([
  ['.css', 'text/css'], ['.js', 'text/javascript'], ['.mjs', 'text/javascript'],
  ...rasterTypes,
  ['.gif', 'image/gif'], ['.svg', 'image/svg+xml'], ['.webp', 'image/webp'],
  ['.avif', 'image/avif'], ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
]);

export function registerLocalDocumentScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true } }]);
}

export function isLocalDocument(pathname: string): boolean {
  const ext = path.extname(pathname).toLowerCase();
  return htmlTypes.has(ext) || markdownTypes.has(ext);
}

function isDocumentUrl(url: string): boolean {
  return url.startsWith(`${origin}/`);
}

function resourcePath(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}

export function canAttachLocalDocument(partition: string, url: string): boolean {
  return !!url && documents.get(partition) === url;
}

export function bindLocalDocumentGuest(contents: WebContents): boolean {
  const document = activeSessions.get(contents.session);
  if (!document) return false;
  document.attach();
  contents.once('destroyed', document.release);
  contents.on('will-frame-navigate', event => {
    if (!event.isMainFrame || !isDocumentUrl(event.url)) event.preventDefault();
  });
  contents.on('will-redirect', event => {
    if (!isDocumentUrl(event.url)) event.preventDefault();
  });
  contents.on('dom-ready', () => {
    const url = contents.getURL();
    if (!isDocumentUrl(url)) return;
    let relativePath: string;
    try {
      relativePath = resourcePath(url);
    } catch {
      return; // The protocol handler already rejected the malformed path.
    }
    if (!markdownTypes.has(path.extname(relativePath).toLowerCase())) return;
    void installMarkdownReadingWidth(contents, url).catch(error => {
      if (!contents.isDestroyed()) log.warn('local-document', 'Could not initialize Markdown resize controls', error);
    });
  });
  return true;
}

export async function createLocalDocumentTab(projectId: string, filename: string): Promise<LocalDocumentTab> {
  if (!isLocalDocument(filename)) throw new Error('Only HTML and Markdown can open in a Web tab');
  const root = await fs.realpath(path.dirname(filename));
  const name = path.basename(filename);
  await resolveResource(root, name);
  return createDocumentGuest(projectId, name, request => serveResource(root, request));
}

export async function tryCreateLocalImageTab(projectId: string, filename: string): Promise<LocalDocumentTab | undefined> {
  const type = rasterTypes.get(path.extname(filename).toLowerCase());
  if (!type) return;
  const name = path.basename(filename);
  const root = await fs.realpath(path.dirname(filename));
  const target = await resolveResource(root, name);
  const bytes = await readLocalBytes(target, true, maxImageBytes);
  const signature = type === 'image/png' ? rasterSignatures.png : rasterSignatures.jpeg;
  if (!bytes.subarray(0, signature.length).equals(signature) || nativeImage.createFromBuffer(bytes).isEmpty()) return;

  const url = documentUrl(name);
  const image = Uint8Array.from(bytes);
  return createDocumentGuest(projectId, name, request => {
    if (request.method !== 'GET') return new Response(null, { status: 403 });
    if (request.url === `${url}?image`) {
      return new Response(image, { headers: {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
      } });
    }
    if (request.url !== url) return new Response(null, { status: 404 });
    return new Response(imageViewer, { headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'",
    } });
  });
}

const imageViewer = `<!doctype html><html lang="en"><meta charset="utf-8">
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; }
  main { display: grid; min-height: 100vh; align-items: safe center; justify-items: safe center; }
  input { position: absolute; width: 1px; height: 1px; opacity: 0; }
  label { display: block; cursor: zoom-in; }
  input:focus-visible + label { outline: 2px solid Highlight; outline-offset: -2px; }
  img { display: block; max-width: 100vw; max-height: 100vh; }
  input:checked + label { cursor: zoom-out; }
  input:checked + label img { max-width: none; max-height: none; }
</style>
<main><input type="checkbox" id="original-size" aria-label="Show image at original size">
<label for="original-size"><img src="?image" alt="Local image" draggable="false"></label></main>`;

function documentUrl(name: string): string {
  return `${origin}/${encodeURIComponent(name)}`;
}

function createDocumentGuest(projectId: string, name: string, serve: (request: Request) => Response | Promise<Response>): LocalDocumentTab {
  const url = documentUrl(name);
  const partition = `${scheme}-${randomUUID()}`;
  const isolated = session.fromPartition(partition, { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((request, callback) => callback({ cancel: !isDocumentUrl(request.url) }));
  isolated.protocol.handle(scheme, serve);

  // Expire unused grants when the renderer cannot create a tab or goes away.
  const timeout = setTimeout(release, 30_000);
  timeout.unref();
  function release() {
    clearTimeout(timeout);
    documents.delete(partition);
    activeSessions.delete(isolated);
    if (isolated.protocol.isProtocolHandled(scheme)) isolated.protocol.unhandle(scheme);
    void isolated.clearStorageData().catch(() => {});
  }
  documents.set(partition, url);
  activeSessions.set(isolated, {
    attach() {
      clearTimeout(timeout);
      documents.delete(partition);
    },
    release,
  });
  return { projectId, url, partition, name };
}

async function resolveResource(root: string, relativePath: string): Promise<string> {
  const segments = relativePath.split('/');
  if (segments.some(segment => !segment || segment.startsWith('.') || /[\\:\0]/.test(segment))) {
    throw new Error('Invalid document resource path');
  }
  const target = path.join(root, ...segments);
  // The root is canonical. Any change during realpath indicates an alias,
  // including directory symlinks. Never follow one out of the document tree.
  if (await fs.realpath(target) !== target) throw new Error('Document resource aliases are unsupported');
  return target;
}

async function serveResource(root: string, request: Request): Promise<Response> {
  if (!isDocumentUrl(request.url) || request.method !== 'GET') return new Response(null, { status: 403 });
  try {
    const relativePath = resourcePath(request.url);
    const ext = path.extname(relativePath).toLowerCase();
    const isHtml = htmlTypes.has(ext);
    const isMarkdown = markdownTypes.has(ext);
    const type = isHtml || isMarkdown ? 'text/html; charset=utf-8' : assets.get(ext);
    if (!type) throw new Error('Unsupported document resource type');
    const target = await resolveResource(root, relativePath);
    const bytes = await readLocalBytes(target, true);
    let body: BodyInit = Uint8Array.from(bytes);
    if (isHtml || isMarkdown) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (text.includes('\0')) throw new Error('Invalid document text');
      body = isHtml ? text : `<!doctype html><meta charset="utf-8"><title>Markdown preview</title>
        <style>${markdownReadingStyle}</style>
        <main>${markdown.parse(text, { async: false })}</main>`;
    }
    return new Response(body, { headers: {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; script-src ${isHtml ? "'self' 'unsafe-inline'" : "'none'"}`,
    } });
  } catch {
    return new Response('Could not load local document resource.', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
