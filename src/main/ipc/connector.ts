import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import {
  createConnector,
  getAvailableTypes,
  invalidateConnectorRuntime,
  listDockerContainers,
  listWSLDistros,
} from '../connector';
import { removeHostKey } from '../ssh-control';
import { loadSSHServers, saveSSHServer } from '../ssh-server-store';
import { sshTargetOptions } from '../connector/ssh/options';
import { sshDestination } from '@shared/ssh-target';
import type { Connection, SSHTarget } from '@shared/types';

export function registerConnectorHandlers(): void {
  // ── Connector (unified) ──

  ipcMain.handle(IPC.CONNECTOR_LIST_DIR, (_event, payload: { connection: Connection; path: string }) => {
    const connector = createConnector(payload.connection);
    return connector.listDir(payload.path);
  });

  ipcMain.handle(IPC.CONNECTOR_HOME_PATH, (_event, connection: Connection) => {
    const connector = createConnector(connection);
    return connector.homePath();
  });

  ipcMain.handle(IPC.CONNECTOR_CHECK, (_event, connection: Connection) => {
    const connector = createConnector(connection);
    return connector.isConnected();
  });

  ipcMain.handle(IPC.CONNECTOR_ESTABLISH, async (_event, payload: { connection: Connection; password?: string }) => {
    const connector = createConnector(payload.connection);
    await connector.connect(payload.password);
    // A successful establish/re-establish is the explicit boundary for
    // ephemeral target facts. The external SSH master remains reusable, while
    // the next consumer receives a fresh runtime generation.
    invalidateConnectorRuntime(payload.connection);
    // Auto-save SSH server on successful connect
    if (payload.connection.type === 'ssh') {
      saveSSHServer({
        host: payload.connection.host,
        port: payload.connection.port,
        user: payload.connection.user,
        identityFile: payload.connection.identityFile,
      });
    }
  });

  ipcMain.handle(IPC.CONNECTOR_AVAILABLE_TYPES, () => {
    return getAvailableTypes();
  });

  // ── Connector — type-specific ──

  ipcMain.handle(IPC.SSH_REMOVE_HOST_KEY, (_event, target: SSHTarget) => {
    removeHostKey([...sshTargetOptions(target), '--', sshDestination(target)]);
  });

  ipcMain.handle(IPC.SSH_SERVERS, () => {
    return loadSSHServers();
  });

  ipcMain.handle(IPC.WSL_LIST_DISTROS, () => {
    return listWSLDistros();
  });

  ipcMain.handle(IPC.DOCKER_LIST_CONTAINERS, () => {
    return listDockerContainers();
  });
}
