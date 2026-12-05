import { SSH_CONNECT_FAILURE, SSH_HOST_KEY_CHANGED } from '@shared/ssh-connect-failure';

export function sshConnectExitError(output: string, includeDiagnostic = false): Error {
  if (/HOST IDENTIFICATION HAS CHANGED|host key.*has changed/i.test(output)) {
    const fingerprint = output.match(/(?:key sent by the remote host is|key fingerprint is)\s+((?:SHA256|MD5):[a-z0-9+/=:]+)\.?(?=\s|$)/i)?.[1]
      ?? 'unknown';
    return new Error(`${SSH_HOST_KEY_CHANGED} fingerprint:${fingerprint}`);
  }
  if (/Host key verification failed/i.test(output)) return new Error(SSH_CONNECT_FAILURE.HOST_KEY);
  if (/Connection refused/i.test(output)) return new Error(SSH_CONNECT_FAILURE.REFUSED);
  if (/No route to host|Network is unreachable/i.test(output)) return new Error(SSH_CONNECT_FAILURE.UNREACHABLE);
  if (/Could not resolve hostname/i.test(output)) return new Error(SSH_CONNECT_FAILURE.HOSTNAME);
  if (/Connection timed out|Operation timed out|ETIMEDOUT/i.test(output)) return new Error(SSH_CONNECT_FAILURE.TIMEOUT);
  if (/Permission denied/i.test(output)) return new Error(SSH_CONNECT_FAILURE.AUTHENTICATION);
  return new Error(includeDiagnostic && output.trim() ? output.trim().slice(0, 1500) : SSH_CONNECT_FAILURE.UNKNOWN);
}
