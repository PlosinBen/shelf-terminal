import type { AppSettings } from '@shared/types';

interface Props {
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
}

export function TerminalSettingsTab({ draft, updateDraft }: Props) {
  return (
    <>
      <div className="settings-group">
        <label className="settings-label" htmlFor="terminal-font-size">Font Size</label>
        <input
          id="terminal-font-size"
          className="settings-input"
          type="number"
          min={8}
          max={32}
          value={draft.fontSize}
          onChange={(e) => updateDraft({ fontSize: Number(e.target.value) })}
        />
      </div>

      <div className="settings-group">
        <label className="settings-label" htmlFor="scrollback-lines">Scrollback Lines</label>
        <input
          id="scrollback-lines"
          className="settings-input"
          type="number"
          min={100}
          max={100000}
          step={500}
          value={draft.scrollback}
          onChange={(e) => updateDraft({ scrollback: Number(e.target.value) })}
        />
      </div>

      <div className="settings-group">
        <label className="settings-label" htmlFor="unicode-11">Unicode 11</label>
        <label className="settings-checkbox">
          <input
            id="unicode-11"
            type="checkbox"
            checked={draft.unicode11 ?? false}
            onChange={(e) => updateDraft({ unicode11: e.target.checked })}
          />
          {' '}Enable
        </label>
      </div>
      <div className="settings-sub-hint">Better emoji/CJK width, may cause display issues with some prompts</div>
    </>
  );
}
