import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import { log } from '@shared/logger';

import type { SSHTarget } from '@shared/types';
import { sshTargetKey, sshTargetLabel } from '@shared/ssh-target';

function getFilePath(): string {
  return path.join(app.getPath('userData'), 'ssh-servers.json');
}

export function loadSSHServers(): SSHTarget[] {
  try {
    const raw = fs.readFileSync(getFilePath(), 'utf-8');
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) return [];
    const servers: SSHTarget[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || typeof entry.host !== 'string' || !entry.host) continue;
      const { host, port, user, identityFile } = entry;
      if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) continue;
      if (user !== undefined && typeof user !== 'string') continue;
      if (identityFile !== undefined && typeof identityFile !== 'string') continue;
      servers.push({ host, port, user, identityFile });
    }
    return servers;
  } catch {
    return [];
  }
}

export function saveSSHServer(server: SSHTarget): void {
  const servers = loadSSHServers();
  const exists = servers.some(
    (s) => sshTargetKey(s) === sshTargetKey(server),
  );
  if (exists) return;

  servers.push(server);
  try {
    fs.writeFileSync(getFilePath(), JSON.stringify(servers, null, 2), 'utf-8');
    log.info('ssh-servers', `saved server: ${sshTargetLabel(server)}`);
  } catch (err: any) {
    log.error('ssh-servers', `failed to save: ${err?.message ?? err}`);
  }
}
