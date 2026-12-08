import { CODEX_PROVIDER, visibleAgentProviderEntries } from '@shared/agent-providers';
import { CODEX_WORKER_PERMISSION, codexWorkerPermission } from '@shared/codex-worker-permission';
import { WORKTREE_PREF_KEYS } from '@shared/worktree-agent-prefs';
import { WORKTREE_STARTUP_MESSAGE } from '@shared/autopilot';
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useStore, getUiSliceSnapshot, saveSettingsDraft, toggleSettings } from '../store';
import { recordCombo } from '../hooks/useKeybindings';
import type { AgentPrefs, AppSettings, KeybindingAction, ProviderModel } from '@shared/types';
import { PM_PROVIDERS } from '@shared/types';
import { type ListStatus, type ListError } from './settings/helpers';
import { GeneralSettingsTab } from './settings/GeneralSettingsTab';
import { TerminalSettingsTab } from './settings/TerminalSettingsTab';
import { AgentSettingsTab } from './settings/AgentSettingsTab';
import { ModelsSettingsTab } from './settings/ModelsSettingsTab';
import { PmAgentSettingsTab } from './settings/PmAgentSettingsTab';
import { ShortcutsSettingsTab } from './settings/ShortcutsSettingsTab';
import { WebSettingsTab } from './settings/WebSettingsTab';
import { useDialogFocus } from '../utils/renderer-overlay';
import { tabFieldScope } from '../utils/workspace-tab';
import { ShelfModalSurface } from './ShelfModalSurface';

import {
  firstSettingsIssue, SETTINGS_FIELD_ERROR_ID, SETTINGS_TABS, SettingsIssueContext,
  validPmBaseURL, WORKTREE_MESSAGE_ID, type SettingsTab,
} from './settings/validation';

export function SettingsPanel() {
  const { settingsVisible } = useStore();
  return settingsVisible ? <SettingsSession close={toggleSettings} /> : null;
}

function isSettingsCloseKey(event: KeyboardEvent): boolean {
  return !event.isComposing && (event.key === 'Escape'
    || recordCombo(event) === getUiSliceSnapshot().settings.keybindings.openSettings);
}

export function SettingsSession({ close, ready }: { close: () => void; ready?: () => void }) {
  const [baseline, setBaseline] = useState<AppSettings | 'error' | null>(null);
  const dialog = useDialogFocus('.settings-close');
  useEffect(() => {
    let open = true;
    window.shelfApi.settings.load().then(settings => {
      if (open) setBaseline(settings);
    }).catch(() => {
      if (open) setBaseline('error');
    });
    return () => { open = false; };
  }, []);
  useEffect(() => {
    if (baseline && baseline !== 'error') return;
    const onKey = (e: KeyboardEvent) => {
      if (!isSettingsCloseKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [baseline, close]);

  return (
    <ShelfModalSurface label="Settings" initialFocus=".settings-close" dismiss={() => {}} ready={ready}>
    <div className="settings-overlay">
      <div className="settings-panel" ref={dialog} tabIndex={-1} {...tabFieldScope}>
        {baseline && baseline !== 'error' ? <SettingsEditor baseline={baseline} close={close} /> : <>
        <div className="settings-header">
          <span>Settings</span>
          <button className="settings-close" aria-label="Close settings" title="Close settings" onClick={close}>×</button>
        </div>
        <div className="settings-body" role={baseline === 'error' ? 'alert' : 'status'}>
          {baseline === 'error' ? 'Could not load settings. Reopen Settings to retry.' : 'Loading settings…'}
        </div>
        </>}
      </div>
    </div>
    </ShelfModalSurface>
  );
}

function SettingsEditor({ baseline, close }: { baseline: AppSettings; close: () => void }) {
  const [draft, setDraft] = useState(baseline);
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement === document.body) closeRef.current?.focus();
  }, []);
  const [savePhase, setSavePhase] = useState<'validating' | 'saving' | null>(null);
  const [showFieldIssue, setShowFieldIssue] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const open = useRef(true);
  useLayoutEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  const [recordingAction, setRecordingAction] = useState<KeybindingAction | null>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const [logsPath, setLogsPath] = useState<string>('');
  const [logsSize, setLogsSize] = useState<{ totalBytes: number; fileCount: number } | null>(null);

  // Dynamic model discovery for providers with `dynamicModelList` (e.g. ollama).
  // Hits GET <baseURL>/models via main-process `pm.listModels` IPC; result is
  // merged with user-defined custom entries from `providerModels`. See
  // pm-agent#10.
  const [detectedModels, setDetectedModels] = useState<ProviderModel[]>([]);
  const [listStatus, setListStatus] = useState<ListStatus>('idle');
  const [listError, setListError] = useState<ListError>(null);

  const refreshLogsSize = useCallback(() => {
    setLogsSize(null);
    window.shelfApi.logs.size().then(setLogsSize).catch(() => setLogsSize({ totalBytes: 0, fileCount: 0 }));
  }, []);

  useEffect(() => {
    window.shelfApi.app.logsPath().then(setLogsPath);
    refreshLogsSize();
  }, [refreshLogsSize]);

  const updateDraft = (partial: Partial<AppSettings>) => {
    setDraft((d) => ({ ...d, ...partial }));
  };

  const handleRecord = useCallback((e: KeyboardEvent) => {
    if (!recordingAction) return;
    e.preventDefault();
    e.stopPropagation();

    if (e.key === 'Escape') {
      setRecordingAction(null);
      return;
    }
    const clear = (e.key === 'Backspace' || e.key === 'Delete')
      && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const combo = clear ? '' : recordCombo(e);
    if (combo === null) return;

    setDraft((d) => ({
      ...d,
      keybindings: { ...d.keybindings, [recordingAction]: combo },
    }));
    setRecordingAction(null);
  }, [recordingAction]);

  useEffect(() => {
    if (!recordingAction) return;
    window.addEventListener('keydown', handleRecord, true);
    return () => window.removeEventListener('keydown', handleRecord, true);
  }, [recordingAction, handleRecord]);

  // Effective baseURL for current draft (user override > provider default).
  const pmProvider = draft.pmProvider?.provider;
  const pmMeta = pmProvider ? PM_PROVIDERS.find((p) => p.id === pmProvider) : undefined;
  const pmBaseURL = draft.pmProvider?.baseURL || pmMeta?.baseURL || '';
  const pmDynamic = !!pmMeta?.dynamicModelList;

  const refreshModelList = useCallback(async (baseURL: string) => {
    setListStatus('loading');
    setListError(null);
    const res = await window.shelfApi.pm.listModels(baseURL);
    if (res.ok) {
      setDetectedModels(res.models);
      setListStatus(res.models.length === 0 ? 'empty' : 'success');
    } else {
      setDetectedModels([]);
      setListStatus('error');
      setListError(res.error);
    }
  }, []);

  // Debounced auto-fetch on provider/baseURL change.
  useEffect(() => {
    if (!pmDynamic || !validPmBaseURL(pmBaseURL)) {
      setDetectedModels([]);
      setListStatus('idle');
      setListError(null);
      return;
    }
    const handle = setTimeout(() => {
      refreshModelList(pmBaseURL);
    }, 500);
    return () => clearTimeout(handle);
  }, [pmDynamic, pmBaseURL, refreshModelList]);

  const fieldIssue = showFieldIssue ? firstSettingsIssue(draft, baseline) : undefined;

  const handleSave = async () => {
    if (savePhase) return;
    setSaveError(null);
    setRecordingAction(null);
    const issue = firstSettingsIssue(draft, baseline);
    if (issue) {
      flushSync(() => {
        setShowFieldIssue(true);
        setActiveTab(issue.tab);
      });
      document.getElementById(issue.id)?.focus();
      return;
    }
    try {
      if (draft.defaultLocalPath) {
        setSavePhase('validating');
        const result = await window.shelfApi.connector.listDir({ type: 'local' }, draft.defaultLocalPath);
        if (!open.current) return;
        if (result.error) {
          flushSync(() => {
            setSavePhase(null);
            setPathError(`Path does not exist: ${draft.defaultLocalPath}`);
            setActiveTab('general');
          });
          pathInputRef.current?.focus();
          return;
        }
      }
      setSavePhase('saving');
      await saveSettingsDraft(baseline, draft);
      if (open.current) close();
    } catch {
      if (!open.current) return;
      setSavePhase(null);
      setSaveError('Could not save settings. Try again.');
    }
  };

  const handleCancel = useCallback(() => {
    if (savePhase === 'saving') return;
    open.current = false;
    close();
  }, [savePhase, close]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!recordingAction && isSettingsCloseKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recordingAction, handleCancel]);

  return (
    <>
        <div className="settings-header">
          <span>Settings</span>
          <button ref={closeRef} className="settings-close" aria-label="Close settings" title="Close settings" onKeyDown={event => {
            if (event.key === 'ArrowDown' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.closest('.settings-panel')?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
            }
          }} onClick={handleCancel} disabled={savePhase === 'saving'}>×</button>
        </div>
        <div className="settings-layout" inert={savePhase !== null}>
          <div className="settings-tabs" role="tablist" aria-label="Settings sections" aria-orientation="vertical"
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
              const tabs = Object.keys(SETTINGS_TABS) as SettingsTab[];
              const index = tabs.indexOf(activeTab);
              if (event.key === 'Enter' && activeTab === 'shortcuts') {
                event.preventDefault();
                event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.keybinding-btn')?.focus();
                return;
              }
              let next: number;
              switch (event.key) {
                case 'ArrowLeft':
                case 'ArrowUp': next = (index + tabs.length - 1) % tabs.length; break;
                case 'ArrowRight':
                case 'ArrowDown': next = (index + 1) % tabs.length; break;
                case 'Home': next = 0; break;
                case 'End': next = tabs.length - 1; break;
                default: return;
              }
              event.preventDefault();
              setActiveTab(tabs[next]);
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
            }}>
            {(Object.keys(SETTINGS_TABS) as SettingsTab[]).map(tab => (
              <button key={tab} type="button" role="tab" id={`settings-tab-${tab}`}
                aria-selected={activeTab === tab} aria-controls="settings-tabpanel" tabIndex={activeTab === tab ? 0 : -1}
                className={`settings-tab ${activeTab === tab ? 'active' : ''}`}
                onClick={() => setActiveTab(tab)}>{SETTINGS_TABS[tab]}</button>
            ))}
          </div>
          <SettingsIssueContext.Provider value={fieldIssue}>
            <div className="settings-body" role="tabpanel" id="settings-tabpanel" aria-labelledby={`settings-tab-${activeTab}`}>
              {activeTab === 'general' && (
                <GeneralSettingsTab
                  draft={draft}
                  updateDraft={updateDraft}
                  pathInputRef={pathInputRef}
                  pathError={pathError}
                  setPathError={setPathError}
                  logsPath={logsPath}
                  logsSize={logsSize}
                  refreshLogsSize={refreshLogsSize}
                />
              )}

              {activeTab === 'worktree' && <>
                <section className="settings-worktree-section">
                  <h3 className="settings-section-title" id="worker-defaults-title">New Autopilot worker defaults</h3>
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
                <section className="settings-worktree-section">
                  <h3 className="settings-section-title">Agent startup message</h3>
                  <label className="settings-checkbox">
                    <input type="checkbox" checked={draft.worktreeStartupEnabled ?? true}
                      onChange={e => updateDraft({ worktreeStartupEnabled: e.target.checked })} />
                    Send automatically when the Agent is ready
                  </label>
                  <label className="settings-worktree-message">
                    <span className="settings-label">Default message</span>
                    <textarea id={WORKTREE_MESSAGE_ID} className="settings-input settings-input-wide" rows={5}
                      aria-invalid={fieldIssue?.id === WORKTREE_MESSAGE_ID || undefined}
                      aria-describedby={fieldIssue?.id === WORKTREE_MESSAGE_ID ? SETTINGS_FIELD_ERROR_ID : undefined}
                      value={draft.worktreeStartupText ?? WORKTREE_STARTUP_MESSAGE}
                      onChange={e => updateDraft({ worktreeStartupText: e.target.value })} />
                  </label>
                  <button className="conn-btn conn-btn-cancel" onClick={() => updateDraft({ worktreeStartupText: undefined })}>
                    Reset to built-in
                  </button>
                </section>
              </>}

              {activeTab === 'terminal' && <TerminalSettingsTab draft={draft} updateDraft={updateDraft} />}

              {activeTab === 'agent' && (
                <AgentSettingsTab draft={draft} updateDraft={updateDraft} />
              )}

              {activeTab === 'models' && (
                <ModelsSettingsTab draft={draft} updateDraft={updateDraft} />
              )}

              {activeTab === 'pm' && (
                <PmAgentSettingsTab
                  draft={draft}
                  updateDraft={updateDraft}
                  detectedModels={detectedModels}
                  listStatus={listStatus}
                  listError={listError}
                  refreshModelList={refreshModelList}
                />
              )}

              {activeTab === 'web' && <WebSettingsTab />}

              {activeTab === 'shortcuts' && (
                <ShortcutsSettingsTab
                  draft={draft}
                  recordingAction={recordingAction}
                  setRecordingAction={setRecordingAction}
                  onSave={() => { if (savePhase === null) void handleSave(); }}
                  onExit={() => document.getElementById('settings-tab-shortcuts')?.focus()}
                />
              )}
            </div>
          </SettingsIssueContext.Provider>
        </div>
        <div className="project-edit-footer">
          {fieldIssue && (
            <div id={SETTINGS_FIELD_ERROR_ID} className="settings-path-error" role="alert">
              {SETTINGS_TABS[fieldIssue.tab]} · {fieldIssue.label}. {fieldIssue.message}
            </div>
          )}
          {saveError && <div className="settings-path-error" role="alert">{saveError}</div>}
          <button className="conn-btn conn-btn-cancel" onClick={handleCancel} disabled={savePhase === 'saving'}>Cancel</button>
          <button className="conn-btn conn-btn-next" onClick={handleSave} disabled={savePhase !== null}>Save</button>
        </div>
    </>
  );
}
