import { CODEX_PROVIDER, visibleAgentProviderEntries } from '@shared/agent-providers';
import { CODEX_WORKER_PERMISSION, codexWorkerPermission } from '@shared/codex-worker-permission';
import { WORKTREE_PREF_KEYS } from '@shared/worktree-agent-prefs';
import { SettingsNumberField } from './SettingsNumberField';
import React from 'react';
import type { AppSettings, AgentDisplayMode, AgentPrefs } from '@shared/types';
import { AGENT_DISPLAY_KEYS, DEFAULT_AGENT_DISPLAY } from '@shared/types';
import { CONSULTATION_DEFAULT_KEYS } from '@shared/settings-draft';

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

      <div className="settings-divider" />
      <div className="settings-section-title">History</div>
      <SettingsNumberField field="agentInMemoryMaxMessages" draft={draft} updateDraft={updateDraft} />
      <div className="settings-hint settings-field-hint">How many messages stay rendered. Higher values use more memory and slow input typing. Disk history is unbounded — older messages stay in IDB and (in future) can be loaded back on demand.</div>

      <SettingsNumberField field="agentHistorySaveThrottleMs" draft={draft} updateDraft={updateDraft} />
      <div className="settings-hint settings-field-hint">How often the in-memory state flushes to disk. Lower = less data loss on crash, higher = fewer IDB writes.</div>

      <div className="settings-divider" />
      <div className="settings-section-title">Idle Sessions</div>
      <SettingsNumberField field="agentIdleTeardownMinutes" draft={draft} updateDraft={updateDraft} />
      <div className="settings-hint settings-field-hint">Free memory by shutting down an agent tab's process after it sits idle this many minutes; the next message reconnects and resumes the same conversation (~2s). 0 = never (off). Applies to local/docker/wsl agents.</div>

      <div className="settings-divider" />
      <section className="settings-provider-section">
        <h3 className="settings-section-title" id="worker-defaults-title">Autopilot Worker Defaults</h3>
        <table className="settings-worker-defaults" aria-labelledby="worker-defaults-title">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col">Model ID</th>
              <th scope="col">Effort</th>
              <th scope="col">Permission</th>
            </tr>
          </thead>
          <tbody>
            {visibleAgentProviderEntries(import.meta.env.DEV).map(([id, meta]) => (
              <tr key={id}>
                <th scope="row" aria-label={meta.label}>
                  {meta.label}
                </th>
                {WORKTREE_PREF_KEYS.map(key => (
                  <td key={key}>
                    <input className="settings-input settings-input-wide" aria-label={meta.label + ' worker ' + key}
                      placeholder="Provider default" value={draft.workerDefaults?.[id]?.[key] ?? ''} maxLength={512}
                      onChange={e => {
                        const prefs: Pick<AgentPrefs, 'model' | 'effort'> = { ...draft.workerDefaults?.[id] };
                        const value = e.target.value.trim();
                        if (value) prefs[key] = value;
                        else delete prefs[key];
                        updateDraft({ workerDefaults: { ...draft.workerDefaults, [id]: prefs } });
                      }} />
                  </td>
                ))}
                <td>{id === CODEX_PROVIDER ? (
                  <select className="settings-select settings-input-wide" aria-label="Codex worker permission"
                    aria-describedby={draft.workerDefaults?.codex?.nativePermission === CODEX_WORKER_PERMISSION.FULL_ACCESS ? 'codex-worker-permission-help' : undefined}
                    value={codexWorkerPermission(draft.workerDefaults?.codex?.nativePermission)}
                    onChange={e => updateDraft({ workerDefaults: {
                      ...draft.workerDefaults,
                      codex: { ...draft.workerDefaults?.codex, nativePermission: codexWorkerPermission(e.target.value) },
                    } })}>
                    <option value={CODEX_WORKER_PERMISSION.WORKSPACE}>Workspace</option>
                    <option value={CODEX_WORKER_PERMISSION.FULL_ACCESS}>Full Access</option>
                  </select>
                ) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {draft.workerDefaults?.codex?.nativePermission === CODEX_WORKER_PERMISSION.FULL_ACCESS && (
          <p id="codex-worker-permission-help" className="settings-hint">
            Full Access applies to newly created Codex workers across this Shelf app and allows access outside the workspace and to local services.
          </p>
        )}
      </section>
      <div className="settings-divider" />
      <section className="settings-provider-section">
        <h3 className="settings-section-title" id="consultation-defaults-title">Read-only Consultation Defaults</h3>
        <table className="settings-worker-defaults" aria-labelledby="consultation-defaults-title">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col">Model ID</th>
              <th scope="col">Effort</th>
            </tr>
          </thead>
          <tbody>
            {visibleAgentProviderEntries(import.meta.env.DEV).map(([provider, { label }]) => (
              <tr key={provider}>
                <th scope="row">{label}</th>
                {CONSULTATION_DEFAULT_KEYS.map(key => (
                  <td key={key}>
                    <input className="settings-input settings-input-wide" aria-label={`${label} consultation ${key}`}
                      placeholder="Provider default" maxLength={512}
                      value={draft.consultationDefaults?.[provider]?.[key] ?? ''}
                      onChange={e => updateDraft({
                        consultationDefaults: {
                          ...draft.consultationDefaults,
                          [provider]: { ...draft.consultationDefaults?.[provider], [key]: e.target.value },
                        },
                      })} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
