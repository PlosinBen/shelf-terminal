import type { SSHTarget } from './types';

export function sshDestination({ host, user }: SSHTarget): string {
  return user ? `${user}@${host}` : host;
}

export function sshTargetLabel(target: SSHTarget): string {
  return sshDestination(target) + (target.port === undefined ? '' : `:${target.port}`);
}

export function sshTargetKey({ host, user, port, identityFile }: SSHTarget): string {
  return JSON.stringify([host, user, port, identityFile]);
}
