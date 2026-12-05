import { IPC } from '@shared/ipc-channels';
import { SSH_CONNECT_FAILURE, SSH_HOST_KEY_CHANGED } from '@shared/ssh-connect-failure';
import { sshTargetLabel } from '@shared/ssh-target';
import type { SSHConnection } from '@shared/types';

function establishErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return '';
  // Electron wraps errors from invoke handlers with the channel and error type.
  return error.message.replace(`Error invoking remote method '${IPC.CONNECTOR_ESTABLISH}': Error: `, '');
}

function connectionFailure(message: string): string {
  if (message.startsWith(SSH_HOST_KEY_CHANGED)) return SSH_CONNECT_FAILURE.HOST_KEY;
  return message || SSH_CONNECT_FAILURE.UNKNOWN;
}

export async function establishProjectSsh(
  connection: SSHConnection,
  password?: string,
  isCurrent = () => true,
): Promise<{ status: 'connected' | 'cancelled' } | { status: 'failed'; message: string }> {
  const connect = () => window.shelfApi.connector.connect(connection, password);
  try {
    await connect();
  } catch (error) {
    if (!isCurrent()) return { status: 'cancelled' };
    const message = establishErrorMessage(error);
    if (!message.startsWith(SSH_HOST_KEY_CHANGED)) {
      return { status: 'failed', message: connectionFailure(message) };
    }

    const fingerprint = message.match(/fingerprint:((?:SHA256|MD5):[a-z0-9+/=:]+)$/i)?.[1] ?? 'unknown';
    const confirmed = window.confirm(
      `Host key for ${sshTargetLabel(connection)} has changed.\n\n` +
      `New fingerprint: ${fingerprint}\n\n` +
      'This could indicate a server reinstall or a man-in-the-middle attack.\n' +
      'Trust the new key and reconnect?'
    );
    if (!confirmed) return { status: 'cancelled' };

    try {
      await window.shelfApi.ssh.removeHostKey(connection);
    } catch {
      return { status: 'failed', message: 'Could not remove the previous SSH host key' };
    }
    try {
      await connect();
    } catch (retryError) {
      return { status: 'failed', message: connectionFailure(establishErrorMessage(retryError)) };
    }
  }
  return { status: 'connected' };
}
