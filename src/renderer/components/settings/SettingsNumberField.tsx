import type { AppSettings } from '@shared/types';
import { NUMBER_FIELDS, settingsNumberValue, useSettingsFieldErrors, type NumberFieldKey } from './validation';

export function SettingsNumberField({ field, draft, updateDraft }: {
  field: NumberFieldKey;
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
}) {
  const { id, label, min } = NUMBER_FIELDS[field];
  const rules = NUMBER_FIELDS[field];
  const fieldError = useSettingsFieldErrors();
  return (
    <div className="settings-group">
      <label className="settings-label" htmlFor={id}>{label}</label>
      <input id={id} className="settings-input" type="number" min={min}
        max={'max' in rules ? rules.max : undefined}
        step={'fractional' in rules ? 'any' : 1}
        value={settingsNumberValue(field, draft)}
        onChange={event => updateDraft({ [field]: event.currentTarget.valueAsNumber })}
        {...fieldError(id)}
      />
    </div>
  );
}
