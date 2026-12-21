import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { connectionScopeKey } from '@shared/process-memory';
import { normalizeProjectCwd } from '@shared/project-target';
import { sshTargetLabel } from '@shared/ssh-target';
import type { Connection } from '@shared/types';
import { isWorktreeUnavailable } from '@shared/worktree';
import type { AppToolContext } from './agent/app-tool';
import { createConnector } from './connector';
import type { ConnectorRuntime } from './connector/runtime';
import { maybeScheduleCleanup } from './file-transfer';
import { sanitizeFilename } from './connector/file-utils';
import { getProjectsRepository } from './projects/repository-provider';
import { parseHttpOrigin } from './web-session-helpers';
import { readBrowserDownload } from './web-session';
import { requestWebPermission } from './web-permission';
import { hasDownloadGrant, rememberDownloadGrant } from './web-download-grants';

export interface AgentDownloadTarget {
  cwd: string;
  runtime: ConnectorRuntime;
  writer: ConnectorRuntime;
  localIdentity?: string;
}

async function dockerContainerId(container: string): Promise<string> {
  const { stdout } = await promisify(execFile)('docker', ['inspect', '--type', 'container', '--format', '{{.Id}}', '--', container],
    { timeout: 5000 });
  const id = stdout.trim();
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Could not identify Docker destination');
  return id;
}

/** Capture the original runtime when the transport starts. Docker names can be reused. */
export async function bindDownloadTarget(connection: Connection, cwd: string): Promise<AgentDownloadTarget | undefined> {
  try {
    const runtime = createConnector(connection);
    if (connection.type === 'local') return { cwd, runtime, writer: runtime, localIdentity: localDirectoryIdentity(cwd) };
    if (connection.type !== 'docker') return { cwd, runtime, writer: runtime };
    const container = await dockerContainerId(connection.container);
    return { cwd, runtime, writer: createConnector({ type: 'docker', container }) };
  } catch {
    return undefined;
  }
}

function destinationLabel(connection: Connection): string {
  switch (connection.type) {
    case 'local': return 'Local';
    case 'ssh': return `SSH ${sshTargetLabel(connection)}`;
    case 'docker': return `Docker ${connection.container}`;
    case 'wsl': return `WSL ${connection.distro}`;
  }
}

function decodeFilename(value: string): string {
  try { return decodeURIComponent(value); } catch { return ''; }
}

export function browserDownloadFilename(url: URL, disposition = ''): string {
  const extended = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;\s]+)/i.exec(disposition);
  const simple = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/i.exec(disposition);
  const proposed = (extended && decodeFilename(extended[1]))
    || (simple && (simple[1]?.replace(/\\(["\\])/g, '$1') ?? simple[2]))
    || decodeFilename(url.pathname.split('/').pop() ?? '') || 'download';
  const filename = sanitizeFilename(proposed.trim().replace(/[<>:"|?*\p{Cc}\p{Cf}]/gu, '_')).replace(/[ .]+$/, '');
  let bounded = '';
  for (const character of filename) {
    if (Buffer.byteLength(bounded + character) > 200) break;
    bounded += character;
  }
  return bounded || 'download';
}

function localDirectoryIdentity(cwd: string): string {
  const canonical = fs.realpathSync(cwd);
  const stat = fs.statSync(canonical, { bigint: true });
  if (!stat.isDirectory()) throw new Error('Browser download requires a project directory');
  return JSON.stringify([canonical, stat.dev.toString(), stat.ino.toString()]);
}

export async function browserDownload(args: Record<string, unknown>, ctx: AppToolContext) {
  if (Object.keys(args).some(key => key !== 'url')) throw new Error('Browser download accepts only a URL');
  const raw = typeof args.url === 'string' ? args.url : '';
  const origin = parseHttpOrigin(raw);
  if (!origin) throw new Error('Browser download requires an absolute HTTP(S) URL');
  const url = new URL(raw);
  if (url.username || url.password) throw new Error('Browser download URL must not contain credentials');
  url.hash = '';

  const { projectId, downloadTarget: target, isActive } = ctx;
  if (!projectId || !target || !isActive?.()) throw new Error('Browser download requires an active Agent project');
  const cwd = normalizeProjectCwd(target.cwd);
  const connection = target.runtime.config;
  const controller = new AbortController();
  const changed = new Error('Browser download cancelled or destination changed');
  const { localIdentity } = target;
  const active = () => {
    try {
      const project = getProjectsRepository().get(projectId);
      return !controller.signal.aborted && isActive() && !!project && !isWorktreeUnavailable(project)
        && normalizeProjectCwd(project.cwd) === cwd
        && connectionScopeKey(project.connection) === connectionScopeKey(connection)
        && target.runtime.isCurrentGeneration() && target.writer.isCurrentGeneration()
        && (localIdentity === undefined || localIdentity === localDirectoryIdentity(cwd));
    } catch {
      return false;
    }
  };
  const check = () => {
    if (!active()) throw controller.signal.reason ?? changed;
  };
  const checkDocker = async () => {
    if (connection.type !== 'docker') return;
    const pinned = target.writer.config;
    const current = await dockerContainerId(connection.container).catch(() => null);
    if (pinned.type !== 'docker' || current !== pinned.container) throw changed;
  };
  check();
  const label = destinationLabel(connection);
  const destination = `${label} · ${cwd}`;
  const destinationKey = JSON.stringify([connectionScopeKey(target.writer.config), cwd, localIdentity]);
  const grant = { origin: origin.origin, destinationKey, destination };
  const watch = setInterval(() => { if (!active()) controller.abort(changed); }, 100);
  watch.unref();
  try {
    await checkDocker();
    check();
    const remembered = hasDownloadGrant(projectId, grant.origin, grant.destinationKey);
    const decision = remembered ? 'always' : await requestWebPermission({
      projectId, origin: grant.origin, registrableDomain: origin.registrableDomain,
      method: 'GET', downloadDestination: destination,
    }, ctx.agentTabId, active, controller.signal);
    check();
    if (decision === 'deny') throw new Error('Browser download permission denied');
    if (decision === null) throw new Error('Browser download permission cancelled or expired');

    const timeout = setTimeout(() => controller.abort(new Error('Browser download timed out')), 120_000);
    timeout.unref();
    try {
      await checkDocker();
      check();
      if (decision === 'always' && !remembered) rememberDownloadGrant(projectId, grant);
      const { bytes, headers } = await readBrowserDownload(url, controller.signal);
      await checkDocker();
      check();
      if (decision === 'always' && !hasDownloadGrant(projectId, grant.origin, grant.destinationKey)) {
        throw new Error('Browser download permission was revoked');
      }
      const filename = browserDownloadFilename(url, headers['content-disposition']);
      const mime = headers['content-type']?.split(';')[0]?.trim().toLowerCase();
      const mimeType = mime && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime) ? mime : 'application/octet-stream';
      let savedPath: string;
      try {
        savedPath = await target.writer.uploadFile(cwd, filename, bytes, controller.signal);
      } catch {
        check();
        throw new Error('Could not write browser download to the authorized destination');
      }
      check();
      maybeScheduleCleanup(projectId, target.writer.config, cwd);
      return { path: savedPath, filename, size: bytes.length, mimeType };
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    clearInterval(watch);
  }
}
