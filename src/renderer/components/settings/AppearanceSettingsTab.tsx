import { SettingsNumberField } from './SettingsNumberField';
import React from 'react';
import { AGENT_DISPLAY_KEYS, DEFAULT_AGENT_DISPLAY } from '@shared/types';
import type { AgentDisplayMode, AppSettings } from '@shared/types';
import { themes, type ShelfTheme } from '../../themes';
import { FontSettings } from './FontSettings';

interface Props {
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
}

function themeSwatch({ ui }: ShelfTheme): React.CSSProperties {
  return {
    '--theme-swatch-bg': ui.bg,
    '--theme-swatch-accent': ui.accent,
  } as React.CSSProperties;
}

export function AppearanceSettingsTab({ draft, updateDraft }: Props) {
  const selectedTheme = themes.find(theme => theme.name === draft.themeName) ?? themes[0];
  return (
    <>
      <div className="settings-section-title">Theme &amp; Fonts</div>
      <div className="settings-group">
        <label className="settings-label" htmlFor="settings-theme">Theme</label>
        <select
          id="settings-theme"
          className="settings-select settings-theme-select"
          style={themeSwatch(selectedTheme)}
          value={draft.themeName}
          onChange={(e) => updateDraft({ themeName: e.target.value })}
        >
          {themes.map((t) => (
            <option key={t.name} value={t.name} style={themeSwatch(t)}>{t.label}</option>
          ))}
        </select>
      </div>

      <FontSettings draft={draft} updateDraft={updateDraft} />
      <div className="settings-divider settings-appearance-divider" />
      <div className="settings-section-title">Terminal</div>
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
      <div className="settings-divider settings-appearance-divider" />
      <div className="settings-section-title">Agent Chat</div>
      <SettingsNumberField field="commandPreviewLines" draft={draft} updateDraft={updateDraft} />
      <SettingsNumberField field="agentMessageGap" draft={draft} updateDraft={updateDraft} />
      <div className="settings-hint settings-field-hint">Space between messages, including nested messages. Enter a finite number of 0 or more.</div>
      {AGENT_DISPLAY_KEYS.map(({ key, label, hint }) => (
        <React.Fragment key={key}>
          <div className="settings-group">
            <label className="settings-label" htmlFor={`agent-display-${key}`}>{label}</label>
            <select
              id={`agent-display-${key}`}
              className="settings-select"
              value={draft.agentDisplay?.[key] ?? DEFAULT_AGENT_DISPLAY[key]}
              onChange={(e) => updateDraft({
                agentDisplay: { ...draft.agentDisplay, [key]: e.target.value as AgentDisplayMode },
              })}
            >
              <option value="collapsed">Collapsed</option>
              <option value="expanded">Expanded</option>
            </select>
          </div>
          {hint && <div className="settings-hint settings-field-hint">{hint}</div>}
        </React.Fragment>
      ))}
    </>
  );
}
