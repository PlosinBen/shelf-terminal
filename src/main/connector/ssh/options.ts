import { getControlPath, getKnownHostsPath } from '../../ssh-control';
import type { SSHTarget } from '@shared/types';

export function sshTargetOptions(target: SSHTarget, fileTransfer = false): string[] {
  return [
    ...(target.port === undefined ? [] : [fileTransfer ? '-P' : '-p', String(target.port)]),
    ...(target.identityFile ? ['-i', target.identityFile, '-o', 'IdentitiesOnly=yes'] : []),
  ];
}

/** Shared by terminal, exec, file transfer and non-PTY processes. */
export function sshConnectionOptions(target: SSHTarget, multiplex: boolean, fileTransfer = false): string[] {
  return [
    ...(multiplex ? [
      '-o', 'ControlMaster=auto',
      '-o', `ControlPath=${getControlPath(target)}`,
      '-o', 'ControlPersist=600',
    ] : []),
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', `UserKnownHostsFile="${getKnownHostsPath()}"`,
    ...sshTargetOptions(target, fileTransfer),
  ];
}
