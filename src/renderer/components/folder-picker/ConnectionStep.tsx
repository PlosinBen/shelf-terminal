import React, { useState, useEffect } from 'react';
import { IPC } from '@shared/ipc-channels';
import type { Connection } from '@shared/types';
import { ConnectionTypeButtons, type ConnType } from './ConnectionTypeButtons';
import { SshConnectionForm } from './SshConnectionForm';
import { WslConnectionForm, type WslDiscovery } from './WslConnectionForm';
import { DockerConnectionForm } from './DockerConnectionForm';

export interface ConnectionStepProps {
  initialConnectionType: ConnType;
  sshHost: string;
  sshPort: string;
  sshUser: string;
  sshPassword: string;
  sshError: string | null;
  wslDistro: string;
  dockerContainer: string;
  onSshHostChange: (v: string) => void;
  onSshPortChange: (v: string) => void;
  onSshUserChange: (v: string) => void;
  onSshPasswordChange: (v: string) => void;
  onWslDistroChange: (v: string) => void;
  onDockerContainerChange: (v: string) => void;
  onSelect: (conn: Connection) => void;
  onCancel: () => void;
}

export function ConnectionStep({
  initialConnectionType,
  sshHost, sshPort, sshUser, sshPassword, sshError, wslDistro, dockerContainer,
  onSshHostChange, onSshPortChange, onSshUserChange, onSshPasswordChange, onWslDistroChange, onDockerContainerChange,
  onSelect, onCancel,
}: ConnectionStepProps) {
  const [connType, setConnType] = useState<ConnType>(initialConnectionType);
  const [availableTypes, setAvailableTypes] = useState<string[]>(['local', 'ssh', 'docker']);
  const [wslDiscovery, setWslDiscovery] = useState<WslDiscovery>({ status: 'loading' });
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [dockerContainers, setDockerContainers] = useState<string[]>([]);
  const [sshConnected, setSshConnected] = useState(false);
  const [sshServers, setSshServers] = useState<Array<{ host: string; port: number; user: string }>>([]);
  const host = sshHost.trim();
  const user = sshUser.trim();

  // Fetch available connection types from main process
  useEffect(() => {
    window.shelfApi.connector.availableTypes().then(setAvailableTypes);
  }, []);

  // Fetch SSH server history when SSH tab is selected
  useEffect(() => {
    if (connType === 'ssh') {
      window.shelfApi.ssh.servers().then(setSshServers);
    }
  }, [connType]);

  useEffect(() => {
    if (connType !== 'wsl') return;
    let active = true;
    window.shelfApi.wsl.listDistros().then(
      (distros) => {
        if (active) setWslDiscovery({ status: 'ready', distros });
      },
      (error: unknown) => {
        if (!active) return;
        const message = error instanceof Error ? error.message : String(error);
        setWslDiscovery({
          status: 'error',
          message: message.replace(`Error invoking remote method '${IPC.WSL_LIST_DISTROS}': Error: `, ''),
        });
      },
    );
    return () => { active = false; };
  }, [connType]);

  useEffect(() => {
    if (connType === 'docker') {
      refreshDockerContainers();
    }
  }, [connType]);

  const refreshDockerContainers = () => {
    window.shelfApi.docker.listContainers().then((list) => {
      setDockerContainers(list);
      if (list.length > 0 && !dockerContainer) onDockerContainerChange(list[0]);
    });
  };

  // Check if SSH connection already exists
  useEffect(() => {
    if (connType !== 'ssh' || !host || !user) {
      setSshConnected(false);
      return;
    }
    const port = Number(sshPort) || 22;
    const conn = { type: 'ssh' as const, host, port, user };
    window.shelfApi.connector.isConnected(conn).then(setSshConnected);
  }, [connType, host, sshPort, user]);

  const handleSelectServer = (server: { host: string; port: number; user: string }) => {
    onSshHostChange(server.host);
    onSshPortChange(String(server.port));
    onSshUserChange(server.user);
  };

  const handleTypeChange = (type: ConnType) => {
    if (type === connType) return;
    setSubmitAttempted(false);
    if (type === 'wsl') setWslDiscovery({ status: 'loading' });
    setConnType(type);
  };

  const distros = wslDiscovery.status === 'ready' ? wslDiscovery.distros : [];
  const selectedDistro = wslDistro || distros[0] || '';
  const validDistro = distros.includes(selectedDistro);
  let validationError = '';
  if (connType === 'ssh') {
    const missingFields = [];
    if (!host) missingFields.push('Host');
    if (!user) missingFields.push('User');
    if (missingFields.length) validationError = `Enter ${missingFields.join(' and ')}.`;
  } else if (connType === 'wsl' && !validDistro) {
    validationError = 'Select a Distro.';
  } else if (connType === 'docker' && !dockerContainer) {
    validationError = 'Select a Container.';
  }

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (validationError) {
      setSubmitAttempted(true);
      if (connType === 'ssh') {
        const field = e.currentTarget.elements.namedItem(host ? 'user' : 'host');
        if (field instanceof HTMLInputElement) field.focus();
      }
      return;
    }
    if (connType === 'local') {
      onSelect({ type: 'local' });
    } else if (connType === 'ssh') {
      onSelect({ type: 'ssh', host, port: Number(sshPort) || 22, user, password: sshConnected ? undefined : sshPassword || undefined });
    } else if (connType === 'wsl') {
      onWslDistroChange(selectedDistro);
      onSelect({ type: 'wsl', distro: selectedDistro });
    } else if (connType === 'docker') {
      onSelect({ type: 'docker', container: dockerContainer });
    }
  };

  return (
    <form className="conn-step" onSubmit={handleSubmit}>
      <ConnectionTypeButtons connType={connType} availableTypes={availableTypes} onTypeChange={handleTypeChange} />

      <div className="conn-form-body">
        {connType === 'ssh' && (
          <SshConnectionForm
            host={sshHost}
            port={sshPort}
            user={sshUser}
            password={sshPassword}
            connected={sshConnected}
            servers={sshServers}
            onHostChange={onSshHostChange}
            onPortChange={onSshPortChange}
            onUserChange={onSshUserChange}
            onPasswordChange={onSshPasswordChange}
            onSelectServer={handleSelectServer}
          />
        )}

        {connType === 'ssh' && sshError && !(submitAttempted && validationError) && (
          <div className="conn-form-error" role="alert">{sshError}</div>
        )}

        {connType === 'wsl' && (
          <WslConnectionForm
            distro={validDistro ? selectedDistro : ''}
            discovery={wslDiscovery}
            onDistroChange={onWslDistroChange}
          />
        )}

        {connType === 'docker' && (
          <DockerConnectionForm
            container={dockerContainer}
            containers={dockerContainers}
            onContainerChange={onDockerContainerChange}
            onRefresh={refreshDockerContainers}
          />
        )}

        {connType === 'local' && (
          <div className="conn-local-hint">
            Browse local filesystem to select a project folder.
          </div>
        )}

        {submitAttempted && validationError && (
          <div className="conn-form-error" role="alert">{validationError}</div>
        )}
      </div>

      <div className="conn-actions">
        <button type="button" className="conn-btn conn-btn-cancel" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="conn-btn conn-btn-next">
          Next
        </button>
      </div>
    </form>
  );
}
