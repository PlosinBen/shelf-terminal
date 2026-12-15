import { isMac } from '../hooks/useKeybindings';
import { setSearchEverywhereVisible } from '../store-ui';
import { tooltipWithShortcut } from '../utils/format-keybinding';
import { workspaceControl } from '../utils/workspace-controls';
import { SearchIcon } from './icons';

export function SearchEverywhereButton({ shortcut }: { shortcut: string | undefined }) {
  const label = 'Search Everywhere';
  return (
    <button
      type="button"
      className="right-tab-btn"
      {...workspaceControl}
      tabIndex={-1}
      aria-label={label}
      title={tooltipWithShortcut(label, shortcut, isMac)}
      onClick={() => setSearchEverywhereVisible(true)}
    >
      <SearchIcon />
    </button>
  );
}
