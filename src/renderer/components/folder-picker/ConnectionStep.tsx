import { useEffect, useState } from 'react';
import { tabFieldScope } from '../../utils/workspace-tab';
import { IPC } from '@shared/ipc-channels';
import type { Connection } from '@shared/types';
import { SshConnectionForm } from './SshConnectionForm';
import { WslConnectionForm, type WslDiscovery } from './WslConnectionForm';
import { DockerConnectionForm } from './DockerConnectionForm';

interface Props {
  type: Connection['type'];
  previous?: Connection;
  onBrowse: (connection: Connection) => void;
  onDraftChange: (connection: Connection) => void;
  onCancel: () => void;
}

export function ConnectionStep({ type, previous, onBrowse, onDraftChange, onCancel }: Props) {
  if (type === 'ssh') {
    return <SshConnectionForm previous={previous?.type === 'ssh' ? previous : undefined}
      onBrowse={onBrowse} onDraftChange={onDraftChange} onCancel={onCancel} />;
  }
  return <EnvironmentForm type={type} previous={previous} onBrowse={onBrowse} onDraftChange={onDraftChange} onCancel={onCancel} />;
}

function EnvironmentForm({ type, previous, onBrowse, onDraftChange, onCancel }: Props) {
  const [discovery, setDiscovery] = useState<WslDiscovery>({ status: 'loading' });
  const [selected, setSelected] = useState(previous?.type === 'wsl' ? previous.distro
    : previous?.type === 'docker' ? previous.container : '');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    const list = type === 'wsl' ? window.shelfApi.wsl.listDistros() : window.shelfApi.docker.listContainers();
    void list.then(distros => {
      if (active) setDiscovery({ status: 'ready', distros });
    }, (error: unknown) => {
      if (!active) return;
      const message = error instanceof Error ? error.message : String(error);
      const channel = type === 'wsl' ? IPC.WSL_LIST_DISTROS : IPC.DOCKER_LIST_CONTAINERS;
      setDiscovery({ status: 'error', message: message.replace(`Error invoking remote method '${channel}': Error: `, '') });
    });
    return () => { active = false; };
  }, [type, refresh]);

  const options = discovery.status === 'ready' ? discovery.distros : [];
  const target = options.includes(selected) ? selected : options[0] ?? '';
  const select = (value: string) => {
    setSelected(value);
    if (type === 'wsl') onDraftChange({ type, distro: value });
    if (type === 'docker') onDraftChange({ type, container: value });
  };

  return (
    <form className="conn-step" {...tabFieldScope} onSubmit={event => {
      event.preventDefault();
      if (!target) return;
      select(target);
      if (type === 'wsl') onBrowse({ type: 'wsl', distro: target });
      if (type === 'docker') onBrowse({ type: 'docker', container: target });
    }}>
      <div className="conn-form-body">
        {type === 'wsl' ? <WslConnectionForm distro={target} discovery={discovery} onDistroChange={select} />
          : <>
            <DockerConnectionForm container={target} containers={options} onContainerChange={select}
              loading={discovery.status === 'loading'}
              onRefresh={() => {
                setDiscovery({ status: 'loading' });
                setRefresh(value => value + 1);
              }} />
            {discovery.status === 'error' && <div className="conn-form-error" role="alert">{discovery.message}</div>}
          </>}
      </div>
      <div className="conn-actions">
        <button type="button" className="conn-btn conn-btn-cancel" onClick={onCancel}>Cancel</button>
        <button type="submit" className="conn-btn conn-btn-next" disabled={!target}>Browse Folders →</button>
      </div>
    </form>
  );
}
