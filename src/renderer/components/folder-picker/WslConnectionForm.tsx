export type WslDiscovery =
  | { status: 'loading' }
  | { status: 'ready'; distros: string[] }
  | { status: 'error'; message: string };

interface Props {
  distro: string;
  discovery: WslDiscovery;
  onDistroChange: (v: string) => void;
}

export function WslConnectionForm({ distro, discovery, onDistroChange }: Props) {
  const distros = discovery.status === 'ready' ? discovery.distros : [];
  return (
    <div className="conn-field">
      <label className="conn-label" htmlFor="folder-picker-wsl-distro">Distro</label>
      {distros.length > 0 ? (
        <select
          id="folder-picker-wsl-distro"
          className="settings-select"
          value={distro}
          onChange={(e) => onDistroChange(e.target.value)}
          autoFocus
        >
          {!distro && <option value="" disabled>Select a distro</option>}
          {distros.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
      ) : discovery.status === 'error' ? (
        <span className="conn-form-error" role="alert">Failed to list WSL distros. {discovery.message}</span>
      ) : (
        <span className="conn-local-hint" role="status">
          {discovery.status === 'loading' ? 'Loading distros...' : 'No WSL distros found.'}
        </span>
      )}
    </div>
  );
}
