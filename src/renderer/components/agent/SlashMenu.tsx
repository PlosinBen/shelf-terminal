import { isSlashCommandEnabled, slashCommandKey, type SlashCommand } from './slash-commands';
import { useCompletionMenuScroll } from './use-completion-menu-scroll';

interface Props {
  commands: SlashCommand[];
  selection: number;
  onSelect: (cmd: SlashCommand) => void;
  onHover: (cmd: SlashCommand) => void;
}

/** Slash-command autocomplete dropdown. Rendered only when open + non-empty;
 *  the parent owns open/selection state and the actual dispatch. The container
 *  scrolls (CSS max-height + overflow-y); render ALL matches and keep the
 *  keyboard-selected row scrolled into view (long lists — e.g. ACP's 32
 *  commands — overflow the fold). */
export function SlashMenu({ commands, selection, onSelect, onHover }: Props) {
  const menu = useCompletionMenuScroll(selection, commands);
  return (
    <div ref={menu} className="agent-slash-menu">
      {commands.map((cmd, i) => (
        <div
          key={slashCommandKey(cmd)}
          className={`agent-slash-item${i === selection ? ' agent-slash-item-selected' : ''}`}
          aria-disabled={cmd.shelf ? !isSlashCommandEnabled(cmd) : undefined}
          title={cmd.shelf?.reason ?? cmd.description}
          onMouseDown={(e) => { e.preventDefault(); onSelect(cmd); }}
          onMouseEnter={() => onHover(cmd)}
        >
          <span className="agent-slash-name">/{cmd.name}</span>
          <span className="agent-slash-desc">{cmd.description}{cmd.shelf?.reason ? ` — ${cmd.shelf.reason}` : ''}</span>
        </div>
      ))}
    </div>
  );
}
