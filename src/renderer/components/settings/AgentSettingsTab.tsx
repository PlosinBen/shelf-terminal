import { SettingsNumberField } from './SettingsNumberField';
import React from 'react';
import type { AppSettings, AgentDisplayMode } from '@shared/types';
import { AGENT_DISPLAY_KEYS, DEFAULT_AGENT_DISPLAY } from '@shared/types';

interface Props {
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
}

export function AgentSettingsTab({ draft, updateDraft }: Props) {
  return (
    <>
      <div className="settings-section-title">Display</div>
      <SettingsNumberField field="commandPreviewLines" draft={draft} updateDraft={updateDraft} />
      <SettingsNumberField field="agentMessageGap" draft={draft} updateDraft={updateDraft} />
      <div className="settings-sub-hint">Space between messages, including nested messages. Enter a finite number of 0 or more.</div>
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
          {hint && <div className="settings-sub-hint">{hint}</div>}
        </React.Fragment>
      ))}

      <div className="settings-divider" />
      <div className="settings-section-title">History</div>
      <SettingsNumberField field="agentInMemoryMaxMessages" draft={draft} updateDraft={updateDraft} />
      <div className="settings-sub-hint">How many messages stay rendered. Higher values use more memory and slow input typing. Disk history is unbounded — older messages stay in IDB and (in future) can be loaded back on demand.</div>

      <SettingsNumberField field="agentHistorySaveThrottleMs" draft={draft} updateDraft={updateDraft} />
      <div className="settings-sub-hint">How often the in-memory state flushes to disk. Lower = less data loss on crash, higher = fewer IDB writes.</div>

      <div className="settings-divider" />
      <div className="settings-section-title">Idle Sessions</div>
      <SettingsNumberField field="agentIdleTeardownMinutes" draft={draft} updateDraft={updateDraft} />
      <div className="settings-sub-hint">Free memory by shutting down an agent tab's process after it sits idle this many minutes; the next message reconnects and resumes the same conversation (~2s). 0 = never (off). Applies to local/docker/wsl agents.</div>
    </>
  );
}
