import { SettingsNumberField } from './SettingsNumberField';
import type { AppSettings } from '@shared/types';

interface Props {
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
}

export function TerminalSettingsTab({ draft, updateDraft }: Props) {
  return (
    <>
      <SettingsNumberField field="fontSize" draft={draft} updateDraft={updateDraft} />

      <SettingsNumberField field="scrollback" draft={draft} updateDraft={updateDraft} />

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
      <div className="settings-hint settings-field-hint">Better emoji/CJK width, may cause display issues with some prompts</div>
    </>
  );
}
