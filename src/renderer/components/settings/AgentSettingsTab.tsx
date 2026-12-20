import { CODEX_PROVIDER, visibleAgentProviderEntries } from '@shared/agent-providers';
import { CODEX_WORKER_PERMISSION, codexWorkerPermission } from '@shared/codex-worker-permission';
import { useState } from 'react';
import { profileNameKey } from '@shared/agent-profiles';
import { AgentProviderIcon } from '../AgentProviderIcon';
import { SettingsNumberField } from './SettingsNumberField';
import type { AppSettings, AgentProfile } from '@shared/types';

interface Props {
  draft: AppSettings;
  updateDraft: (partial: Partial<AppSettings>) => void;
}

export function AgentSettingsTab({ draft, updateDraft }: Props) {
  const [expandedId, setExpandedId] = useState<string>();
  const profiles = draft.agentProfiles ?? [];
  const providers = visibleAgentProviderEntries(import.meta.env.DEV);
  const updateProfile = (id: string, patch: Partial<AgentProfile>) => {
    updateDraft({ agentProfiles: profiles.map(profile => profile.id === id ? { ...profile, ...patch } : profile) });
  };
  const addProfile = () => {
    const id = crypto.randomUUID();
    const names = new Set(profiles.map(profile => profileNameKey(profile.name)));
    let name = 'new-profile';
    for (let suffix = 2; names.has(name); suffix++) name = `new-profile-${suffix}`;
    updateDraft({ agentProfiles: [...profiles, { id, name, provider: CODEX_PROVIDER, worker: true, consultant: false }] });
    setExpandedId(id);
  };
  const permission = codexWorkerPermission(draft.codexWorkerPermission);
  return (
    <>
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
      <h3 className="settings-section-title">Agent Profiles</h3>
      <p className="settings-hint">Shared model profiles for Autopilot workers and read-only consultations. Each project controls which providers are allowed.</p>
      <div className="agent-profile-list">
        {profiles.map(profile => {
          const expanded = profile.id === expandedId;
          const invalidName = !profile.name.trim() || profiles.some(other =>
            other.id !== profile.id && profileNameKey(other.name) === profileNameKey(profile.name));
          const errorId = `profile-name-error-${profile.id}`;
          return <div className="agent-profile-row" key={profile.id}>
            <button type="button" className="agent-profile-summary" aria-expanded={expanded}
              onClick={() => setExpandedId(expanded ? undefined : profile.id)}>
              <span className="agent-profile-summary-line">
                <AgentProviderIcon provider={profile.provider} />
                <span className="agent-profile-name">{profile.name || '(unnamed)'}</span>
                <span className="agent-profile-meta">
                  {profile.model ? <code>{profile.model}</code> : 'Provider default'}
                  {profile.effort && ` · ${profile.effort}`}
                </span>
                <span className="agent-profile-roles">
                  {profile.worker && <span className="agent-profile-chip worker">Worker</span>}
                  {profile.consultant && <span className="agent-profile-chip consultant">Consultant</span>}
                  {!profile.worker && !profile.consultant && <span className="agent-profile-chip">Disabled</span>}
                  <span className="agent-profile-chevron" aria-hidden="true" />
                </span>
              </span>
              {!expanded && profile.description && <span className="agent-profile-description">{profile.description}</span>}
            </button>
            {expanded && <div className="agent-profile-form">
              <div className="agent-profile-fields">
                <label>Profile name
                  <input className="settings-input" value={profile.name} aria-invalid={invalidName || undefined}
                    aria-describedby={invalidName ? errorId : undefined}
                    onChange={event => updateProfile(profile.id, { name: event.target.value })} />
                  {invalidName && <span id={errorId} className="field-error" role="alert">Enter a unique profile name.</span>}
                </label>
                <label>Provider
                  <select className="settings-select" value={profile.provider}
                    onChange={event => {
                      const provider = providers.find(([id]) => id === event.target.value)?.[0];
                      if (provider) updateProfile(profile.id, { provider });
                    }}>
                    {!providers.some(([id]) => id === profile.provider) && <option value={profile.provider} disabled>{profile.provider} (unavailable)</option>}
                    {providers.map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                <label>Model ID
                  <input className="settings-input" placeholder="Provider default" maxLength={512} value={profile.model ?? ''}
                    onChange={event => updateProfile(profile.id, { model: event.target.value })} />
                </label>
                <label>Effort
                  <input className="settings-input" placeholder="Provider default" maxLength={512} value={profile.effort ?? ''}
                    onChange={event => updateProfile(profile.id, { effort: event.target.value })} />
                </label>
              </div>
              <div role="group" aria-label="Available for">
                <div>Available for</div>
                <div className="agent-profile-role-options">
                  <label className="settings-checkbox">
                    <input type="checkbox" checked={profile.worker} onChange={event => updateProfile(profile.id, { worker: event.target.checked })} />
                    Autopilot Worker
                  </label>
                  <label className="settings-checkbox">
                    <input type="checkbox" checked={profile.consultant} onChange={event => updateProfile(profile.id, { consultant: event.target.checked })} />
                    Read-only Consultant
                  </label>
                </div>
              </div>
              <label>When to use (shown to parent agent)
                <input className="settings-input" placeholder="Short routing hint for the parent agent" value={profile.description ?? ''}
                  onChange={event => updateProfile(profile.id, { description: event.target.value })} />
              </label>
              <div className="agent-profile-actions">
                <button type="button" className="agent-profile-remove" onClick={() => {
                  updateDraft({ agentProfiles: profiles.filter(item => item.id !== profile.id) });
                  setExpandedId(undefined);
                }}>Remove</button>
                <button type="button" className="conn-btn conn-btn-next" disabled={invalidName} onClick={() => setExpandedId(undefined)}>Done</button>
              </div>
            </div>}
          </div>;
        })}
      </div>
      <button type="button" className="agent-profile-add" onClick={addProfile}>+ Add Agent Profile</button>
      <div className="settings-divider" />
      <h3 className="settings-section-title">Worker Permissions</h3>
      <div className="settings-group">
        <label className="settings-label" htmlFor="codex-worker-permission">Codex sandbox</label>
        <select id="codex-worker-permission" className="settings-select" aria-describedby="codex-worker-permission-help" value={permission}
          onChange={event => updateDraft({ codexWorkerPermission: codexWorkerPermission(event.target.value) })}>
          <option value={CODEX_WORKER_PERMISSION.WORKSPACE}>Workspace</option>
          <option value={CODEX_WORKER_PERMISSION.FULL_ACCESS}>Full Access</option>
        </select>
      </div>
      <p id="codex-worker-permission-help" className="settings-hint settings-field-hint">
        {permission === CODEX_WORKER_PERMISSION.FULL_ACCESS
          ? 'New Codex Autopilot workers can access files outside the workspace and connect to local services.'
          : 'Sandbox level for newly created Codex Autopilot workers.'} Consultations remain read-only.
      </p>
    </>
  );
}
