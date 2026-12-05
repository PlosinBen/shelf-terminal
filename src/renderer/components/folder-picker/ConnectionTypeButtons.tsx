import { moveMenuFocus } from '../../utils/renderer-overlay';

export type ConnType = 'local' | 'ssh' | 'wsl' | 'docker';

interface Props {
  connType: ConnType;
  availableTypes: string[];
  onTypeChange: (type: ConnType) => void;
}

export function ConnectionTypeButtons({ connType, availableTypes, onTypeChange }: Props) {
  return (
    <div className="conn-type-buttons" id="folder-picker-types" role="group" aria-label="Connection type" onKeyDown={moveMenuFocus}>
      {availableTypes.includes('local') && (
        <button
          type="button"
          className={`conn-type-btn ${connType === 'local' ? 'active' : ''}`}
          aria-pressed={connType === 'local'}
          onClick={() => onTypeChange('local')}
        >
          Local
        </button>
      )}
      {availableTypes.includes('ssh') && (
        <button
          type="button"
          className={`conn-type-btn ${connType === 'ssh' ? 'active' : ''}`}
          aria-pressed={connType === 'ssh'}
          onClick={() => onTypeChange('ssh')}
        >
          SSH
        </button>
      )}
      {availableTypes.includes('docker') && (
        <button
          type="button"
          className={`conn-type-btn ${connType === 'docker' ? 'active' : ''}`}
          aria-pressed={connType === 'docker'}
          onClick={() => onTypeChange('docker')}
        >
          Docker
        </button>
      )}
      {availableTypes.includes('wsl') && (
        <button
          type="button"
          className={`conn-type-btn ${connType === 'wsl' ? 'active' : ''}`}
          aria-pressed={connType === 'wsl'}
          onClick={() => onTypeChange('wsl')}
        >
          WSL
        </button>
      )}
    </div>
  );
}
