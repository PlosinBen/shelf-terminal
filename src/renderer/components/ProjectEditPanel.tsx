import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useStore, setEditingProjectById } from '../store';
import { emitUpdateProject, type UpdateProjectResult } from '../events';
import type { TabTemplate, QuickCommand } from '@shared/types';
import { projectAgentProviderEntries, visibleAgentProviderEntries, type AgentProvider } from '@shared/agent-providers';
import { TAB_COLORS } from './TabBar';
import { formatBytes } from '../utils/format-bytes';
import { validateEnvKey } from '@shared/project-env';
import { featureNoteDirForProjectSave } from '../feature-note-config-edit';
import { debugLog } from '../debugLog';
import type { Project } from '@shared/projects';
import { normalizeProjectTerminalShell } from '@shared/terminal-shell';
import { PROJECT_MUTATION, projectEditValues, projectFieldEdits, type ProjectFieldEdit } from '@shared/project-mutations';
import { dismissOnEscape } from '../utils/renderer-overlay';
import { tabFieldScope } from '../utils/workspace-tab';
import { ShelfModalSurface } from './ShelfModalSurface';

interface EnvRow { key: string; value: string; }

export function ProjectEditPanel() {
  const { editingProjectId, projects } = useStore();
  const project = editingProjectId ? projects.find((p) => p.id === editingProjectId) ?? null : null;
  if (!project) return null;
  return <ProjectEditor key={project.id} project={project} close={() => setEditingProjectById(null)}
    save={edits => new Promise(resolve => emitUpdateProject(project.id, { kind: PROJECT_MUTATION.EDIT, edits }, resolve))} />;
}

function ProjectEditor({ project, close, save }: {
  project: Project;
  close: () => void;
  save: (edits: readonly ProjectFieldEdit[]) => Promise<UpdateProjectResult>;
}) {
  const editingProjectId = project.id;
  const isWorktreeChild = !!project.parentProjectId;
  const title = isWorktreeChild ? 'Edit Worktree' : 'Edit Project';
  const [name, setName] = useState('');
  const [initScript, setInitScript] = useState('');
  const [terminalShell, setTerminalShell] = useState('');
  const [defaultTabs, setDefaultTabs] = useState<TabTemplate[]>([]);
  const [quickCommands, setQuickCommands] = useState<QuickCommand[]>([]);
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const dragFromHandle = useRef(false);
  const [colorPickerIndex, setColorPickerIndex] = useState<number | null>(null);
  const [clearing, setClearing] = useState(false);
  const [remoteConnected, setRemoteConnected] = useState(true);
  const [uploadsSize, setUploadsSize] = useState<{ totalBytes: number; fileCount: number } | null>(null);
  const [tabError, setTabError] = useState<string | null>(null);
  const [featureNoteDir, setFeatureNoteDir] = useState('');
  const [longTermWorktree, setLongTermWorktree] = useState(false);
  const [autopilotCreateWorktrees, setAutopilotCreateWorktrees] = useState(false);
  const [allowedAgentProviders, setAllowedAgentProviders] = useState<readonly AgentProvider[]>();
  const [allowConsultation, setAllowConsultation] = useState(false);
  const [featureNoteDirError, setFeatureNoteDirError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [canReset, setCanReset] = useState(false);
  const baseline = useRef<Project | null>(null);
  const editorGeneration = useRef(0);
  const fields = useRef<HTMLFieldSetElement>(null);

  const resetDraft = (source: Project) => {
    baseline.current = source;
    setSaving(false);
    setSaveError(null);
    setCanReset(false);
    setColorPickerIndex(null);
    setName(source.name);
    setInitScript(source.initScript || '');
    setTerminalShell(source.terminalShell ?? '');
    setDefaultTabs(source.defaultTabs.length > 0
      ? source.defaultTabs.map((tab) => ({ ...tab }))
      : [{ name: 'Terminal' }]);
    setQuickCommands(source.quickCommands.map((cmd) => ({ ...cmd })));
    setEnvRows(Object.entries(source.envPlain).map(([key, value]) => ({ key, value })));
    setTabError(null);
    setFeatureNoteDir(source.featureNoteDir ?? '');
    setLongTermWorktree(source.longTermWorktree === true);
    setAutopilotCreateWorktrees(source.autopilotCreateWorktrees === true);
    setAllowedAgentProviders(source.allowedAgentProviders);
    setAllowConsultation(source.allowConsultation === true);
    setFeatureNoteDirError(null);
  };

  useEffect(() => {
    ++editorGeneration.current;
    if (project) resetDraft(project);
    else baseline.current = null;
    return () => { ++editorGeneration.current; };
    // A ProjectView identity change is not a request to discard this edit session (projects#13).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingProjectId]);

  // Probe whether the remote is currently reachable so we can enable/disable
  // the Clear button. Local connections are always considered reachable.
  useEffect(() => {
    if (!project) return;
    const conn = project.connection;
    if (conn.type === 'local') {
      setRemoteConnected(true);
      return;
    }
    let cancelled = false;
    window.shelfApi.connector.isConnected(conn).then((ok) => {
      if (!cancelled) setRemoteConnected(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [editingProjectId, project]);

  // Reset cached size whenever the editing target changes so we don't flash
  // the previous project's value before the next fetch lands.
  useEffect(() => {
    setUploadsSize(null);
  }, [editingProjectId]);

  const refreshUploadsSize = useCallback(() => {
    if (!project) return;
    const conn = project.connection;
    const isRemote = conn.type !== 'local';
    // Skip remote dirs when not connected — the IPC would just round-trip
    // back zeros after a failed SSH/Docker/WSL command. Display stays at
    // `null` ("…") which the JSX renders as "—" for the disabled state.
    if (isRemote && !remoteConnected) {
      setUploadsSize(null);
      return;
    }
    setUploadsSize(null);
    window.shelfApi.connector
      .getUploadsSize(conn, project.cwd)
      .then(setUploadsSize)
      .catch(() => setUploadsSize({ totalBytes: 0, fileCount: 0 }));
  }, [project, remoteConnected]);

  // Fetch on open + whenever remote connectivity transitions to true.
  useEffect(() => {
    refreshUploadsSize();
  }, [refreshUploadsSize]);

  const envKeys = envRows.map((row) => row.key.trim());
  const envErrors = envRows.map((row, i) => {
    const key = envKeys[i];
    if (!key && (row.key || row.value)) return 'Variable name is required';
    return validateEnvKey(key, envKeys.filter((_, j) => j !== i));
  });
  const isBlankCommand = (cmd: QuickCommand) => !cmd.label && !cmd.command && cmd.target === 'current';
  const commandErrors = quickCommands.map((cmd) => ({
    label: !isBlankCommand(cmd) && !cmd.label.trim() ? 'Label is required' : null,
    command: !isBlankCommand(cmd) && !cmd.command.trim() ? 'Command is required' : null,
  }));

  const handleClose = () => { if (!saving) close(); };
  const handleDismiss = () => {
    if (colorPickerIndex !== null) setColorPickerIndex(null);
    else handleClose();
  };

  const handleSave = () => {
    if (saving) return;
    if (!baseline.current) {
      console.warn(`[project-edit] missing baseline projectId=${editingProjectId}`);
      setSaveError('Project baseline is unavailable. Close and reopen this editor.');
      return;
    }
    if (envErrors.some(Boolean) || commandErrors.some(({ label, command }) => label || command)) {
      fields.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
      return;
    }
    if (defaultTabs.some((tab) => !tab.name.trim() && (tab.kind !== 'agent'
      || (tab.sessionId && project.agentViews[tab.sessionId]?.provider === tab.provider)))) {
      setTabError('Only new Agent startup tabs can have a blank name.');
      return;
    }
    setTabError(null);
    let savedFeatureNoteDir: string | null;
    try {
      savedFeatureNoteDir = featureNoteDirForProjectSave(project, featureNoteDir);
    } catch (err) {
      setFeatureNoteDirError(err instanceof Error ? err.message : String(err));
      return;
    }

    const tabs = defaultTabs.map((t): TabTemplate => {
      const base = { name: t.name.trim(), color: t.color || undefined };
      if (t.kind === 'web') return { ...base, kind: 'web', url: t.url?.trim() || undefined };
      if (t.kind === 'agent') return { ...base, kind: 'agent', provider: t.provider, ...(t.sessionId ? { sessionId: t.sessionId } : {}) };
      return { ...base, cmd: t.cmd?.trim() || undefined };
    });
    const cmds = quickCommands.filter((cmd) => !isBlankCommand(cmd));
    const envPlain = Object.fromEntries(envRows.flatMap((row, i) =>
      envKeys[i] ? [[envKeys[i], row.value]] : []));
    const original = baseline.current;
    const value = {
      name: isWorktreeChild ? original.name : name.trim() || original.name,
      initScript: initScript.trim() || null,
      terminalShell: normalizeProjectTerminalShell(terminalShell),
      defaultTabs: tabs,
      quickCommands: cmds,
      featureNoteDir: savedFeatureNoteDir,
      pinned: original.pinned,
      ...(!project.parentProjectId && (autopilotCreateWorktrees || original.autopilotCreateWorktrees !== undefined) ? { autopilotCreateWorktrees } : {}),
      ...(project.parentProjectId && (longTermWorktree || original.longTermWorktree !== undefined) ? { longTermWorktree } : {}),
      allowedAgentProviders,
      ...(allowConsultation || original.allowConsultation !== undefined ? { allowConsultation } : {}),
      envPlain,
    };
    const edits = projectFieldEdits(projectEditValues(original), value);
    const generation = editorGeneration.current;
    setSaving(true);
    setSaveError(null);
    setCanReset(false);
    void save(edits).catch((error): UpdateProjectResult => ({ ok: false, error: String(error) })).then(
      (result) => {
        if (generation !== editorGeneration.current) {
          debugLog('project-edit', `ignored stale completion projectId=${editingProjectId} generation=${generation}`);
          return;
        }
        setSaving(false);
        if (!result.ok) {
          setCanReset('conflicts' in result);
          setSaveError('conflicts' in result
            ? `Saved fields changed while you were editing: ${result.conflicts.join(', ')}. Your draft was kept. Reset Changes to review the saved values.`
            : `Could not finish saving. Your draft was kept. ${result.error}`);
          return;
        }
        close();
      });
  };

  const updateEnvRow = (index: number, field: keyof EnvRow, value: string) => {
    setEnvRows((rows) => rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  };
  const addEnvRow = () => setEnvRows((rows) => [...rows, { key: '', value: '' }]);
  const removeEnvRow = (index: number) => setEnvRows((rows) => rows.filter((_, i) => i !== index));

  const updateTab = (index: number, field: 'name' | 'color' | 'cmd' | 'url' | 'provider', value: string) => {
    setDefaultTabs((tabs) =>
      tabs.map((t, i) => (i === index ? { ...t, [field]: value } as TabTemplate : t)),
    );
  };

  const addTab = () => {
    setDefaultTabs((tabs) => [...tabs, { name: `Terminal ${tabs.length + 1}` }]);
  };

  const addWebTab = () => {
    setDefaultTabs((tabs) => [...tabs, { name: 'Web', kind: 'web' }]);
  };

  const visibleProviders = visibleAgentProviderEntries(false);
  const inheritedAgentProviders = project?.inheritedAgentProviders;
  const providers = projectAgentProviderEntries({ allowedAgentProviders, inheritedAgentProviders }, import.meta.env.DEV);
  const addAgentTab = () => {
    const first = providers[0];
    if (!first) return;
    setDefaultTabs((tabs) => [...tabs, {
      name: '',
      kind: 'agent',
      provider: first[0],
    }]);
  };

  const removeTab = (index: number) => {
    if (defaultTabs.length <= 1) return;
    setDefaultTabs((tabs) => tabs.filter((_, i) => i !== index));
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    dragFromHandle.current =
      e.target instanceof HTMLElement && !!e.target.closest('.default-tab-drag');
  };

  const handleDragStart = (e: React.DragEvent, index: number) => {
    if (!dragFromHandle.current) {
      e.preventDefault();
      return;
    }
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    setDragOverIndex(index);
  };

  const handleDrop = (e: React.DragEvent, toIndex: number) => {
    e.preventDefault();
    if (dragIndex !== null && dragIndex !== toIndex) {
      setDefaultTabs((tabs) => {
        const items = [...tabs];
        const [moved] = items.splice(dragIndex, 1);
        items.splice(toIndex, 0, moved);
        return items;
      });
    }
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const handleClearUploads = async () => {
    if (!project || clearing) return;
    const ok = await window.shelfApi.dialog.confirm(
      'Clear uploaded files',
      `Delete every file in ${project.cwd}/.tmp/shelf/ ?\n\nThis cannot be undone.`,
      'Delete',
    );
    if (!ok) return;
    setClearing(true);
    try {
      const result = await window.shelfApi.connector.clearUploads(
        project.connection,
        project.cwd,
      );
      if (result.ok) {
        await window.shelfApi.dialog.warn(
          'Uploaded files cleared',
          result.removed === 0
            ? 'No uploaded files to remove.'
            : `Removed ${result.removed} file(s).`,
        );
      } else {
        await window.shelfApi.dialog.warn('Clear failed', result.reason);
      }
    } finally {
      setClearing(false);
      refreshUploadsSize();
    }
  };

  const isRemote = project ? project.connection.type !== 'local' : false;
  const clearDisabled = clearing || (isRemote && !remoteConnected);
  const clearTooltip =
    isRemote && !remoteConnected
      ? 'Will auto-clean on next connect'
      : 'Delete every file in <cwd>/.tmp/shelf/';

  return (
    <ShelfModalSurface label={title} initialFocus={isWorktreeChild ? '#project-init-script' : '#project-edit-name'} dismiss={handleDismiss}>
    <div className="settings-overlay" onKeyDown={e => dismissOnEscape(e, handleDismiss)}>
      <div className="project-edit-panel"
        tabIndex={-1} {...tabFieldScope}>
        <div className="settings-header">
          <span>{title}</span>
          <button className="settings-close" aria-label="Close project editor" title="Close project editor" onClick={handleClose} disabled={saving}>×</button>
        </div>
        <div className="project-edit-body">
          <fieldset ref={fields} disabled={saving} inert={saving}>
          <div className="settings-group">
            <label className="settings-label" htmlFor="project-edit-name">Name</label>
            <input
              id="project-edit-name"
              className="settings-input settings-input-wide"
              type="text"
              value={isWorktreeChild ? project.worktreeBranch || project.name : name}
              disabled={isWorktreeChild}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="settings-divider" />
          <div className="project-edit-field">
            <label className="settings-section-title" htmlFor="project-terminal-shell">Terminal Shell</label>
            <div id="project-terminal-shell-hint" className="settings-hint">
              Enter one executable name or an absolute path on the target. Leave blank to use the default for new Terminal tabs.
            </div>
            <input
              id="project-terminal-shell"
              className="settings-input settings-input-wide"
              type="text"
              aria-describedby="project-terminal-shell-hint"
              value={terminalShell}
              onChange={e => setTerminalShell(e.target.value)}
            />
          </div>

          <div className="settings-divider" />
          <div className="project-edit-field">
            <label className="settings-section-title" htmlFor="project-init-script">Init Script</label>
            <div className="settings-hint">
              Runs on every tab (environment setup)
            </div>
            <textarea
              id="project-init-script"
              className="project-edit-textarea"
              value={initScript}
              onChange={(e) => setInitScript(e.target.value)}
              placeholder="e.g. nvm use 22.22&#10;source .env"
              rows={3}
            />
          </div>

          <div className="settings-divider" />
          <div className="project-edit-field" role="group" aria-labelledby="project-agent-providers-title">
            <h3 className="settings-section-title" id="project-agent-providers-title">Allowed Agent Providers</h3>
            <div className="project-edit-provider-list">
              {visibleProviders.map(([provider, { label }]) => {
                const inherited = !inheritedAgentProviders || inheritedAgentProviders.includes(provider);
                return <label className="settings-checkbox" key={provider}>
                  <input type="checkbox" disabled={!inherited}
                    checked={inherited && (!allowedAgentProviders || allowedAgentProviders.includes(provider))}
                    onChange={e => {
                      const checked = e.target.checked;
                      setAllowedAgentProviders(current => {
                        const selected = current ?? visibleProviders.map(([id]) => id);
                        return checked ? [...selected, provider] : selected.filter(id => id !== provider);
                      });
                    }} />
                  {label}
                </label>;
              })}
            </div>
          </div>
          <div className="settings-divider" />
          {!project.parentProjectId && <div className="project-edit-field">
            <label className="settings-checkbox">
              <input type="checkbox" checked={autopilotCreateWorktrees} onChange={e => setAutopilotCreateWorktrees(e.target.checked)} />
              Allow Autopilot to create worktrees
            </label>
            <div className="settings-hint">Autopilot can create workers in this project without opening the Create dialog.</div>
          </div>}
          <div className="project-edit-field">
            <label className="settings-checkbox">
              <input type="checkbox" checked={allowConsultation} onChange={e => setAllowConsultation(e.target.checked)} />
              Allow read-only consultation
            </label>
          </div>
          {project.parentProjectId && <div className="project-edit-field">
            <label className="settings-checkbox">
              <input type="checkbox" checked={longTermWorktree} onChange={e => setLongTermWorktree(e.target.checked)} />
              Long-term worktree
            </label>
            <div className="settings-hint">Finish only merges. Removing the parent also removes this Shelf project.</div>
          </div>}
          <div className="settings-divider" />
          <div className="project-edit-field">
            <label className="settings-section-title" htmlFor="project-feature-note-dir">Feature Note Directory</label>
            <div className="settings-hint" id="project-feature-note-dir-hint">
              {project.parentProjectId
                ? 'Captured from the main project when this worktree was created.'
                : 'Optional repo-relative directory used to hand feature notes into worktrees.'}
            </div>
            <input
              id="project-feature-note-dir"
              aria-invalid={featureNoteDirError ? true : undefined}
              aria-describedby={featureNoteDirError ? 'project-feature-note-dir-hint project-feature-note-dir-error' : 'project-feature-note-dir-hint'}
              className={`settings-input settings-input-wide${featureNoteDirError ? ' settings-input-invalid' : ''}`}
              type="text"
              value={featureNoteDir}
              onChange={(e) => {
                setFeatureNoteDir(e.target.value);
                setFeatureNoteDirError(null);
              }}
              placeholder="path/to/feature-notes"
              disabled={Boolean(project.parentProjectId)}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            {featureNoteDirError && <div id="project-feature-note-dir-error" className="env-var-error" role="alert">{featureNoteDirError}</div>}
          </div>

          <div className="settings-divider" />
          <div className="project-edit-field">
            <h3 className="settings-section-title">Environment Variables</h3>
            <div className="settings-hint">
              Provided to all of this project's connections — the agent and every
              terminal (readable via <code>env</code> in an interactive shell).
              <code>PATH</code> is merged, not replaced.
            </div>
            <div className="env-vars-list">
              {envRows.map((row, i) => {
                const error = envErrors[i];
                const errorId = `project-env-error-${i}`;
                return (
                  <div key={i} className="env-var-row-wrapper">
                    <div className="env-var-row">
                      <input
                        className="env-var-key"
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? errorId : undefined}
                        type="text"
                        value={row.key}
                        onChange={(e) => updateEnvRow(i, 'key', e.target.value)}
                        placeholder="NAME"
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                      />
                      <input
                        className="env-var-value"
                        type="text"
                        value={row.value}
                        onChange={(e) => updateEnvRow(i, 'value', e.target.value)}
                        placeholder="value"
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                      />
                      <button
                        className="default-tab-remove"
                        onClick={() => removeEnvRow(i)}
                        title="Remove variable"
                      >
                        ×
                      </button>
                    </div>
                    {error && <div id={errorId} className="env-var-error">{error}</div>}
                  </div>
                );
              })}
            </div>
            <button className="default-tab-add" onClick={addEnvRow}>+ Add Variable</button>
          </div>

          <div className="settings-divider" />
          <div className="project-edit-field">
            <h3 className="settings-section-title">Tabs on Connect</h3>
            <div className="settings-hint">
              Ordered tabs to open whenever this project connects.
            </div>
            {tabError && <div className="env-var-error default-tabs-error">{tabError}</div>}
            <div className="default-tabs-list">
              {defaultTabs.map((tab, i) => (
                <div
                  key={i}
                  className={`default-tab-row ${dragIndex === i ? 'dragging' : ''} ${dragOverIndex === i && dragIndex !== i ? 'drag-over' : ''}`}
                  draggable
                  onMouseDown={handleMouseDown}
                  onDragStart={(e) => handleDragStart(e, i)}
                  onDragOver={(e) => handleDragOver(e, i)}
                  onDrop={(e) => handleDrop(e, i)}
                  onDragEnd={handleDragEnd}
                >
                  <span className="default-tab-drag">⠿</span>
                  <div className="default-tab-color-wrapper">
                    <button
                      className="default-tab-color-btn"
                      style={tab.color ? { backgroundColor: tab.color } : undefined}
                      onClick={() => setColorPickerIndex(colorPickerIndex === i ? null : i)}
                      title="Tab color"
                    />
                    {colorPickerIndex === i && (
                      <div className="default-tab-color-dropdown">
                        <button
                          className={`color-swatch color-swatch-none ${!tab.color ? 'active' : ''}`}
                          onClick={() => { updateTab(i, 'color', ''); setColorPickerIndex(null); }}
                          title="No color"
                        />
                        {TAB_COLORS.map((c) => (
                          <button
                            key={c.hex}
                            className={`color-swatch ${tab.color === c.hex ? 'active' : ''}`}
                            style={{ backgroundColor: c.hex }}
                            onClick={() => { updateTab(i, 'color', c.hex); setColorPickerIndex(null); }}
                            title={c.name}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                  <span
                    className={`default-tab-kind default-tab-kind-${tab.kind ?? 'terminal'}`}
                    title={tab.kind === 'web' ? 'Web tab' : tab.kind === 'agent' ? 'Agent tab' : 'Terminal tab'}
                  >
                    {tab.kind === 'web' ? 'web' : tab.kind === 'agent' ? 'ai' : 'sh'}
                  </span>
                  <input
                    className="default-tab-name"
                    type="text"
                    value={tab.name}
                    onChange={(e) => updateTab(i, 'name', e.target.value)}
                    placeholder={tab.kind === 'agent' && (!tab.sessionId || project.agentViews[tab.sessionId]?.provider !== tab.provider)
                      ? 'Automatic if blank' : 'Tab name'}
                  />
                  {tab.kind === 'web' ? (
                    <input
                      className="default-tab-cmd"
                      type="text"
                      value={tab.url || ''}
                      onChange={(e) => updateTab(i, 'url', e.target.value)}
                      placeholder="https://… (optional)"
                    />
                  ) : tab.kind === 'agent' ? (
                    <select
                      className="default-tab-cmd default-tab-provider"
                      value={tab.provider}
                      onChange={(e) => updateTab(i, 'provider', e.target.value)}
                    >
                      {!providers.some(([id]) => id === tab.provider) && (
                        <option value={tab.provider} disabled>{tab.provider} (unavailable)</option>
                      )}
                      {providers.map(([id, meta]) => (
                        <option key={id} value={id}>{meta.label}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className="default-tab-cmd"
                      type="text"
                      value={tab.cmd || ''}
                      onChange={(e) => updateTab(i, 'cmd', e.target.value)}
                      placeholder="command (optional)"
                    />
                  )}
                  <button
                    className="default-tab-remove"
                    onClick={() => removeTab(i)}
                    disabled={defaultTabs.length <= 1}
                    title="Remove tab"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <div className="default-tab-add-row">
              <button className="default-tab-add" onClick={addTab}>+ Add Terminal</button>
              <button className="default-tab-add" onClick={addAgentTab} disabled={providers.length === 0}>+ Add Agent</button>
              <button className="default-tab-add" onClick={addWebTab}>+ Add Web</button>
            </div>
          </div>

          <div className="settings-divider" />
          <div className="project-edit-field">
            <h3 className="settings-section-title">Quick Commands</h3>
            <div className="settings-hint">
              Commands available via {navigator.platform.toUpperCase().includes('MAC') ? '⌘P' : 'Ctrl+P'}. Target a specific tab by name or use current tab.
            </div>
            <div className="quick-commands-list">
              {quickCommands.map((cmd, i) => {
                const errors = commandErrors[i];
                const labelErrorId = `project-command-label-error-${i}`;
                const commandErrorId = `project-command-text-error-${i}`;
                return (
                  <div key={i}>
                    <div className="quick-command-row">
                      <input
                        className="quick-command-label"
                        aria-invalid={errors.label ? true : undefined}
                        aria-describedby={errors.label ? labelErrorId : undefined}
                        type="text"
                        value={cmd.label}
                        onChange={(e) =>
                          setQuickCommands((cmds) =>
                            cmds.map((c, j) => (j === i ? { ...c, label: e.target.value } : c)),
                          )
                        }
                        placeholder="Label"
                      />
                      <input
                        className="quick-command-cmd"
                        aria-invalid={errors.command ? true : undefined}
                        aria-describedby={errors.command ? commandErrorId : undefined}
                        type="text"
                        value={cmd.command}
                        onChange={(e) =>
                          setQuickCommands((cmds) =>
                            cmds.map((c, j) => (j === i ? { ...c, command: e.target.value } : c)),
                          )
                        }
                        placeholder="command"
                      />
                      <select
                        className="quick-command-target"
                        value={cmd.target}
                        onChange={(e) =>
                          setQuickCommands((cmds) =>
                            cmds.map((c, j) => (j === i ? { ...c, target: e.target.value } : c)),
                          )
                        }
                      >
                        <option value="current">Current tab</option>
                        {cmd.target !== 'current'
                          && !defaultTabs.some((t) => t.name === cmd.target && t.kind !== 'agent' && t.kind !== 'web')
                          && (
                            <option value={cmd.target} disabled>
                              {cmd.target} (unavailable — Terminal only)
                            </option>
                          )}
                        {defaultTabs.filter((t) => t.name.trim() && t.kind !== 'agent' && t.kind !== 'web').map((t) => (
                          <option key={t.name} value={t.name}>{t.name}</option>
                        ))}
                      </select>
                      <button
                        className="default-tab-remove"
                        onClick={() => setQuickCommands((cmds) => cmds.filter((_, j) => j !== i))}
                        title="Remove command"
                      >
                        ×
                      </button>
                    </div>
                    {errors.label && <div id={labelErrorId} className="env-var-error">{errors.label}</div>}
                    {errors.command && <div id={commandErrorId} className="env-var-error">{errors.command}</div>}
                  </div>
                );
              })}
            </div>
            <button
              className="default-tab-add"
              onClick={() =>
                setQuickCommands((cmds) => [...cmds, { label: '', command: '', target: 'current' }])
              }
            >
              + Add Command
            </button>
          </div>

          <div className="settings-divider" />
          <div className="project-edit-field">
            <h3 className="settings-section-title">Uploaded Files</h3>
            <div className="settings-hint">
              Files dropped or pasted into the terminal land in <code>.tmp/shelf/</code>.
              Leftovers from previous sessions are auto-cleaned a few seconds after the
              project's first tab opens.
            </div>
            <div className="project-edit-uploads-row">
              <button
                className="conn-btn conn-btn-cancel"
                onClick={handleClearUploads}
                disabled={clearDisabled}
                title={clearTooltip}
              >
                {clearing ? 'Clearing…' : 'Clear uploaded files'}
              </button>
              <span className="project-edit-uploads-size">
                {(() => {
                  // Disconnected remote — no point asking; show em-dash.
                  if (isRemote && !remoteConnected) return '—';
                  if (uploadsSize === null) return '…';
                  return `${formatBytes(uploadsSize.totalBytes)} · ${uploadsSize.fileCount} ${uploadsSize.fileCount === 1 ? 'file' : 'files'}`;
                })()}
              </span>
            </div>
          </div>
          </fieldset>
        </div>
        {saveError && <div className="env-var-error project-edit-save-error" role="alert">{saveError}</div>}
        <div className="project-edit-footer">
          {canReset && <button className="conn-btn" onClick={() => {
            resetDraft(project);
          }}>Reset Changes</button>}
          <button className="conn-btn conn-btn-cancel" onClick={handleClose} disabled={saving}>Cancel</button>
          <button className="conn-btn conn-btn-next" onClick={handleSave} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
    </ShelfModalSurface>
  );
}
